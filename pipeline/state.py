"""What a sync step did, and which downloaded files its stored data was built from.

download() saves a new file as soon as it arrives, before the step has used it. If another download
of the same step then fails, or the run stops before the step commits, the next run gets "not
modified" for every file, so asking download() what changed would lose that update. The steps that
load whole files (members, votes, the Clerk's member list) therefore record the sha256 of every file
they loaded, in the same transaction as the data (table loaded_files), and load again whenever a
file on disk differs from that record.
"""
from __future__ import annotations

import hashlib
from pathlib import Path

from .fetch import file_meta, http_time, utc_now


class Synced:
    """What one sync step did. True when it rebuilt stored data (what the steps used to return).

    processed  stored data was rebuilt (also after --force, a PARSER_VERSION change or a new context)
    changed    because the source's content changed, or it was the source's first load; this is what
               moves the step's changed_at (the website's "last changed")
    since      when the source last changed, when the step knows better than "now": the newest
               Last-Modified among the files that changed
    problems   errors that did not stop the step (one bill type of four, say), reported at the end
    """

    __slots__ = ("processed", "changed", "since", "problems")

    def __init__(self, processed: bool = False, changed: bool = False, since: str | None = None,
                 problems=()):
        self.changed = bool(changed)
        self.processed = bool(processed) or self.changed
        self.since = since
        self.problems = list(problems)

    def __bool__(self) -> bool:
        return self.processed

    def __repr__(self) -> str:
        return (f"Synced(processed={self.processed}, changed={self.changed}, since={self.since!r}"
                + (f", problems={self.problems!r}" if self.problems else "") + ")")


def sha256_file(path: Path) -> str | None:
    digest = hashlib.sha256()
    try:
        with open(path, "rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                digest.update(chunk)
    except FileNotFoundError:
        return None
    return digest.hexdigest()


def file_key(path: Path) -> str:
    """How a downloaded file is named in loaded_files: its folder under data/raw and its name,
    e.g. 'voteview/H119_votes.csv'."""
    path = Path(path)
    return f"{path.parent.name}/{path.name}"


class Inputs:
    """The downloaded files one loader reads, compared with what its stored data was built from.

    paths are the source's own files; extra are other files the load also reads (they make the data
    stale when they change, but are not the source changing). context is anything else the stored
    data depends on, e.g. 'congress=119': a different context also makes the data stale."""

    def __init__(self, conn, loader: str, paths, context: str | None = None, extra=()):
        self.loader, self.context = loader, context
        self.paths = {file_key(p): Path(p) for p in paths}
        self.extra = {file_key(p): Path(p) for p in extra}
        self.current = {k: sha256_file(p) for k, p in {**self.paths, **self.extra}.items()}
        self.recorded = {r[0]: (r[1], r[2]) for r in conn.execute(
            "SELECT path, sha256, context FROM loaded_files WHERE loader=?", (loader,))}

    @property
    def changed(self) -> list[str]:
        """The source's files whose content differs from what the stored data was built from."""
        return [k for k in self.paths if k in self.recorded and self.recorded[k][0] != self.current[k]]

    @property
    def stale(self) -> bool:
        """True when the stored data may not match the files on disk, so it should be rebuilt."""
        return any(self.recorded.get(k) != (sha, self.context) for k, sha in self.current.items())

    def record(self, conn) -> None:
        """Remember these files as loaded. Call it inside the transaction that stores their data, so
        the record and the data are saved together or not at all."""
        conn.execute("DELETE FROM loaded_files WHERE loader=?", (self.loader,))
        now = utc_now()
        conn.executemany(
            "INSERT INTO loaded_files (loader, path, sha256, context, loaded_at) VALUES (?,?,?,?,?)",
            [(self.loader, k, sha, self.context, now) for k, sha in self.current.items() if sha])

    def last_modified(self, keys=None) -> str | None:
        """The newest Last-Modified among the given source files (default: all of them), or None
        when any of them was served without one."""
        stamps = [http_time(file_meta(self.paths[k]).get("last_modified")) for k in (keys or self.paths)]
        return max(stamps) if stamps and all(stamps) else None

    def outcome(self, first_load: bool) -> Synced:
        """What rebuilding the stored data from these files means for the step's changed_at."""
        changed = self.changed
        if first_load:
            return Synced(True, True, self.last_modified())
        if changed:
            return Synced(True, True, self.last_modified(changed))
        if not any(k in self.recorded for k in self.paths):
            # The first run that records what the data was built from. Whether the content changed
            # is unknown, but the files say when the source last changed; this also corrects a
            # "last changed" that an earlier --force or parser re-processing stamped.
            return Synced(True, False, self.last_modified())
        return Synced(True, False)  # --force, a parser change or a new context: same content
