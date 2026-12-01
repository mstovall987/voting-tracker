"""The Clerk of the House's list of current members (config.CLERK_MEMBER_DATA, MemberData.xml).

congress-legislators, the main member source, sometimes gives a departed member's last day as the
day before the seat fell vacant, and can take weeks to list a new member's committee seats. The
Clerk's file names, for each seat that changed hands during the Congress, the member who held it
before and the day the seat became vacant, plus every member's committee and subcommittee seats.
They are kept in two tables (db.SCHEMA), refilled whenever the file changes:

  clerk_vacates     one row per member who left their seat: the vacancy date, its cause as the
                    Clerk codes it ('D', 'R', ...) and the member who now holds the seat, if any
  clerk_committees  committee and subcommittee seats, with congress-legislators' committee ids
                    ('BA00' -> 'HSBA', 'BA01' -> 'HSBA01'; 'IG00' -> 'HLIG' and the joint
                    committees through committees-current.json's house_committee_id)

export.py uses them where congress-legislators is missing or late. The file always describes the
House now sitting; while it describes another Congress than the tracked one (after Jan 3 of a new
Congress, until TRACKER_CONGRESS moves), the tables keep the tracked Congress's last data.
"""
from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from datetime import datetime

from .config import CLERK_MEMBER_DATA, RAW_DIR
from .db import ensure_schema
from .fetch import download
from .state import Inputs, Synced

FILE = "MemberData.xml"
CODES_FILE = "committees-current.json"  # from congress-legislators (members.py), for the committee ids


def _text(el, path: str) -> str | None:
    value = el.findtext(path) if el is not None else None
    value = " ".join(value.split()) if value else ""
    return value or None


def _int(value) -> int | None:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _day(el) -> str | None:
    """ISO date of a <pred-vacate-date date="20250305">March  5, 2025</pred-vacate-date>."""
    if el is None:
        return None
    for value, fmt in ((el.get("date"), "%Y%m%d"), (" ".join((el.text or "").split()), "%B %d, %Y")):
        try:
            return datetime.strptime((value or "").strip(), fmt).date().isoformat()
        except ValueError:
            continue
    return None


def _ordinal(n: int) -> str:
    return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def check_member_data(body: bytes) -> None:
    """download()'s check: a page served in place of the file (an error or a bot check) is refused,
    so the last good file stays."""
    root = ET.fromstring(body)
    if root.tag != "MemberData" or root.find("members") is None:
        raise ValueError(f"<{root.tag}> is not a <MemberData> list of members")


def committee_codes(path) -> dict[str, str]:
    """{the Clerk's two-letter committee code: congress-legislators' id}, e.g. 'BA': 'HSBA',
    'IG': 'HLIG', 'IT': 'JSTX', from committees-current.json ({} when it is missing)."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {c["house_committee_id"]: c["thomas_id"] for c in data
            if isinstance(c, dict) and c.get("house_committee_id") and c.get("thomas_id")}


def parse_member_data(body: bytes, codes: dict | None = None) -> dict:
    """The parts of MemberData.xml the tables keep. body is the file's bytes: its XML prolog
    declares the encoding, so ElementTree decodes it."""
    root = ET.fromstring(body)
    codes = codes or {}
    names = {}
    for c in root.iterfind("committees/committee"):
        if c.get("comcode"):
            names[c.get("comcode").strip().upper()] = _text(c, "committee-fullname")
        for s in c.iterfind("subcommittee"):
            if s.get("subcomcode"):
                names[s.get("subcomcode").strip().upper()] = _text(s, "subcommittee-fullname")

    vacates, seats = {}, {}
    for m in root.iterfind("members/member"):
        bioguide = _text(m, "member-info/bioguideID")  # empty for a vacant seat
        for p in m.iterfind("predecessor-info"):
            pred, day = _text(p, "pred-memindex"), _day(p.find("pred-vacate-date"))
            if pred and day:
                vacates[pred] = (pred, day, (p.get("cause") or "").strip() or None, bioguide)
        assignments = m.find("committee-assignments")
        if not bioguide or assignments is None:
            continue
        for a in assignments:
            code = (a.get("comcode") if a.tag == "committee" else
                    a.get("subcomcode") if a.tag == "subcommittee" else None)
            code = (code or "").strip().upper()
            if len(code) < 3:
                continue
            parent = codes.get(code[:2]) or f"HS{code[:2]}"
            cid, pid = (parent, None) if a.tag == "committee" else (parent + code[2:], parent)
            seats[(bioguide, cid)] = (bioguide, cid, pid, names.get(code), _int(a.get("rank")),
                                      (a.get("leadership") or "").strip() or None)
    return {"congress": _int(root.findtext("title-info/congress-num")), "published": root.get("publish-date"),
            "vacates": sorted(vacates.values()), "committees": sorted(seats.values())}


def sync_clerk(conn, congress: int, force: bool = False, log=print) -> Synced:
    """Refill clerk_vacates and clerk_committees when MemberData.xml (or the committee ids it is
    read with) differs from what they were built from, on the first load, or with force. True when
    the tables were refilled."""
    dest = RAW_DIR / "clerk" / FILE
    # A small file: a short timeout and two attempts, so a Clerk server that hangs costs about a minute.
    download(CLERK_MEMBER_DATA, dest, timeout=30, retries=2, validate=check_member_data)
    ensure_schema(conn)
    codes_file = RAW_DIR / "legislators" / CODES_FILE
    inputs = Inputs(conn, "clerk:house", [dest], context=f"congress={congress}",
                    extra=[codes_file] if codes_file.exists() else [])
    first_load = not inputs.recorded
    if not (inputs.stale or force):
        log("clerk (house): unchanged")
        return Synced()
    data = parse_member_data(dest.read_bytes(), committee_codes(codes_file))
    if data["congress"] and data["congress"] != congress:
        log(f"clerk (house): MemberData.xml now lists the {_ordinal(data['congress'])} Congress's House; "
            f"keeping the {_ordinal(congress)} Congress's departures and committee seats")
        return Synced()
    with conn:
        conn.execute("DELETE FROM clerk_vacates")
        conn.execute("DELETE FROM clerk_committees")
        conn.executemany("INSERT INTO clerk_vacates (bioguide_id, vacate_date, cause, successor) "
                         "VALUES (?,?,?,?)", data["vacates"])
        conn.executemany("INSERT INTO clerk_committees (bioguide_id, committee_id, parent_id, name, rank, "
                         "title) VALUES (?,?,?,?,?,?)", data["committees"])
        inputs.record(conn)
    holders = len({row[0] for row in data["committees"]})
    log(f"clerk (house): {len(data['vacates'])} members who left their seats, {len(data['committees'])} "
        f"committee seats of {holders} members (list published {data['published'] or 'on an unknown date'})")
    return inputs.outcome(first_load)
