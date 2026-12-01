"""Command-line entry point.

    python -m pipeline update            download anything new, then rebuild the website data
    python -m pipeline update --force    re-process everything from scratch
    python -m pipeline export            rebuild the website data from the local database only
    python -m pipeline watch             keep updating (default every 30 minutes; --every N)

All three take --chamber senate|house|all (default all). A source or chamber that fails is logged
and skipped so everything else still updates. Exit status of `update`:
    0  everything worked (a source that could not be reached is only a warning: its data is kept)
    2  a source step failed, but the website data was rebuilt from the last good database
    1  a website export failed: the data in web/data is not safe to publish
`export` exits 1 when an export failed, else 0. When the GITHUB_ACTIONS environment variable is set,
each failure is also printed as a "::error::<step>: <message>" line (and each warning as a
"::warning::" line), which GitHub shows on the run's page.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import traceback
from datetime import datetime

from . import bills, clerk, export, members, photos, votes
from .config import CHAMBERS, CURRENT_CONGRESS, PARSER_VERSION
from .db import connect
from .fetch import FetchError, utc_now
from .state import Synced


def annotate(level: str, text: str) -> None:
    """A GitHub Actions workflow command (::error:: or ::warning::), only when running there."""
    if os.environ.get("GITHUB_ACTIONS"):
        text = text.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
        print(f"::{level}::{text}", flush=True)


def log(msg: str) -> None:
    print(f"[{datetime.now():%H:%M:%S}] {msg}", flush=True)
    if msg.startswith("WARNING "):
        annotate("warning", msg[len("WARNING "):])


def describe(err: BaseException) -> str:
    text = str(err)
    return f"{type(err).__name__}: {text}" if text else type(err).__name__


class Run:
    """Collects the errors of one update/export so a failing chamber never stops the others."""

    def __init__(self):
        self.errors: list[str] = []         # every failure, as "<step>: <error>"
        self.export_errors: list[str] = []  # the failures of website exports

    def fail(self, what: str, err: BaseException, export: bool = False) -> None:
        self.errors.append(f"{what}: {err!r}")
        if export:
            self.export_errors.append(self.errors[-1])
        log(f"ERROR {what}: {err!r} -- skipped, continuing with the rest")
        traceback.print_exception(type(err), err, err.__traceback__)
        annotate("error", f"{what}: {describe(err)}")

    @property
    def exit_code(self) -> int:
        """1 when an export failed (nothing safe to publish), 2 when only source steps failed (the
        website data was rebuilt from the last good database), 0 when nothing failed."""
        return 1 if self.export_errors else 2 if self.errors else 0

    def step(self, conn, key: str, fn, force: bool = False, versioned: bool = False) -> None:
        """Run one sync step, fn(force) -> state.Synced (or a plain bool: changed). A source that
        cannot be reached is logged and skipped (keeping the data we already have); any other error
        is logged and reported at the end. Versioned steps re-process everything once after a parser
        change (PARSER_VERSION); one that did not finish (a part of the step failed) keeps the old
        version, so the next run re-processes again. changed_at moves only when the source's content
        changed (or on its first load), never for --force or a parser re-processing alone."""
        checked = utc_now()
        row = conn.execute("SELECT changed_at, detail FROM sync_log WHERE source=?", (key,)).fetchone()
        detail = {}
        if row and row["detail"]:
            try:
                detail = json.loads(row["detail"])
            except ValueError:
                detail = {}
        stale_parser = bool(versioned and row and detail.get("parser") != PARSER_VERSION)
        if stale_parser and not force:
            log(f"{key}: parser version {detail.get('parser', 1)} -> {PARSER_VERSION}, re-processing everything once")
            force = True
        try:
            result = fn(force)
        except FetchError as err:
            conn.rollback()
            log(f"WARNING {key}: {err} -- keeping the data we already have")
            return
        except Exception as err:  # noqa: BLE001 - one bad source must not stop the others
            conn.rollback()
            self.fail(key, err)
            return
        if not isinstance(result, Synced):  # a step that reports only whether it changed something
            result = Synced(changed=bool(result))
        # A re-processing cut short (e.g. GovInfo stopped answering, so some files or bill types were not
        # asked for) would otherwise never be repeated: the files it missed have not changed upstream.
        if versioned and not (stale_parser and result.problems):
            detail["parser"] = PARSER_VERSION
        if result.processed:
            detail["processed_at"] = checked
        since = min(result.since, checked) if result.since else None
        if result.changed or not row:
            changed_at = since or checked
        else:  # since without a change: the first run that knows what the data was built from
            changed_at = since or row["changed_at"]
        conn.execute("INSERT OR REPLACE INTO sync_log (source, checked_at, changed_at, detail) VALUES (?,?,?,?)",
                     (key, checked, changed_at, json.dumps(detail, sort_keys=True) if detail else None))
        conn.commit()
        for err in result.problems:  # parts of the step that failed while the rest was stored
            if isinstance(err, FetchError):
                log(f"WARNING {key}: {err} -- keeping the data we already have for that part")
            else:
                self.fail(key, err)

    def export(self, conn, congress: int, chambers) -> None:
        for ch in chambers:
            try:
                export.export_chamber(conn, congress, ch, log=log)
            except Exception as err:  # noqa: BLE001
                self.fail(f"export {ch}", err, export=True)
        try:  # shared bill details, from both chambers' votes, whichever chambers were exported
            export.export_bills(conn, congress, log=log)
        except Exception as err:  # noqa: BLE001
            self.fail("export bills", err, export=True)


def update(congress: int, force: bool = False, skip_bills: bool = False, chambers=CHAMBERS,
           run: Run | None = None) -> list[str]:
    """Download what changed and rebuild the website data. Returns the errors (empty = success);
    pass a Run to see which of them were export errors (Run.exit_code)."""
    started = time.time()
    run = run if run is not None else Run()
    conn = connect()
    try:
        run.step(conn, "members", lambda f: members.sync_members(conn, congress, force=f, log=log), force,
                 versioned=True)
        if "house" in chambers:  # the Clerk's member list: departure dates and committee seats
            run.step(conn, "clerk:house", lambda f: clerk.sync_clerk(conn, congress, force=f, log=log), force,
                     versioned=True)
        for ch in chambers:
            run.step(conn, f"votes:{ch}", lambda f, ch=ch: votes.sync_votes(conn, ch, congress, force=f, log=log),
                     force, versioned=True)
        if not skip_bills:
            govinfo = bills.Outage()  # once GovInfo has not answered, the run's other bills steps skip it
            for ch in chambers:
                run.step(conn, f"bills:{ch}",
                         lambda f, ch=ch: bills.sync_chamber_bills(conn, congress, ch, force=f, log=log,
                                                                   outage=govinfo),
                         force, versioned=True)
            if set(chambers) != set(CHAMBERS):  # the other chamber's bills that these votes are about
                run.step(conn, "bills:referenced",
                         lambda f: bills.sync_referenced_bills(conn, congress, chambers, force=f, log=log,
                                                               outage=govinfo),
                         force, versioned=True)
        if "house" in chambers:  # --force does not apply: each member's photo is checked only once
            run.step(conn, "photos:house", lambda f: photos.sync_house_photos(conn, log=log))
        run.export(conn, congress, chambers)
    finally:
        conn.close()
    log(f"done in {time.time() - started:.0f}s" + (f" with {len(run.errors)} error(s)" if run.errors else ""))
    return run.errors


def main(argv=None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(prog="python -m pipeline", description="Voting Tracker data pipeline")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("update", "watch", "export"):
        p = sub.add_parser(name)
        p.add_argument("--congress", type=int, default=CURRENT_CONGRESS)
        p.add_argument("--chamber", choices=("senate", "house", "all"), default="all",
                       help="which chamber to update (default: all)")
        if name == "export":
            continue
        p.add_argument("--force", action="store_true", help="re-process everything")
        p.add_argument("--skip-bills", action="store_true", help="only members and votes")
        if name == "watch":
            p.add_argument("--every", type=float, default=30, help="minutes between updates")
    args = parser.parse_args(argv)
    chambers = CHAMBERS if args.chamber == "all" else (args.chamber,)

    if args.command == "export":
        started = time.time()
        run = Run()
        conn = connect()
        try:
            run.export(conn, args.congress, chambers)
        finally:
            conn.close()
        log(f"done in {time.time() - started:.0f}s" + (f" with {len(run.errors)} error(s)" if run.errors else ""))
        return 1 if run.errors else 0
    if args.command == "update":
        run = Run()
        try:
            update(args.congress, force=args.force, skip_bills=args.skip_bills, chambers=chambers, run=run)
        except Exception as err:  # e.g. the database cannot be opened: nothing was rebuilt
            annotate("error", f"update: {describe(err)}")
            raise
        if run.exit_code == 2:
            log("exit status 2: a source step failed; the website data was rebuilt from the last good database")
        elif run.exit_code == 1:
            log("exit status 1: a website export failed; do not publish this data")
        return run.exit_code
    log(f"watching: updating every {args.every:g} minutes (Ctrl+C to stop)")
    first = True
    while True:
        try:
            update(args.congress, force=args.force and first, skip_bills=args.skip_bills, chambers=chambers)
        except Exception as err:  # keep the loop alive through unexpected errors
            log(f"ERROR during update: {err!r}")
        first = False
        time.sleep(args.every * 60)


if __name__ == "__main__":
    sys.exit(main())
