"""Small official photos for House members (lists, seat charts and state panels).

The Biographical Directory's photos (config.PHOTO_URL) are the originals and run up to 1.4 MB
each. The Clerk of the House publishes 335x410 versions (config.THUMB_URL). Each member's photo is
checked once, by asking for its first kilobyte, and the answer is stored in the database, so later
runs only check members who are new (and, once a week, the few whose photo was missing, since a
new member's photo is often posted days after they take office). `update --force` does not check
again; changing THUMB_URL does. Checks run one at a time with a pause in between, each with a short
timeout and a single attempt. A check that could not tell (the server did not answer, or answered
with an error) is stored as such and asked again after a day, not on every run. The step stops
after TIME_BUDGET seconds and leaves the members it did not reach for the next run, and results are
saved as they arrive, so a slow server never holds up the update. The website gets a `thumb` only
when the Clerk has photos for nearly every current member.
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

from .config import THUMB_MIN_COVERAGE, THUMB_URL
from .db import ensure_schema
from .fetch import probe_image, utc_now

RECHECK_MISSING_DAYS = 7
RECHECK_UNSURE_HOURS = 24  # a check that could not tell is asked again after this long
PROBE_PAUSE = 0.25         # seconds between two photo checks
PROBE_TIMEOUT = 10         # seconds; each check gets one attempt
TIME_BUDGET = 180          # seconds per run; members not reached are checked on the next run
SAVE_EVERY = 25            # results are committed at least this often (and every SAVE_SECONDS)
SAVE_SECONDS = 30


def current_house_ids(conn) -> list[str]:
    """Members (including the six non-voting ones) whose latest term is a current House term."""
    return [r[0] for r in conn.execute(
        "SELECT m.bioguide_id FROM members m JOIN terms t ON t.bioguide_id = m.bioguide_id "
        "WHERE m.is_current = 1 AND t.chamber = 'house' "
        "AND t.start_date = (SELECT MAX(start_date) FROM terms WHERE bioguide_id = m.bioguide_id) "
        "ORDER BY m.bioguide_id")]


def _ago(**delta) -> str:
    return (datetime.now(timezone.utc) - timedelta(**delta)).replace(microsecond=0).isoformat()


def sync_house_photos(conn, log=print) -> bool:
    """Check the small photo of every current House member not checked yet, within TIME_BUDGET.
    Returns True when the set of members with a photo changed."""
    ensure_schema(conn)
    ids = current_house_ids(conn)
    known = {r[0]: {"url": r[1], "ok": r[2], "checked_at": r[3], "unsure": r[4]} for r in conn.execute(
        "SELECT bioguide_id, url, ok, checked_at, unsure FROM photo_checks")}
    missing_before, unsure_before = _ago(days=RECHECK_MISSING_DAYS), _ago(hours=RECHECK_UNSURE_HOURS)

    def needs_check(bg):
        row = known.get(bg)
        if not row or row["url"] != THUMB_URL.format(bioguide=bg):
            return True
        if row["ok"]:
            return False
        return row["checked_at"] < (unsure_before if row["unsure"] else missing_before)

    # Members never checked (or checked at another URL) first, then the re-checks.
    todo = sorted((bg for bg in ids if needs_check(bg)),
                  key=lambda bg: (known.get(bg, {}).get("url") == THUMB_URL.format(bioguide=bg), bg))
    if not todo:
        log(f"photos (house): unchanged, {len(ids)} members checked")
        return False
    log(f"photos (house): checking {len(todo)} of {len(ids)} members...")

    started = last_save = time.monotonic()
    done = found = unknown = pending = 0
    changed = False
    try:
        for bg in todo:  # one request at a time: never a burst at the Clerk's server
            if time.monotonic() - started >= TIME_BUDGET:
                log(f"photos (house): time limit reached ({TIME_BUDGET} s); {len(todo) - done} members are "
                    "left for the next run")
                break
            if done:
                time.sleep(PROBE_PAUSE)
            url = THUMB_URL.format(bioguide=bg)
            ok = probe_image(url, timeout=PROBE_TIMEOUT, retries=1)
            done += 1
            found += bool(ok)
            unknown += ok is None
            old = known.get(bg)
            had = bool(old and old["ok"] and old["url"] == url)
            changed |= had != bool(ok)
            # "Could not tell" is stored too (ok 0, unsure 1): asked again after a day, not every run.
            conn.execute("INSERT OR REPLACE INTO photo_checks (bioguide_id, url, ok, checked_at, unsure) "
                         "VALUES (?,?,?,?,?)", (bg, url, int(bool(ok)), utc_now(), int(ok is None)))
            pending += 1
            if pending >= SAVE_EVERY or time.monotonic() - last_save >= SAVE_SECONDS:
                conn.commit()
                pending, last_save = 0, time.monotonic()
    finally:
        conn.commit()  # keep every answer received, even if the loop stopped early
    log(f"photos (house): {found} of {done} found"
        + (f", {unknown} could not be checked (asked again after {RECHECK_UNSURE_HOURS} hours)" if unknown else ""))
    return changed


def house_thumbs(conn, current_ids, log=print) -> dict[str, str]:
    """{bioguide: small photo URL} for current members whose photo was found, or {} when the source
    covers less than THUMB_MIN_COVERAGE of current House members (then the site uses `photo`)."""
    rows = {r["bioguide_id"]: r for r in conn.execute("SELECT bioguide_id, url, ok FROM photo_checks")}
    ok = [bg for bg in current_ids
          if bg in rows and rows[bg]["ok"] and rows[bg]["url"] == THUMB_URL.format(bioguide=bg)]
    coverage = len(ok) / len(current_ids) if current_ids else 0.0
    if coverage < THUMB_MIN_COVERAGE:
        log(f"photos (house): small photos found for {len(ok)} of {len(current_ids)} current members "
            f"({100 * coverage:.1f}%), below {100 * THUMB_MIN_COVERAGE:.0f}%, so none are used")
        return {}
    return {bg: THUMB_URL.format(bioguide=bg) for bg in ok}
