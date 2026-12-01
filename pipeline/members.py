"""Members of Congress, their terms, committees and social accounts, from the volunteer-run
@unitedstates/congress-legislators project (usually updated within a day or two of a change)."""
from __future__ import annotations

import json

from .config import LEGISLATORS_BASE, RAW_DIR, congress_start
from .db import ensure_schema
from .fetch import download
from .state import Inputs, Synced

FILES = (
    "legislators-current.json",
    "legislators-historical.json",
    "legislators-social-media.json",
    "committees-current.json",
    "committee-membership-current.json",
)
CHAMBERS = {"sen": "senate", "rep": "house"}
MEMBER_COLUMNS = ("bioguide_id", "first_name", "middle_name", "last_name", "suffix", "nickname",
                  "official_name", "birthday", "gender", "lis_id", "icpsr", "govtrack_id",
                  "opensecrets_id", "ballotpedia", "wikipedia", "is_current", "social_json")
TERM_COLUMNS = ("bioguide_id", "chamber", "start_date", "end_date", "state", "district", "senate_class",
                "state_rank", "party", "caucus", "how", "url", "phone", "office", "contact_form",
                "parties_json")
COMMITTEE_COLUMNS = ("committee_id", "name", "chamber", "parent_id", "url")
SEAT_COLUMNS = ("committee_id", "bioguide_id", "side", "title", "rank")


def _insert(table: str, columns: tuple) -> str:
    return f"INSERT OR REPLACE INTO {table} ({','.join(columns)}) VALUES ({','.join('?' * len(columns))})"


def sync_members(conn, congress: int, force: bool = False, log=print) -> Synced:
    """Load members, terms and committees when a congress-legislators file differs from what they
    were built from (state.Inputs; also when the tracked Congress changes), on the first load, or
    with force. True when they were rebuilt."""
    raw = RAW_DIR / "legislators"
    for name in FILES:
        download(f"{LEGISLATORS_BASE}/{name}", raw / name)
    ensure_schema(conn)
    # Which former members are kept depends on the Congress, so that is part of the record too.
    inputs = Inputs(conn, "members", [raw / name for name in FILES], context=f"congress={congress}")
    have = conn.execute("SELECT COUNT(*) FROM members").fetchone()[0]
    if not (inputs.stale or force or not have):
        log("members: unchanged")
        return Synced()

    def load(name):
        return json.loads((raw / name).read_text(encoding="utf-8"))

    # Everyone serving now, plus anyone whose service ended during the tracked Congress
    # (resignations, appointments that ended) so their votes still have a name attached.
    since = congress_start(congress)
    people = [(p, 1) for p in load("legislators-current.json")]
    people += [(p, 0) for p in load("legislators-historical.json")
               if any((t.get("end") or "") > since for t in p.get("terms", []))]
    social = {s["id"].get("bioguide"): s.get("social", {}) for s in load("legislators-social-media.json")}

    with conn:
        conn.execute("DELETE FROM members")
        conn.execute("DELETE FROM terms")
        for person, is_current in people:
            ids, name, bio = person["id"], person["name"], person.get("bio", {})
            bioguide = ids["bioguide"]
            conn.execute(
                _insert("members", MEMBER_COLUMNS),
                (bioguide, name.get("first"), name.get("middle"), name.get("last"), name.get("suffix"),
                 name.get("nickname"), name.get("official_full"), bio.get("birthday"), bio.get("gender"),
                 ids.get("lis"), ids.get("icpsr"), ids.get("govtrack"), ids.get("opensecrets"),
                 ids.get("ballotpedia"), ids.get("wikipedia"), is_current,
                 json.dumps(social.get(bioguide) or {})),
            )
            for t in person.get("terms", []):
                chamber = CHAMBERS.get(t.get("type"))
                if not chamber:
                    continue
                # party_affiliations: set when the member changed party during the term
                # (e.g. Kevin Kiley, Republican until 2026-03-08, then Independent).
                parties = t.get("party_affiliations")
                conn.execute(
                    _insert("terms", TERM_COLUMNS),
                    (bioguide, chamber, t.get("start"), t.get("end"), t.get("state"), t.get("district"),
                     t.get("class"), t.get("state_rank"), t.get("party"), t.get("caucus"), t.get("how"),
                     t.get("url"), t.get("phone"), t.get("office") or t.get("address"),
                     t.get("contact_form"), json.dumps(parties, sort_keys=True) if parties else None),
                )

        conn.execute("DELETE FROM committees")
        conn.execute("DELETE FROM committee_members")
        for c in load("committees-current.json"):
            cid = c.get("thomas_id")
            if not cid:
                continue
            conn.execute(_insert("committees", COMMITTEE_COLUMNS),
                         (cid, c.get("name"), c.get("type"), None, c.get("url")))
            for sub in c.get("subcommittees", []):
                conn.execute(_insert("committees", COMMITTEE_COLUMNS),
                             (cid + sub["thomas_id"], sub.get("name"), c.get("type"), cid, None))
        for cid, roster in load("committee-membership-current.json").items():
            for m in roster:
                if m.get("bioguide"):
                    conn.execute(_insert("committee_members", SEAT_COLUMNS),
                                 (cid, m["bioguide"], m.get("party"), m.get("title"), m.get("rank")))
        inputs.record(conn)
    log(f"members: loaded {len(people)} legislators")
    return inputs.outcome(first_load=not have)
