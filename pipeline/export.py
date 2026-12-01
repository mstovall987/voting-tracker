"""Builds the static JSON files the website reads from the database: one folder per chamber
(web/data/senate/..., web/data/house/...) plus the bill details both chambers share
(web/data/bills/detail/...).

This is also where the per-member statistics are computed: attendance, party unity, agreement
with colleagues, sponsorship activity and month-by-month trends.

Definitions used (shown on the site too):
  * Missed votes    = roll calls a member was eligible for but did not vote on.
  * Party-line vote = a roll call where most voting Democrats and most voting Republicans took
                      opposite sides. Independents count with the party they caucus with. In the
                      House, the six non-voting members (who can vote only on amendments) are left
                      out of the party majorities, rankings, medians and other members' comparisons.
  * Party unity     = share of party-line votes where the member sided with their caucus.
  * Agreement       = share of roll calls (where both voted Yea or Nay) with the same position.
"""
from __future__ import annotations

import html
import json
import os
import re
import shutil
import sqlite3
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path
from statistics import median

from .bills import duplicate_laws
from .config import (APPORTIONMENT, BILL_TYPES, CHAMBERS, MAIN_TYPES, NONVOTING, PHOTO_URL, SEATS,
                     WEB_DATA_DIR, congress_end, congress_start)
from .fetch import utc_now
from .photos import house_thumbs
from .topics import LABELS as TOPIC_LABELS, TOPICS, topic_for_area, topic_from_text, vote_topic
from .votes import DISCIPLINE_RE, HOUSE_FINAL_KINDS, WAR_RE as HOUSE_WAR_RE, house_kind

BILL_LABEL = {"s": "S.", "sres": "S.Res.", "sjres": "S.J.Res.", "sconres": "S.Con.Res.",
              "hr": "H.R.", "hres": "H.Res.", "hjres": "H.J.Res.", "hconres": "H.Con.Res."}
CONGRESS_GOV_TYPE = {"s": "senate-bill", "sres": "senate-resolution",
                     "sjres": "senate-joint-resolution", "sconres": "senate-concurrent-resolution",
                     "hr": "house-bill", "hres": "house-resolution",
                     "hjres": "house-joint-resolution", "hconres": "house-concurrent-resolution"}
PARTY_LETTER = {"Democrat": "D", "Republican": "R", "Independent": "I"}
POSITIONS = ("Yea", "Nay", "Present", "Not Voting")
POS_CHAR = {"Yea": "Y", "Nay": "N", "Present": "P", "Not Voting": "-"}
ADVANCED = {"passed_senate", "passed_house", "passed_both", "to_president", "law", "vetoed"}
SHARD_SIZE = 50          # bills per detail file (keeps the file count manageable)
MIN_SHARED_VOTES = 25    # minimum overlap before reporting how often two members agree

SOURCES = {
    "votes:senate": ("Voteview (UCLA)", "https://voteview.com/data",
                     "Senate roll-call votes and each senator's position; DW-NOMINATE scores"),
    "bills:senate": ("GovInfo BILLSTATUS (Congress.gov data)", "https://www.govinfo.gov/bulkdata/BILLSTATUS",
                     "Bills, sponsors, cosponsors, actions and CRS summaries"),
    "members": ("@unitedstates/congress-legislators", "https://github.com/unitedstates/congress-legislators",
                "Senators, terms, contact info and committee assignments"),
}
HOUSE_SOURCES = {
    "votes:house": ("Voteview (UCLA)", "https://voteview.com/data",
                    "House roll-call votes and each representative's position; DW-NOMINATE scores"),
    "bills:house": ("GovInfo BILLSTATUS (Congress.gov data)", "https://www.govinfo.gov/bulkdata/BILLSTATUS",
                    "Bills, sponsors, cosponsors, actions, CRS summaries and amendment descriptions"),
    "members": ("@unitedstates/congress-legislators", "https://github.com/unitedstates/congress-legislators",
                "Representatives, terms, contact info and committee assignments"),
}
PHOTO_SOURCE = ("Office of the Clerk, U.S. House of Representatives", "https://clerk.house.gov",
                "Small official photos of current representatives")
# The Clerk's member data (the 'clerk:house' step: tables clerk_vacates and clerk_committees). When
# the small photos are used too, the footer shows the Clerk once, under this key.
CLERK_SOURCE_KEY = "clerk:house"
CLERK_MEMBER_DATA = "Official dates members left the House, and committee assignments of new members"
CLERK_DATA_AND_PHOTOS = ("Official dates members left the House, committee assignments of new members, "
                         "and small official photos")
# Where the bill details lived before both chambers shared them (removed by export_bills).
LEGACY_SHARD_DIR = Path("senate") / "bills" / "detail"


# --------------------------------------------------------------------------- helpers

def ordinal(n: int) -> str:
    suffix = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def parse_bill_id(bill_id: str | None):
    m = re.match(r"^([a-z]+)(\d+)-(\d+)$", bill_id or "")
    return (m.group(1), int(m.group(2)), int(m.group(3))) if m else (None, None, None)


def bill_label(bill_id: str) -> str:
    btype, number, _ = parse_bill_id(bill_id)
    return f"{BILL_LABEL.get(btype, (btype or '').upper())} {number}" if btype else bill_id


# Bills in the order they are downloaded (chamber, type, file name). Lists sorted by date keep this
# order for bills with the same date, so the output never depends on when a database row was stored.
TYPE_ORDER = {t: i for i, t in enumerate(t for ch in CHAMBERS for t in BILL_TYPES[ch])}


def bill_order(bill_id: str):
    return TYPE_ORDER.get(parse_bill_id(bill_id)[0], len(TYPE_ORDER)), bill_id


def bill_url(bill_id: str) -> str | None:
    btype, number, congress = parse_bill_id(bill_id)
    if btype not in CONGRESS_GOV_TYPE:
        return None
    return f"https://www.congress.gov/bill/{ordinal(congress)}-congress/{CONGRESS_GOV_TYPE[btype]}/{number}"


def party_letter(value: str | None) -> str | None:
    v = (value or "").strip()
    if v in PARTY_LETTER:
        return PARTY_LETTER[v]
    return v if v in ("D", "R") else ("I" if v else None)


def pct(num, den):
    return round(100.0 * num / den, 1) if den else None


def days_between(a: str, b: str) -> int:
    return abs((date.fromisoformat(b[:10]) - date.fromisoformat(a[:10])).days)


def month_range(first: str, last: str) -> list[str]:
    y, m = int(first[:4]), int(first[5:7])
    ey, em = int(last[:4]), int(last[5:7])
    out = []
    while (y, m) <= (ey, em):
        out.append(f"{y:04d}-{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def truncate(text: str | None, limit: int) -> str | None:
    if not text or len(text) <= limit:
        return text
    return text[:limit].rsplit(" ", 1)[0].rstrip(",;:") + "…"


TAG_RE = re.compile(r"<[^>]*>")


def plain_text(text: str | None) -> str | None:
    """Text with any markup removed, keeping the words. Some House action text carries an HTML link
    (discharge petitions: '(<a href="...">Discharge petition</a> text with signatures.)'). The bill
    page turns those into real links, but list rows show plain text."""
    if not text or "<" not in text:
        return text
    return re.sub(r"\s+", " ", TAG_RE.sub("", text)).strip()


# Complete HTML character references ("&#38;", "&#x27;", "&quot;"). Two sources escape their text for
# HTML: Voteview's Senate vote descriptions (from senate.gov: "Centers for Medicare &#38; Medicaid
# Services") and the titles of CBO cost estimates in BILLSTATUS ("CBO&#039;s", "&quot;...&quot;").
CHAR_REF_RE = re.compile(r"&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);")


def unescape_refs(text: str | None) -> str | None:
    """Text from an HTML-escaped source with its character references decoded, once. Only complete
    references are read, so a bare "&" (the House's descriptions write "Communities & Bird") stays."""
    if not text or "&" not in text:
        return text
    return CHAR_REF_RE.sub(lambda m: html.unescape(m.group(0)), text)


def vote_row(row) -> dict:
    """A `votes` table row as a dict, with its description decoded (unescape_refs). Every export
    reads roll calls through this, so the description is decoded once, before any rule sees it."""
    v = dict(row)
    v["description"] = unescape_refs(v["description"])
    return v


WEB_URL_RE = re.compile(r"h?(https?)://(?=\S)", re.I)


def web_url(value) -> str | None:
    """A link from the source data, safe to use as an href: trimmed, with the scheme in lower case
    and a doubled 'h' repaired (congress-legislators has 'hhttps://fine.house.gov/...'). None for
    anything that is not an http:// or https:// address."""
    text = value.strip() if isinstance(value, str) else ""
    m = WEB_URL_RE.match(text)
    return f"{m.group(1).lower()}://{text[m.end():]}" if m else None


def unique_actions(rows: list[dict]) -> list[dict]:
    """A bill's actions (bill_actions rows, in order) for its page, each one listed once. BILLSTATUS
    repeats some word for word ("Introduced in House" twice, a committee referral twice, "Became
    Public Law" on law day). A repeat has the date, time and text of an action already kept (no
    time counts as 00:00:00), so separate floor events that share their text at different times
    all stay. The kept copy takes the chamber or roll call of a dropped repeat when it has none."""
    kept, seen = [], {}
    for a in rows:
        key = (a["date"], a["time"] or "00:00:00", a["text"])
        row = seen.get(key)
        if row is None:
            row = seen[key] = {"d": a["date"], "t": a["text"], "ty": a["type"], "ch": a["chamber"],
                               "v": a["vote_ref"]}
            kept.append(row)
            continue
        if not row["ch"] and a["chamber"]:
            row["ch"] = a["chamber"]
        if not row["v"] and a["vote_ref"]:
            row["v"] = a["vote_ref"]
    return kept


def optional_rows(conn, sql: str, params=()) -> list:
    """Rows of a table that an older database may not have yet (the Clerk tables, filled by the
    'clerk:house' step): [] when it is missing, so the export falls back to congress-legislators."""
    try:
        return conn.execute(sql, params).fetchall()
    except sqlite3.OperationalError as err:
        if "no such" not in str(err):
            raise
        return []


def resident_commissioner_term_end(start_date: str) -> str:
    """Puerto Rico's Resident Commissioner serves four years, from the January after a presidential
    election (2021, 2025, 2029, ...). The legislators data lists the term one Congress at a time."""
    year = int(start_date[:4]) + 1
    while year % 4 != 1:
        year += 1
    return f"{year}-01-03"


def write_json(path: Path, obj) -> bool:
    data = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.read_text(encoding="utf-8") == data:
        return False
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(data, encoding="utf-8")
    tmp.replace(path)
    return True


def seat_code(state: str | None, district: int | None) -> str | None:
    """'CA-12', 'AK-AL' for a state with one seat, or just the place code for a non-voting seat."""
    if not state:
        return None
    if state in NONVOTING:
        return state
    if APPORTIONMENT.get(state) == 1 or not district:
        return f"{state}-AL"
    return f"{state}-{district}"


def member_role(state: str | None) -> str:
    if state == "PR":
        return "Resident Commissioner"
    return "Delegate" if state in NONVOTING else "Representative"


# --------------------------------------------------------------------------- loading

def load_committees(conn, chambers=("senate", "joint")) -> dict[str, list]:
    info = {r["committee_id"]: dict(r) for r in conn.execute("SELECT * FROM committees")}
    by_member = defaultdict(list)
    for r in conn.execute("SELECT * FROM committee_members ORDER BY committee_id"):
        c = info.get(r["committee_id"])
        if not c or c["chamber"] not in chambers:
            continue
        by_member[r["bioguide_id"]].append({
            "id": c["committee_id"], "pid": c["parent_id"], "name": c["name"], "url": web_url(c["url"]),
            "title": r["title"], "side": r["side"], "chamber": c["chamber"],
        })
    return {bg: committee_tree(rows) for bg, rows in by_member.items()}


def committee_tree(rows: list[dict]) -> list[dict]:
    """One member's committees (rows with id, pid, name, url, title, side, chamber, in committee id
    order) as a list of committees, each with its subcommittees, leadership roles first. A
    subcommittee whose committee is not among the rows is listed on its own."""
    mains = {r["id"]: {**r, "subs": []} for r in rows if not r["pid"]}
    for r in rows:
        if r["pid"]:
            parent = mains.get(r["pid"])
            if parent is not None:
                parent["subs"].append({"name": r["name"], "title": r["title"]})
            else:
                mains[r["id"]] = {**r, "subs": []}
    return [{k: v for k, v in c.items() if k not in ("pid",)}
            for c in sorted(mains.values(), key=lambda c: (c["title"] is None, c["name"] or ""))]


def name_key(name: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (name or "").lower()).strip()


def clerk_committees(conn) -> dict[str, list]:
    """{bioguide: committees} from the Clerk's member data (table clerk_committees), shaped like
    load_committees, for current representatives that congress-legislators lists on no committee
    (its committee file can lag weeks behind a new member's assignment). Names and links come from
    the committees table when it has the committee (by id, else by name: the Clerk's 'Permanent
    Select Committee on Intelligence' is congress-legislators' HLIG). `side` is left to load_members."""
    rows = optional_rows(conn, "SELECT * FROM clerk_committees ORDER BY bioguide_id, committee_id")
    if not rows:
        return {}
    info = {r["committee_id"]: dict(r) for r in conn.execute("SELECT * FROM committees")}
    by_name = {name_key(c["name"]): c for c in info.values() if c["chamber"] in ("house", "joint") and not c["parent_id"]}

    def clean(name):
        return re.sub(r"\s+", " ", name or "").strip() or None

    known = {}  # Clerk committee id -> committees row (None when the table does not have it)
    for r in rows:
        if not r["parent_id"] and r["committee_id"] not in known:
            name = clean(r["name"])
            known[r["committee_id"]] = (info.get(r["committee_id"]) or by_name.get(name_key(name))
                                        or by_name.get(name_key(f"House {name}")))
    by_member = defaultdict(list)
    for r in rows:
        name, pid = clean(r["name"]), r["parent_id"]
        c = info.get(r["committee_id"]) if pid else known.get(r["committee_id"])
        parent = known.get(pid) if pid else None
        by_member[r["bioguide_id"]].append({
            "id": c["committee_id"] if c else r["committee_id"],
            "pid": parent["committee_id"] if parent else pid,
            "name": c["name"] if c else name, "url": web_url(c["url"]) if c else None,
            "title": r["title"] or None, "side": None,
            "chamber": c["chamber"] if c else ("joint" if (name or "").startswith("Joint") else "house"),
        })
    return {bg: committee_tree(rs) for bg, rs in by_member.items()}


def clerk_vacate_dates(conn) -> dict[str, str]:
    """{bioguide: the day the Clerk records their seat became vacant} for House members who left
    during the Congress (table clerk_vacates). congress-legislators' end dates can be a day off."""
    out = {}
    for r in optional_rows(conn, "SELECT bioguide_id, vacate_date FROM clerk_vacates"):
        try:
            out[r["bioguide_id"]] = date.fromisoformat(r["vacate_date"] or "").isoformat()
        except (TypeError, ValueError):  # not an ISO date: keep congress-legislators' date
            continue
    return out


def load_members(conn, congress: int, today: str, chamber: str = "senate") -> list[dict]:
    """Everyone who served in the chamber during the Congress, current members first per seat.
    House rows get the seat fields (district, seat code, voting, role) and an empty `thumb`.

    Only terms that have started count, so a member-elect appears once sworn in. "Current" is
    judged against the Congress, not against the latest term on file: when congress-legislators
    adds the next Congress's terms (early January), a finished Congress keeps its final roster."""
    house = chamber == "house"
    start, end = congress_start(congress), congress_end(congress)
    until = min(today, end)  # a current member's term in this Congress runs at least this far
    members = {r["bioguide_id"]: dict(r) for r in conn.execute("SELECT * FROM members")}
    terms = defaultdict(list)
    for r in conn.execute("SELECT * FROM terms ORDER BY start_date"):
        terms[r["bioguide_id"]].append(dict(r))
    scores = dict(conn.execute("SELECT bioguide_id, nominate_dim1 FROM member_scores "
                               "WHERE chamber=? AND congress=?", (chamber, congress)).fetchall())
    committees = load_committees(conn, (chamber, "joint"))
    vacated = clerk_vacate_dates(conn) if house else {}
    from_clerk = clerk_committees(conn) if house else {}

    people = []
    for bg, ts in terms.items():
        m = members.get(bg)
        started = [t for t in ts if t["start_date"] <= today]
        mine = [t for t in started if t["chamber"] == chamber]
        here = [t for t in mine if t["start_date"] < end and (t["end_date"] or "9999-12-31") > start]
        if not m or not here:
            continue
        cur = here[-1]
        # Trust "is current" over an end date that has passed only for the member's latest term:
        # appointed senators' terms are listed as ending on the special-election date, but they
        # serve until a successor is sworn in.
        current = (cur["end_date"] or "9999-12-31") >= until or (bool(m["is_current"]) and cur is started[-1])
        party = party_letter(cur["party"]) or "I"
        caucus = party_letter(cur["caucus"]) if cur["caucus"] else party
        since = cur["start_date"]
        for prev in reversed(mine[:mine.index(cur)]):
            if prev["end_date"] and days_between(prev["end_date"], since) <= 45:
                since = prev["start_date"]
            else:
                break
        row = {
            "id": bg,
            "name": m["official_name"] or f"{m['first_name']} {m['last_name']}",
            "last": m["last_name"],
            "party": party,
            "caucus": caucus,
            "state": cur["state"],
        }
        if house:
            row.update({"district": cur["district"], "seat": seat_code(cur["state"], cur["district"]),
                        "voting": cur["state"] not in NONVOTING, "role": member_role(cur["state"])})
        else:
            row.update({"cls": cur["senate_class"], "rank": cur["state_rank"]})
        term_end, how = cur["end_date"], cur["how"]
        left = None if current else cur["end_date"]
        if left and cur["start_date"] <= vacated.get(bg, "") <= end:
            left = term_end = vacated[bg]  # the Clerk's record of the day the seat became vacant
        if house and current and cur["state"] == "PR":
            term_end = resident_commissioner_term_end(cur["start_date"])
        if house and not how and since > start:
            # The legislators data marks few of them, but the Constitution fills a House vacancy
            # only by election: anyone who took a seat after the Congress began won a special one.
            how = "special-election"
        row.update({
            "current": current,
            "since": since,
            "termEnd": term_end,
            "left": left,
            "how": how,
            "photo": PHOTO_URL.format(bioguide=bg),
        })
        if house:
            row["thumb"] = None  # filled in by export_chamber once photo coverage is known
        row.update({
            "ideo": scores.get(bg),
            "_m": m, "_terms": started, "_cur": cur,
            "_committees": committees.get(bg) or (from_clerk.get(bg, []) if current else []),
        })
        people.append(row)
    if from_clerk:  # the Clerk's assignments do not say which side: members of the majority sit on its side
        sides = Counter(p["caucus"] for p in people if p["current"] and p.get("voting"))
        majority = "R" if sides["R"] > sides["D"] else "D" if sides["D"] > sides["R"] else None
        for p in people:
            if p["current"] and not committees.get(p["id"]) and majority and p["caucus"] in ("D", "R"):
                for c in p["_committees"]:
                    c["side"] = "majority" if p["caucus"] == majority else "minority"
    if house:
        people.sort(key=lambda s: (s["state"] or "", s["district"] or 0, not s["current"], s["since"]))
    else:
        people.sort(key=lambda s: (s["state"] or "", not s["current"], s["cls"] or 0, s["since"]))
    return people


def load_senators(conn, congress: int, today: str) -> list[dict]:
    return load_members(conn, congress, today, "senate")


def member_names(conn, congress: int) -> dict[str, str]:
    """{bioguide: display name} for everyone who served in either chamber during the Congress, so
    a bill shows the same official sponsor name on both chambers' pages."""
    start, end = congress_start(congress), congress_end(congress)
    rows = conn.execute(
        "SELECT DISTINCT m.bioguide_id, m.official_name, m.first_name, m.last_name FROM members m "
        "JOIN terms t ON t.bioguide_id = m.bioguide_id WHERE t.chamber IN ('senate', 'house') "
        "AND t.start_date < ? AND COALESCE(t.end_date, '9999-12-31') > ?", (end, start))
    return {r["bioguide_id"]: r["official_name"] or f"{r['first_name']} {r['last_name']}" for r in rows}


def term_parts(t: dict) -> list[dict]:
    """A term split where the member changed party during it (congress-legislators'
    party_affiliations, e.g. Kevin Kiley: Republican, then Independent from 2026-03-09)."""
    try:
        parts = json.loads(t.get("parties_json") or "[]")
    except ValueError:
        parts = []
    if not parts:
        return [{"start": t["start_date"], "end": t["end_date"], "party": t["party"]}]
    return [{"start": p.get("start") or t["start_date"], "end": p.get("end") or t["end_date"],
             "party": p.get("party") or t["party"]} for p in parts]


def career(terms: list[dict]) -> list[dict]:
    """Merge back-to-back terms in the same seat and party into one span (a party change starts
    a new span)."""
    spans = []
    for t in terms:
        district = t["district"] if t["chamber"] == "house" else None
        for part in term_parts(t):
            party = party_letter(part["party"])
            key = (t["chamber"], t["state"], district, party)
            if spans and spans[-1]["_key"] == key and spans[-1]["end"] and \
                    days_between(spans[-1]["end"], part["start"]) <= 45:
                spans[-1]["end"] = part["end"]
            else:
                spans.append({"_key": key, "chamber": t["chamber"], "state": t["state"], "district": district,
                              "start": part["start"], "end": part["end"], "party": party})
    return [{k: v for k, v in s.items() if k != "_key"} for s in spans]


YOUTUBE_CHANNEL_RE = re.compile(r"UC[\w-]{22}", re.A)
# YouTube values in congress-legislators' social media file whose link is dead (checked in November
# 2026), keyed by the value so a corrected one is used as it is: the path that still reaches the
# member's channel, or None when nothing does (/<name>, /user/<name> and /@<name> all fail, the
# channel id shows "This channel does not exist", or the value is a placeholder).
YOUTUBE_FIXES = {
    "repcarbajal": "@repcarbajal", "RepDavidSchweikert": "user/RepDavidSchweikert",
    "RepJackBergman": None, "@RepJeffHurd03": None, "senatorklobuchar": None, "RepMarshaBlackburn": None,
    "kevincramer": None, "UCvdeJsDsV51tFb_hVqvtYGA": None, "UCYA1psY06vSf3QadHuCrmjQ": None,
    "YouTubeChannelID": None,
}


def youtube_url(social: dict) -> str | None:
    """The member's YouTube channel, or None. The channel id comes first: it never changes, while
    names get renamed or dropped (several members' names no longer work, but their ids do). A name
    that holds a channel id (UC + 22 characters) works only under /channel/."""
    channel_id, name = social.get("youtube_id"), social.get("youtube")
    if channel_id and YOUTUBE_CHANNEL_RE.fullmatch(channel_id) and channel_id not in YOUTUBE_FIXES:
        return f"https://www.youtube.com/channel/{channel_id}"
    path = YOUTUBE_FIXES.get(name, name) if name else None
    if not path:
        return None
    return f"https://www.youtube.com/{'channel/' if YOUTUBE_CHANNEL_RE.fullmatch(path) else ''}{path}"


def member_links(s: dict) -> dict:
    m, bg = s["_m"], s["id"]
    slug = re.sub(r"[^a-z]+", "-", f"{m['first_name']} {m['last_name']}".lower()).strip("-")
    links = {
        "Congress.gov": f"https://www.congress.gov/member/{slug}/{bg}",
        "Biography": f"https://bioguide.congress.gov/search/bio/{bg}",
    }
    if m["ballotpedia"]:
        links["Ballotpedia"] = "https://ballotpedia.org/" + m["ballotpedia"].replace(" ", "_")
    if m["wikipedia"]:
        links["Wikipedia"] = "https://en.wikipedia.org/wiki/" + m["wikipedia"].replace(" ", "_")
    if m["opensecrets_id"]:
        links["OpenSecrets"] = f"https://www.opensecrets.org/members-of-congress/summary?cid={m['opensecrets_id']}"
    social = json.loads(m["social_json"] or "{}")
    if social.get("twitter"):
        links["X / Twitter"] = f"https://x.com/{social['twitter']}"
    if social.get("facebook"):
        links["Facebook"] = f"https://www.facebook.com/{social['facebook']}"
    if social.get("instagram"):
        links["Instagram"] = f"https://www.instagram.com/{social['instagram']}"
    youtube = youtube_url(social)
    if youtube:
        links["YouTube"] = youtube
    return links


# --------------------------------------------------------------------------- House vote text

# BILLSTATUS words amendment purposes as "Amendment sought to ...", "Amendment prohibits ..." or
# (descriptions) "An amendment numbered 6 printed in House Report 119-38 to ...". The site shows
# them Senate style: "To ...".
AMENDMENT_LEAD_RE = re.compile(r"^(?:Amendment sought to|An amendment (?:numbered \d+ printed in .+? )?to)\s+"
                               r"(?!(?:the|a|an)\s)(?=\S)", re.I | re.S)  # not "An amendment to the amendment"
AMENDMENT_VERB_RE = re.compile(r"^Amendment ([a-z]{3,}s)\s+(?=\S)")
NOT_VERBS = {"this", "thus", "plus"}


def base_verb(word: str) -> str | None:
    """'prohibits' -> 'prohibit', 'modifies' -> 'modify', 'establishes' -> 'establish'
    (None if the word does not look like a verb ending in -s)."""
    if word in NOT_VERBS or word.endswith(("ss", "us", "is")):
        return None
    if word.endswith("ies"):
        return word[:-3] + "y"
    if word.endswith(("sses", "shes", "ches", "xes", "zzes", "oes")):
        return word[:-2]
    return word[:-1]


def coordinated_verbs(rest: str, description: str | None) -> str:
    """'... and prevents ...' -> '... and prevent ...', but only where the description uses that
    verb in the same way ('and to prevent', 'and prevent' or 'and preventing')."""
    desc = (description or "").lower()

    def fix(m):
        base = base_verb(m.group(1))
        if not base:
            return m.group(0)
        gerund = (base[:-1] if base.endswith("e") and not base.endswith("ee") else base) + "ing"
        found = re.search(rf"\band (?:to )?(?:{re.escape(base)}|{re.escape(gerund)})\b", desc)
        return f"and {base}" if found else m.group(0)

    return re.sub(r"\band ([a-z]{3,}s)\b", fix, rest)


def amendment_text(purpose: str | None, description: str | None) -> str | None:
    """The amendment's purpose (else its description), rewritten to start with "To ..."."""
    for raw in (purpose, description):
        text = re.sub(r"\s+", " ", raw or "").strip()
        if not text:
            continue
        m = AMENDMENT_LEAD_RE.match(text)
        if m:
            return "To " + text[m.end():]
        m = AMENDMENT_VERB_RE.match(text)
        verb = base_verb(m.group(1)) if m else None
        return (f"To {verb} " + coordinated_verbs(text[m.end():], description)) if verb else text
    return None


def amendment_texts(conn, congress: int) -> dict[str, tuple[str, str]]:
    """{House roll call id: (description, 'H.Amdt. N')} for roll calls on amendments."""
    out = {}
    for r in conn.execute("SELECT vote_id, amendment, purpose, description FROM amendment_votes "
                          "WHERE vote_id LIKE ? ORDER BY vote_id, bill_id, LENGTH(amendment), amendment",
                          (f"h{congress}-%",)):
        text = amendment_text(r["purpose"], r["description"])
        if text and r["vote_id"] not in out:
            out[r["vote_id"]] = (text, r["amendment"])
    return out


def house_vote_text(v: dict, amendments: dict) -> tuple[str, str | None, str | None]:
    """(kind, description, amendment number) of a House roll call (a `votes` table row). Amendment
    votes have no description in Voteview; it comes from the amended bill's BILLSTATUS record."""
    kind = house_kind(v["question"], v["document"], v["description"])
    desc, amdt = v["description"], None
    if kind == "amendment" and not (desc or "").strip() and v["vote_id"] in amendments:
        desc, amdt = amendments[v["vote_id"]]
    return kind, desc, amdt


# Bill numbers as rule descriptions write them: "(H.R. 471)", "H. J. Res 24", "S.J.Res. 18", "H. Con. Res. 14".
BILL_REF_RE = re.compile(r"(?<![A-Za-z.])(H\.\s*R\.|H\.\s*J\.\s*Res\.?|H\.\s*Con\.\s*Res\.?|H\.\s*Res\.?|"
                         r"S\.\s*J\.\s*Res\.?|S\.\s*Con\.\s*Res\.?|S\.\s*Res\.?|S\.)\s*(\d+)\b")


def named_bill(text: str | None, congress: int, bills: dict, skip: str | None = None) -> str | None:
    """First bill named in a description (e.g. "(H.R. 471)") that exists in the database."""
    for m in BILL_REF_RE.finditer(text or ""):
        bill_id = f"{re.sub(r'[^a-z]', '', m.group(1).lower())}{int(m.group(2))}-{congress}"
        if bill_id in bills and bill_id != skip:
            return bill_id
    return None


# House texts are filed by topic with the shared keyword rules (topics.py, shared with the Senate),
# after two House-only steps. First the names of other laws and agencies are left out: they say
# nothing about what the text does ("the Infrastructure Investment and Jobs Act", "the Northern
# Border Regional Commission"). Then a few foreign-aid and trade phrases are checked, because the
# shared rules would file "the Foreign Military Financing Program, the Global Health Programs"
# under health, "activities in foreign countries" under education and "duty-free treatment ... of
# imports from certain countries in Africa" under foreign policy first.
LAW_NAME = r"the\s+(?:(?:[A-Z0-9][\w'’.,-]*|and|of|for|the|on|to|in|a|an)\s+){0,15}?Act\b(?:,?\s+(?:of\s+)?\d{4})?"
LAW_NAME_RE = re.compile(r"\b" + LAW_NAME)
COMMISSION_RE = re.compile(r"\b(?:the\s+)?(?:[A-Z][\w'’.-]*\s+){1,4}Regional Commission\b")
# Countries, for "assistance to Jordan". Georgia is left out (also a state).
COUNTRIES = (
    "Afghanistan", "Albania", "Algeria", "Andorra", "Angola", "Antigua and Barbuda", "Argentina", "Armenia",
    "Australia", "Austria", "Azerbaijan", "Bahamas", "Bahrain", "Bangladesh", "Barbados", "Belarus", "Belgium",
    "Belize", "Benin", "Bhutan", "Bolivia", "Bosnia", "Botswana", "Brazil", "Brunei", "Bulgaria", "Burkina Faso",
    "Burma", "Burundi", "Cabo Verde", "Cambodia", "Cameroon", "Canada", "Cape Verde", "Central African Republic",
    "Chad", "Chile", "China", "Colombia", "Comoros", "Congo", "Costa Rica", "Croatia", "Cuba", "Cyprus",
    "Czech Republic", "Czechia", "Democratic Republic of the Congo", "Denmark", "Djibouti", "Dominica",
    "Dominican Republic", "Ecuador", "Egypt", "El Salvador", "Equatorial Guinea", "Eritrea", "Estonia", "Eswatini",
    "Ethiopia", "Fiji", "Finland", "France", "Gabon", "Gambia", "Gaza", "Germany", "Ghana", "Greece", "Grenada",
    "Guatemala", "Guinea", "Guinea-Bissau", "Guyana", "Haiti", "Honduras", "Hungary", "Iceland", "India",
    "Indonesia", "Iran", "Iraq", "Ireland", "Israel", "Italy", "Ivory Coast", "Jamaica", "Japan", "Jordan",
    "Kazakhstan", "Kenya", "Kiribati", "Korea", "Kosovo", "Kuwait", "Kyrgyzstan", "Laos", "Latvia", "Lebanon",
    "Lesotho", "Liberia", "Libya", "Liechtenstein", "Lithuania", "Luxembourg", "Madagascar", "Malawi", "Malaysia",
    "Maldives", "Mali", "Malta", "Marshall Islands", "Mauritania", "Mauritius", "Mexico", "Micronesia", "Moldova",
    "Monaco", "Mongolia", "Montenegro", "Morocco", "Mozambique", "Myanmar", "Namibia", "Nauru", "Nepal",
    "Netherlands", "New Zealand", "Nicaragua", "Niger", "Nigeria", "North Korea", "North Macedonia", "Norway",
    "Oman", "Pakistan", "Palau", "Palestine", "Panama", "Papua New Guinea", "Paraguay", "Peru", "Philippines",
    "Poland", "Portugal", "Qatar", "Romania", "Russia", "Rwanda", "Saint Kitts and Nevis", "Saint Lucia",
    "Saint Vincent and the Grenadines", "Samoa", "San Marino", "Sao Tome and Principe", "Saudi Arabia", "Senegal",
    "Serbia", "Seychelles", "Sierra Leone", "Singapore", "Slovakia", "Slovenia", "Solomon Islands", "Somalia",
    "South Africa", "South Korea", "South Sudan", "Spain", "Sri Lanka", "Sudan", "Suriname", "Sweden",
    "Switzerland", "Syria", "Taiwan", "Tajikistan", "Tanzania", "Thailand", "Timor-Leste", "Togo", "Tonga",
    "Trinidad and Tobago", "Tunisia", "Turkey", "Turkmenistan", "Tuvalu", "Uganda", "Ukraine",
    "United Arab Emirates", "United Kingdom", "Uruguay", "Uzbekistan", "Vanuatu", "Venezuela", "Vietnam",
    "West Bank", "Yemen", "Zambia", "Zimbabwe",
)
HOUSE_FOREIGN_RE = re.compile(
    r"(?i:foreign military financing|foreign countr(?:y|ies))"
    r"|\b(?i:assistance|aid|funds?|funding)\s+(?i:to|for)\s+(?:(?i:the)\s+)?"
    r"(?:(?i:government|people|armed forces|military)\s+of\s+(?:(?i:the)\s+)?)?"
    r"(?:" + "|".join(sorted(map(re.escape, COUNTRIES), key=len, reverse=True)) + r")\b(?!\s+City)")
HOUSE_TRADE_RE = re.compile(r"\bduty-free\b|\btrade preferences?\b", re.I)


def house_text_topic(text: str | None) -> str | None:
    """Topic of a House text (an amendment's purpose, or a bill's title as the House passed it),
    or None when it names no subject the rules know."""
    plain = COMMISSION_RE.sub(" ", LAW_NAME_RE.sub(" ", text or ""))
    if HOUSE_FOREIGN_RE.search(plain):
        return "foreign"
    if HOUSE_TRADE_RE.search(plain):
        return "economy"
    return topic_from_text(plain)


def house_vote_topic(v: dict, congress: int, bills: dict, summaries: dict, stage: dict | None = None) -> str:
    """A House roll call's topic. Rules and the votes around them are about the H.Res. that sets
    the debate, so they take the topic of the first bill the rule names. Only amendments are
    re-topicked from their own text (passage descriptions are short titles, not "A bill to"), and
    only on budget bills, like the Senate's (topics.vote_topic). `stage` (house_stage) gives the
    topic of the text the House voted on, for a bill the Senate later rewrote."""
    bill_tp = summaries[v["bill"]]["tp"] if v["bill"] in summaries else None
    if stage and stage.get("tp"):
        bill_tp = stage["tp"]
    if v["k"] in ("rule", "previousQuestion", "consideration"):
        named = named_bill(v["desc"], congress, bills, skip=v["bill"])
        if named:
            bill_tp = topic_for_area(bills[named]["policy_area"])
    text = (v["desc"] or "").strip() if v["k"] == "amendment" else ""
    if bill_tp == "budget" and v["cat"] != "nomination" and text.startswith("To "):
        return house_text_topic(text) or bill_tp
    return vote_topic(v["cat"], None, bill_tp)


# --------------------------------------------------------------------------- analysis

def analyze_votes(conn, congress: int, senators: list[dict], chamber: str = "senate", amendments=None):
    ids = [s["id"] for s in senators]
    caucus_of = {s["id"]: s["caucus"] for s in senators}
    # Non-voting House members (delegates) vote only on amendments; they keep their own numbers
    # but are left out of the party majorities, caucus trends and everyone else's agreement lists.
    nonvoting = {s["id"] for s in senators if s.get("voting") is False}
    amendments = amendments or {}
    votes = [vote_row(r) for r in conn.execute(
        "SELECT * FROM votes WHERE chamber=? AND congress=? ORDER BY date, session, number",
        (chamber, congress))]
    positions = defaultdict(dict)
    for r in conn.execute(
            "SELECT p.vote_id, p.bioguide_id, p.position, p.party FROM vote_positions p "
            "JOIN votes v ON v.vote_id = p.vote_id WHERE v.chamber=? AND v.congress=?",
            (chamber, congress)):
        positions[r["vote_id"]][r["bioguide_id"]] = (r["position"], r["party"])

    stats = {bg: Counter() for bg in ids}
    monthly = {bg: defaultdict(Counter) for bg in ids}
    caucus_monthly = defaultdict(Counter)
    yea_bits = dict.fromkeys(ids, 0)
    nay_bits = dict.fromkeys(ids, 0)
    out = []
    for idx, v in enumerate(votes):
        pos = positions.get(v["vote_id"], {})
        by_party = {"D": [0, 0, 0, 0], "R": [0, 0, 0, 0], "I": [0, 0, 0, 0]}
        side = {"D": Counter(), "R": Counter()}
        for bg, (p, party) in pos.items():
            by_party.setdefault(party or "I", [0, 0, 0, 0])[POSITIONS.index(p)] += 1
            c = caucus_of.get(bg)
            if c in side and p in ("Yea", "Nay") and bg not in nonvoting:
                side[c][p] += 1

        def majority(c):
            y, n = side[c]["Yea"], side[c]["Nay"]
            return "Y" if y > n else "N" if n > y else None

        dm, rm = majority("D"), majority("R")
        party_line = bool(dm and rm and dm != rm)
        month = v["date"][:7]
        for bg, (p, _party) in pos.items():
            if bg not in stats:
                continue
            s, mo = stats[bg], monthly[bg][month]
            s["eligible"] += 1
            mo["e"] += 1
            if p == "Not Voting":
                s["missed"] += 1
                mo["mv"] += 1
                continue
            if p == "Present":
                s["present"] += 1
                continue
            if p == "Yea":
                yea_bits[bg] |= 1 << idx
            else:
                nay_bits[bg] |= 1 << idx
            c = caucus_of.get(bg)
            if party_line and c in ("D", "R"):
                with_party = p[0] == (dm if c == "D" else rm)
                trend = bg not in nonvoting
                s["unity_votes"] += 1
                mo["uv"] += 1
                if trend:
                    caucus_monthly[(c, month)]["uv"] += 1
                if with_party:
                    s["unity_with"] += 1
                    mo["uw"] += 1
                    if trend:
                        caucus_monthly[(c, month)]["uw"] += 1
            if v["passed"] is not None:
                s["decided"] += 1
                if (p == "Yea") == bool(v["passed"]):
                    s["won"] += 1
        pos_text = "".join(POS_CHAR[pos[bg][0]] if bg in pos else "." for bg in ids)
        if chamber == "house":
            kind, desc, amdt = house_vote_text(v, amendments)
            row = {"id": v["vote_id"], "s": v["session"], "n": v["number"], "d": v["date"],
                   "q": v["question"], "r": v["result"], "desc": desc}
            if amdt:
                row["amdt"] = amdt
            row.update({"cat": v["category"], "k": kind, "doc": v["document"], "bill": v["bill_id"],
                        "req": v["majority_req"], "t": [v["yea"], v["nay"], v["present"], v["not_voting"]],
                        "p": by_party, "pl": party_line, "dm": dm, "rm": rm, "ok": v["passed"], "pos": pos_text})
            out.append(row)
            continue
        out.append({
            "id": v["vote_id"], "s": v["session"], "n": v["number"], "d": v["date"],
            "q": v["question"], "r": v["result"], "desc": v["description"], "cat": v["category"],
            "doc": v["document"], "bill": v["bill_id"], "req": v["majority_req"],
            "t": [v["yea"], v["nay"], v["present"], v["not_voting"]],
            "p": by_party, "pl": party_line, "dm": dm, "rm": rm, "ok": v["passed"],
            "pos": pos_text,
        })

    agreement = {}
    for a in ids:
        voted_a = yea_bits[a] | nay_bits[a]
        rows = []
        for b in ids:
            if a == b or b in nonvoting:
                continue
            both = (voted_a & (yea_bits[b] | nay_bits[b])).bit_count()
            if both < MIN_SHARED_VOTES:
                continue
            same = ((yea_bits[a] & yea_bits[b]) | (nay_bits[a] & nay_bits[b])).bit_count()
            rows.append((same / both, b, both))
        agreement[a] = rows
    return out, stats, monthly, caucus_monthly, agreement


def agreement_baseline(votes: list[dict], ids: list[str], listing: list[dict]) -> dict:
    """Typical agreement between two current members of the same caucus and of opposite caucuses
    (median over pairs with MIN_SHARED_VOTES+ shared Yea/Nay votes), exactly as the Compare page
    computes it; non-voting members are left out."""
    index = {bg: i for i, bg in enumerate(ids)}
    cur = [m for m in listing if m["current"] and m["caucus"] in ("D", "R") and m.get("voting", True)]
    codes = []
    for m in cur:
        i, yea, nay = index[m["id"]], 0, 0
        for bit, v in enumerate(votes):
            c = v["pos"][i]
            if c == "Y":
                yea |= 1 << bit
            elif c == "N":
                nay |= 1 << bit
        codes.append((yea, nay))
    same, cross = [], []
    for x in range(len(cur)):
        yx, nx = codes[x]
        for y in range(x + 1, len(cur)):
            yy, ny = codes[y]
            both = ((yx | nx) & (yy | ny)).bit_count()
            if both >= MIN_SHARED_VOTES:
                agree = ((yx & yy) | (nx & ny)).bit_count()
                (same if cur[x]["caucus"] == cur[y]["caucus"] else cross).append(100 * agree / both)

    def mid(values):
        return sorted(values)[len(values) // 2] if values else None

    return {"same": mid(same), "cross": mid(cross)}


def load_bills(conn, congress: int):
    rows = conn.execute("SELECT * FROM bills WHERE congress=?", (congress,)).fetchall()
    bills = {r["bill_id"]: dict(r) for r in sorted(rows, key=lambda r: bill_order(r["bill_id"]))}
    cos, actions, subjects = defaultdict(list), defaultdict(list), defaultdict(list)
    for r in conn.execute("SELECT c.* FROM cosponsors c JOIN bills b USING (bill_id) "
                          "WHERE b.congress=? ORDER BY c.date, c.name", (congress,)):
        cos[r["bill_id"]].append(dict(r))
    for r in conn.execute("SELECT a.* FROM bill_actions a JOIN bills b USING (bill_id) "
                          "WHERE b.congress=? ORDER BY a.bill_id, a.seq", (congress,)):
        actions[r["bill_id"]].append(dict(r))
    for r in conn.execute("SELECT s.* FROM bill_subjects s JOIN bills b USING (bill_id) "
                          "WHERE b.congress=? ORDER BY s.subject", (congress,)):
        subjects[r["bill_id"]].append(r["subject"])
    return bills, cos, actions, subjects


def chamber_scope(bills: dict, chamber: str, referenced: set) -> set:
    """The bills a chamber's pages cover: its own four types, anything its roll calls are about,
    and every measure that became law (so both chambers list all laws)."""
    types = BILL_TYPES[chamber]
    return {bid for bid, b in bills.items() if b["bill_type"] in types or bid in referenced or b["status"] == "law"}


def bill_summary(b: dict, cos_rows: list[dict], names: dict) -> dict:
    active = [c for c in cos_rows if not c["withdrawn_date"]]
    cp = Counter(c["party"] for c in active)
    return {
        "id": b["bill_id"], "label": bill_label(b["bill_id"]),
        "title": b["title"] or b["official_title"] or bill_label(b["bill_id"]),
        "intro": b["introduced_date"], "la": b["latest_action_date"],
        "lt": truncate(plain_text(b["latest_action_text"]), 200), "st": b["status"], "sd": b["status_date"],
        "pa": b["policy_area"], "tp": topic_for_area(b["policy_area"]),
        "cc": len(active), "cp": [cp.get("D", 0), cp.get("R", 0), cp.get("I", 0)],
        "sp": b["sponsor_id"], "spn": names.get(b["sponsor_id"]) or b["sponsor_name"],
        "spp": b["sponsor_party"], "sps": b["sponsor_state"], "law": b["law_number"],
    }


def topic_votes(votes: list[dict], ids: list[str]):
    """Per member and topic: Yea/Nay votes cast, party-line votes, and whose majority they
    sided with on those. Also each senator's Yea/Nay on final confirmation votes."""
    tstats = {bg: defaultdict(Counter) for bg in ids}
    confirms = {bg: Counter() for bg in ids}
    for v in votes:
        confirmation = v["cat"] == "nomination" and (v["q"] or "").strip().lower() == "on the nomination"
        for i, bg in enumerate(ids):
            p = v["pos"][i]
            if p != "Y" and p != "N":
                continue
            c = tstats[bg][v["tp"]]
            c["votes"] += 1
            if v["pl"]:  # parties on opposite sides, so p matches exactly one majority
                c["pl"] += 1
                c["withD" if p == v["dm"] else "withR"] += 1
            if confirmation:
                confirms[bg][p] += 1
    return tstats, confirms


# ---- key votes: the roll calls most people care about, picked by fixed, visible rules
CABINET_RE = re.compile(
    r"to be (Secretary of (?!the (Army|Navy|Air Force))|Attorney General|Director of National Intelligence|"
    r"Director of the Central Intelligence Agency|Director of the Office of Management and Budget|"
    r"Administrator of the Environmental Protection Agency|United States Trade Representative|"
    r"Representative of the United States of America to the United Nations|"
    r"Administrator of the Small Business Administration|Chief Justice of the United States|"
    r"Associate Justice of the Supreme Court|Chairman of the Board of Governors of the Federal Reserve)", re.I)
WAR_POWERS_RE = re.compile(r"war powers|from hostilities", re.I)
CLOSE_MARGIN = 2  # decided by this many votes or fewer (ties are broken by the Vice President)


def key_reasons(v: dict, bill: dict | None) -> list[str]:
    """Why a Senate roll call counts as a key vote (empty list if it doesn't). Reasons:
    law       final vote on a measure that became law
    passage   final passage of a bill, whatever the outcome
    budget    final vote on a budget resolution, reconciliation or spending bill
    veto      vote to override a veto
    cabinet   confirmation of a cabinet-level official, Supreme Court justice or Fed chair
    close     final passage or confirmation decided by 2 votes or fewer
    war       war powers resolutions (directing the President to end military action)"""
    reasons = []
    q = (v["q"] or "").strip().lower()
    confirmation = v["cat"] == "nomination" and q == "on the nomination"
    final = v["cat"] == "passage"
    if final:
        if bill and bill.get("st") == "law":
            reasons.append("law")
        elif q == "on passage of the bill":
            reasons.append("passage")
        if bill and bill.get("tp") == "budget":
            reasons.append("budget")
        if "veto" in q:
            reasons.append("veto")
    # A single roll call can confirm several nominees at once; judge it by the first one named.
    if confirmation and CABINET_RE.search((v["desc"] or "").split(";")[0]):
        reasons.append("cabinet")
    if (final or confirmation) and abs(v["t"][0] - v["t"][1]) <= CLOSE_MARGIN:
        reasons.append("close")
    if v["cat"] != "amendment" and WAR_POWERS_RE.search(f"{v['desc'] or ''} {(bill or {}).get('title') or ''}"):
        reasons.append("war")
    return reasons


MONEY_RE = re.compile(r"appropriations|continuing|reconciliation|rescission|congressional budget|"
                      r"debt (limit|ceiling)", re.I)
# The name of a law a measure amends ("To amend the Consolidated Appropriations Act, 2023 to extend
# ...") says nothing about the measure itself, so MONEY_RE ignores it (the bill's topic still counts).
AMENDED_LAW_RE = re.compile(
    r"\b(?i:amend(?:s|ing)?)\s+(?:(?:section|title|division|subtitle|part|chapter)\s+\S+\s+of\s+)*" + LAW_NAME)
CLOSE_SWITCHES = 2  # House: decided so narrowly that this many members switching would reverse it
RULE_KINDS = ("rule", "previousQuestion", "consideration")


def switches_to_flip(v: dict) -> int | None:
    """How many members would have had to switch sides to reverse the result (a tie fails)."""
    y, n, ok = v["t"][0], v["t"][1], v["ok"]
    if ok is None or y is None or n is None:
        return None
    if v.get("req") == "2/3":
        s = (y - 2 * n) // 3 + 1 if ok else -(-(2 * n - y) // 3)
    else:
        s = -(-(y - n) // 2) if ok else (n - y) // 2 + 1
    return s if s > 0 else None


def house_key_reasons(v: dict, bill: dict | None) -> list[str]:
    """Why a House roll call counts as a key vote (empty list if it doesn't). Final votes are the
    kinds in votes.HOUSE_FINAL_KINDS (passage, suspensions, concurring, veto overrides, ...). Reasons:
    law            final vote on a measure that became law
    budget         final vote on a budget measure (topic or title: appropriations, continuing,
                   reconciliation, rescission, congressional budget, debt limit; not counting
                   the name of a law the measure amends). For a vote taken before the Senate
                   rewrote the bill, the caller passes the text the House voted on (stage_bill).
    veto           vote to override a veto
    close          final vote that 2 or fewer members switching sides would have reversed
    war            any vote on a war powers measure except amendments and the rule for debating it
    ruleFailed     a rule for debating a bill that the House rejected
    discharge      a discharge motion that was adopted (bringing a measure to the floor)
    impeachment    impeachment, or tabling articles of impeachment
    speaker        election of the Speaker
    discipline     the vote that decided a censure, reprimand or similar resolution
    constitution   proposed constitutional amendment
    failedPassage  a bill or joint resolution that failed (other than veto, war powers or
                   constitutional amendment votes)
    houseRules     adoption of the rules of the House"""
    k, ok = v.get("k"), v["ok"]
    desc = v["desc"] or ""
    text = f"{desc} {(bill or {}).get('title') or ''}"
    final = k in HOUSE_FINAL_KINDS
    reasons = []
    if final:
        if bill and bill.get("st") == "law":
            reasons.append("law")
        if (bill and bill.get("tp") == "budget") or MONEY_RE.search(AMENDED_LAW_RE.sub(" ", text)):
            reasons.append("budget")
    if k == "veto":
        reasons.append("veto")
    if final:
        flips = switches_to_flip(v)
        if flips is not None and flips <= CLOSE_SWITCHES:
            reasons.append("close")
    if k != "amendment" and k not in RULE_KINDS and HOUSE_WAR_RE.search(text):
        reasons.append("war")
    if k == "rule" and ok == 0:
        reasons.append("ruleFailed")
    if k == "discharge" and ok == 1:
        reasons.append("discharge")
    if k in ("impeach", "impeachTable"):
        reasons.append("impeachment")
    if k == "speaker":
        reasons.append("speaker")
    if k == "discipline" or (k in ("table", "refer") and ok == 1 and DISCIPLINE_RE.search(desc)):
        reasons.append("discipline")
    if k == "constitutionalAmendment":
        reasons.append("constitution")
    btype = parse_bill_id((bill or {}).get("id"))[0]
    if final and ok == 0 and btype in ("hr", "hjres", "s", "sjres") and \
            k not in ("veto", "war", "constitutionalAmendment"):
        reasons.append("failedPassage")
    if k == "houseRules":
        reasons.append("houseRules")
    return reasons


# ---- House votes on a bill the Senate later rewrote. The Senate can pass a House bill "with an
# amendment" that replaces its text and title (H.R. 6500 passed the House as the AGOA Extension Act
# and became a stopgap spending law), so the House's earlier votes were on something else.
SENATE_AMENDED_RE = re.compile(r"^(?:Passed/agreed to in Senate:\s*)?Passed Senate\b[^.]*?\bwith (?:an )?amendments?\b",
                               re.I)
BILL_TITLE_RE = re.compile(r"^An?\s+(?:bill|act|joint resolution|concurrent resolution|resolution)\b", re.I)


def same_title(a: str | None, b: str | None) -> bool:
    """Titles that differ only in case, punctuation or a closing year ("Rescissions Act" and
    "Rescissions Act of 2025") count as the same."""
    def key(title):
        return re.sub(r"(?: of)? (?:19|20)\d\d$", "", name_key(title))
    return key(a) == key(b)


def close_titles(a: str | None, b: str | None) -> bool:
    """Titles that share at least three quarters of their words ("One Big Beautiful Bill Act" and
    the roll call's "One Big Beautiful Act")."""
    wa, wb = set(name_key(a).split()), set(name_key(b).split())
    return bool(wa and wb) and len(wa & wb) >= 0.75 * max(len(wa), len(wb))


def house_stage(conn, congress: int, bills: dict) -> dict[str, dict]:
    """{vote id: what the House voted on} for House roll calls on a House bill taken before the
    Senate passed that bill with an amendment, when the bill's title has changed since:
      vt    the title the House voted on: the description its roll calls recorded (the Clerk's),
            in the wording of the bill's short title when the two agree (the short title stored
            for the bill can also be a later one)
      text  that title with the other titles the roll calls recorded before the Senate amended
            the bill (the House's, and the Senate's on taking it up, e.g. "A bill to extend
            duty-free treatment ..."), to judge the vote by
      tp    the topic of that text (None when it names no subject)
    `bills` is load_bills' bills."""
    amended = {}  # bill -> the first day the Senate passed it with an amendment
    for a in conn.execute("SELECT a.bill_id, a.date, a.text FROM bill_actions a JOIN bills b USING (bill_id) "
                          "WHERE b.congress=? AND b.bill_type IN (?, ?, ?, ?)", (congress, *BILL_TYPES["house"])):
        if a["date"] and SENATE_AMENDED_RE.search(a["text"] or "") and a["date"] < amended.get(a["bill_id"], "9999"):
            amended[a["bill_id"]] = a["date"]
    house_votes, house_titles, senate_titles = defaultdict(list), defaultdict(list), defaultdict(list)
    for r in conn.execute("SELECT * FROM votes WHERE congress=? AND bill_id IS NOT NULL "
                          "ORDER BY date, chamber, session, number", (congress,)):
        v = vote_row(r)
        bid = v["bill_id"]
        if bid not in amended or bid not in bills or v["date"] >= amended[bid]:
            continue
        desc = re.sub(r"\s+", " ", v["description"] or "").strip()
        if v["chamber"] == "house":
            house_votes[bid].append(v["vote_id"])
            if desc and house_kind(v["question"], v["document"], v["description"]) != "amendment":
                house_titles[bid].append(desc)
        elif BILL_TITLE_RE.match(desc):
            senate_titles[bid].append(desc)
    out = {}
    for bid, ids in house_votes.items():
        b, recorded = bills[bid], house_titles[bid]
        short = b["short_title"]
        voted = short if short and (not recorded or any(close_titles(short, t) for t in recorded)) else \
            (recorded[-1] if recorded else short)
        if not voted or same_title(voted, b["title"] or b["official_title"] or bill_label(bid)):
            continue
        text = " ".join(dict.fromkeys([voted, *house_titles[bid], *senate_titles[bid]]))
        tp = "budget" if MONEY_RE.search(AMENDED_LAW_RE.sub(" ", text)) else house_text_topic(text)
        for vote_id in ids:
            out[vote_id] = {"vt": voted, "text": text, "tp": tp}
    return out


def stage_bill(bill: dict | None, stage: dict | None) -> dict | None:
    """A bill summary as house_key_reasons should see it for a vote taken before the Senate rewrote
    the bill: with the topic and titles of the text the House voted on."""
    if not bill or not stage:
        return bill
    return {**bill, "tp": stage["tp"] or bill["tp"], "title": stage["text"]}


PARTY_PLURAL = {"D": "Democrats", "R": "Republicans"}
CAUCUS_NAME = {"D": "the Democratic caucus", "R": "the Republican caucus"}


def join_and(parts) -> str:
    parts = list(parts)
    return parts[0] if len(parts) == 1 else ", ".join(parts[:-1]) + " and " + parts[-1]


def count_measures(n: int) -> str:
    return f"{n} bill or resolution" if n == 1 else f"{n} bills and resolutions"


def summarize(s: dict, st: dict, topic_rows: list[dict], ctx: dict) -> list[str]:
    """A few plain-English sentences built only from numbers shown elsewhere on the profile."""
    name = s["last"]
    if st["eligible"] < 40:
        cast = st["eligible"] - st.get("missed", 0)
        if cast <= 0:
            return [f"{name} has not cast a roll-call vote this Congress."]
        return [f"{name} cast only {cast} roll-call vote{'' if cast == 1 else 's'} this Congress, too few to summarize."]
    caucus = s["caucus"] if s["caucus"] in ("D", "R") else None
    own = ("the Democratic caucus" if s["party"] == "I" else PARTY_PLURAL[caucus]) if caucus else None
    other = PARTY_PLURAL["R" if caucus == "D" else "D"] if caucus else None
    med = ctx["medians"]
    out = []

    unity = st["unity"]
    if own and unity is not None:
        rank = ctx["unity_rank"].get(s["id"]) if s["current"] else None
        if rank == 1:
            out.append(f"{name} breaks with {own} more often than any other senator, siding with them on "
                       f"{unity:.1f}% of party-line votes.")
        elif rank and rank <= 10:
            out.append(f"{name} is among the senators most likely to break with {own}, siding with them on "
                       f"{unity:.1f}% of party-line votes ({ordinal(rank)}-lowest of {ctx['n_ranked']}).")
        elif unity >= 95:
            out.append(f"{name} is a dependable vote for {own}, siding with them on {unity:.1f}% of "
                       f"party-line votes.")
        else:
            out.append(f"{name} usually votes with {own}, siding with them on {unity:.1f}% of party-line votes.")
        crossings = []
        for t in topic_rows:
            if t["id"] == "other" or t["pl"] < 6:
                continue
            cross = t["withR"] if caucus == "D" else t["withD"]
            if cross >= 3 and cross / t["pl"] >= 0.2:
                crossings.append((cross / t["pl"], cross, t))
        crossings.sort(key=lambda c: (-c[0], -c[1]))
        if crossings:
            parts = [f"{TOPIC_LABELS[t['id']].lower()} ({cross} of {t['pl']}{' party-line votes' if i == 0 else ''})"
                     for i, (_, cross, t) in enumerate(crossings[:2])]
            out.append(f"{name} sides with {other} most often on {join_and(parts)}.")
        elif unity >= 95:
            out.append(f"There is no issue area where {name} regularly crosses party lines.")

    total = st["sponsored"]
    if total == 0:
        out.append(f"{name} has not introduced any bills or resolutions this Congress.")
    else:
        top = [t for t in sorted(topic_rows, key=lambda t: -t["sp"]) if t["sp"] and t["id"] != "other"][:2]
        parts = [f"{TOPIC_LABELS[t['id']].lower()} ({t['sp']})" for t in top]
        focus = f", most often on {join_and(parts)}" if parts else ""
        laws = st["enacted"]
        law_text = ("none has become law yet" if laws == 0 else "one has become law" if laws == 1
                    else f"{laws} have become law")
        out.append(f"{name} has introduced {count_measures(total)}{focus}; {law_text}.")
        bp, mbp = st["bipartisanPct"], med["bipartisanPct"]
        if bp is not None and mbp is not None and total >= 5:
            compare = ("more often than" if bp >= mbp + 10 else "less often than" if bp <= mbp - 10
                       else "about as often as")
            out.append(f"{bp:.0f}% of them have at least one cosponsor from the other party, {compare} "
                       f"the typical senator ({mbp:.0f}%).")

    c = ctx["confirms"].get(s["id"], {})
    yes, total_c = c.get("Y", 0), c.get("Y", 0) + c.get("N", 0)
    if total_c >= 10:
        out.append(f"On final confirmation votes, {name} voted for {round(100 * yes / total_c)}% of the "
                   f"President's nominees ({yes} of {total_c}).")

    mp, mm = st["missedPct"], med["missedPct"]
    if mp is not None and mm is not None and mp >= max(5.0, 2 * mm):
        out.append(f"{name} has missed {mp:.1f}% of roll-call votes, more than most senators (median {mm:.1f}%).")
    return out


MIN_SUMMARY_VOTES = 40  # House: Yea or Nay votes needed before a profile summary is written
MIN_UNITY_VOTES = 20    # House: party-line votes needed before describing a member's party unity


def summarize_house(s: dict, st: dict, topic_rows: list[dict], ctx: dict) -> list[str]:
    """House version of summarize(): "representatives", ranks as percentiles of the voting
    members, and a note on the limited voting rights of delegates. It is judged on the Yea or Nay
    votes a member actually cast, not on the votes they were eligible for."""
    name = s["last"]
    nonvoting = s.get("voting") is False
    out = []
    if nonvoting:
        who = "the non-voting Resident Commissioner" if s.get("role") == "Resident Commissioner" else "a non-voting delegate"
        eligible = st["eligible"]
        out.append(f"As {who}, {name} can vote only on amendments in the Committee of the Whole, so this "
                   f"attendance record covers {eligible} eligible vote{'' if eligible == 1 else 's'} "
                   f"({st['missed']} missed).")
    cast = st["eligible"] - st["missed"] - st["present"]
    if cast == 0:
        return out + [f"{name} has not cast a roll-call vote this Congress."]
    if cast < MIN_SUMMARY_VOTES:
        return out + [f"{name} cast only {cast} roll-call vote{'' if cast == 1 else 's'} this Congress, "
                      "too few to summarize."]
    caucus = s["caucus"] if s["caucus"] in ("D", "R") else None
    own = (CAUCUS_NAME[caucus] if s["party"] == "I" else PARTY_PLURAL[caucus]) if caucus else None
    other = PARTY_PLURAL["R" if caucus == "D" else "D"] if caucus else None
    med = ctx["medians"]

    unity = st["unity"]
    if own and unity is not None and st["partyLineVotes"] >= MIN_UNITY_VOTES:
        rank = ctx["unity_rank"].get(s["id"]) if s["current"] and not nonvoting else None
        n = ctx["n_ranked"]
        if rank == 1:
            out.append(f"{name} breaks with {own} more often than any other representative, siding with them "
                       f"on {unity:.1f}% of party-line votes.")
        elif rank and rank <= 0.10 * n:
            share = 5 if rank <= 0.05 * n else 10
            out.append(f"{name} is among the {share}% of representatives most likely to break with {own}, "
                       f"siding with them on {unity:.1f}% of party-line votes ({ordinal(rank)}-lowest of {n}).")
        elif unity >= 95:
            out.append(f"{name} is a dependable vote for {own}, siding with them on {unity:.1f}% of "
                       f"party-line votes.")
        else:
            out.append(f"{name} usually votes with {own}, siding with them on {unity:.1f}% of party-line votes.")
        crossings = []
        for t in topic_rows:
            if t["id"] == "other" or t["pl"] < 6:
                continue
            cross = t["withR"] if caucus == "D" else t["withD"]
            if cross >= 3 and cross / t["pl"] >= 0.2:
                crossings.append((cross / t["pl"], cross, t))
        crossings.sort(key=lambda c: (-c[0], -c[1]))
        if crossings:
            parts = [f"{TOPIC_LABELS[t['id']].lower()} ({cross} of {t['pl']}{' party-line votes' if i == 0 else ''})"
                     for i, (_, cross, t) in enumerate(crossings[:2])]
            out.append(f"{name} sides with {other} most often on {join_and(parts)}.")
        elif unity >= 95:
            out.append(f"There is no issue area where {name} regularly crosses party lines.")

    total = st["sponsored"]
    if total == 0:
        out.append(f"{name} has not introduced any bills or resolutions this Congress.")
    else:
        top = [t for t in sorted(topic_rows, key=lambda t: -t["sp"]) if t["sp"] and t["id"] != "other"][:2]
        parts = [f"{TOPIC_LABELS[t['id']].lower()} ({t['sp']})" for t in top]
        focus = f", most often on {join_and(parts)}" if parts else ""
        laws = st["enacted"]
        law_text = ("none has become law yet" if laws == 0 else "one has become law" if laws == 1
                    else f"{laws} have become law")
        out.append(f"{name} has introduced {count_measures(total)}{focus}; {law_text}.")
        bp, mbp = st["bipartisanPct"], med["bipartisanPct"]
        if bp is not None and mbp is not None and total >= 5:
            compare = ("more often than" if bp >= mbp + 10 else "less often than" if bp <= mbp - 10
                       else "about as often as")
            out.append(f"{bp:.0f}% of them have at least one cosponsor from the other party, {compare} "
                       f"the typical representative ({mbp:.0f}%).")

    mp, mm = st["missedPct"], med["missedPct"]
    if not nonvoting and mp is not None and mm is not None and mp >= max(5.0, 2 * mm):
        out.append(f"{name} has missed {mp:.1f}% of roll-call votes, more than most representatives "
                   f"(median {mm:.1f}%).")
    return out


def vacancies(listing: list[dict], today: str | None = None) -> list[dict]:
    """Voting seats with nobody in them: the 2020 apportionment minus current voting members. The
    previous holder is the former member who left last (with `today`, only one who has left by then)."""
    def seat_of(m):
        return (m["state"], 0 if APPORTIONMENT.get(m["state"]) == 1 else (m["district"] or 0))

    filled = {seat_of(m) for m in listing if m["current"] and m["voting"]}
    former = defaultdict(list)
    for m in listing:
        if not m["current"] and m["voting"] and not (today and (m["left"] or "") > today):
            former[seat_of(m)].append(m)
    out = []
    for state, seats in sorted(APPORTIONMENT.items()):
        for district in ([0] if seats == 1 else range(1, seats + 1)):
            if (state, district) in filled:
                continue
            prev = max(former.get((state, district), []), key=lambda m: m["left"] or "", default=None)
            out.append({"state": state, "district": district, "seat": seat_code(state, district),
                        "since": prev["left"] if prev else None,
                        "previous": prev["name"] if prev else None, "previousId": prev["id"] if prev else None})
    return out


# --------------------------------------------------------------------------- export

def export_chamber(conn, congress: int, chamber: str = "senate", log=print, out_dir=None) -> bool:
    """Write web/data/<chamber>/ (everything except the shared bill details, see export_bills).
    Returns False when the chamber has never been synced (nothing to write yet)."""
    house = chamber == "house"
    out = Path(out_dir or WEB_DATA_DIR) / chamber
    n_votes = conn.execute("SELECT COUNT(*) FROM votes WHERE chamber=? AND congress=?",
                           (chamber, congress)).fetchone()[0]
    if not n_votes and not conn.execute("SELECT 1 FROM sync_log WHERE source=?", (f"votes:{chamber}",)).fetchone():
        log(f"export ({chamber}): no roll calls loaded yet, skipped "
            f"(run: python -m pipeline update --chamber {chamber})")
        return False
    today = date.today().isoformat()
    start, end = congress_start(congress), congress_end(congress)
    if today >= end:
        log(f"export ({chamber}): the {ordinal(congress)} Congress ended on {end}, so this shows its final "
            f"roster; to follow the {ordinal(congress + 1)} Congress, see the README (TRACKER_CONGRESS)")
    senators = load_members(conn, congress, today, chamber)
    ids = [s["id"] for s in senators]
    caucus_of = {s["id"]: s["caucus"] for s in senators}
    names = {**member_names(conn, congress), **{s["id"]: s["name"] for s in senators}}
    nonvoting = {s["id"] for s in senators if s.get("voting") is False}

    votes, vstats, monthly, caucus_monthly, agreement = analyze_votes(
        conn, congress, senators, chamber, amendment_texts(conn, congress) if house else None)
    bills, cos, actions, subjects = load_bills(conn, congress)
    referenced = {v["bill"] for v in votes if v["bill"]}
    scope = chamber_scope(bills, chamber, referenced)
    summaries = {bid: bill_summary(b, cos[bid], names) for bid, b in bills.items() if bid in scope}
    stages = house_stage(conn, congress, bills) if house else {}
    for v in votes:  # each roll call takes its bill's topic (or its amendment's, on budget bills)
        if house:
            stage = stages.get(v["id"])
            if stage:  # the House voted on a text (and title) the Senate later replaced
                v["vt"] = stage["vt"]
            v["tp"] = house_vote_topic(v, congress, bills, summaries, stage)
            reasons = house_key_reasons(v, stage_bill(summaries.get(v["bill"]), stage))
        else:
            v["tp"] = vote_topic(v["cat"], v["desc"], summaries[v["bill"]]["tp"] if v["bill"] in summaries else None)
            reasons = key_reasons(v, summaries.get(v["bill"]))
        if reasons:
            v["key"] = reasons
    tstats, confirms = topic_votes(votes, ids)

    sponsored_by, cosponsored_by = defaultdict(list), defaultdict(list)
    for bid, b in bills.items():
        if b["bill_type"] in BILL_TYPES[chamber] and b["sponsor_id"]:
            sponsored_by[b["sponsor_id"]].append(bid)
        for c in cos[bid]:
            if not c["withdrawn_date"]:
                cosponsored_by[c["bioguide_id"]].append(c)

    def side_of(bioguide, party):
        return caucus_of.get(bioguide) or ("D" if party == "I" else party)

    last_month = min(today, end)[:7]
    if votes:
        last_month = max(last_month, votes[-1]["d"][:7])
    months = month_range(start, last_month)

    # ---- pass 1: every member's numbers (pass 2 compares them with chamber-wide medians)
    computed = {}
    for s in senators:
        bg = s["id"]
        st = vstats[bg]
        # Newest first; equal dates keep bill_order (stable sorts), so the order is reproducible.
        sp = sorted((bills[x] for x in sponsored_by.get(bg, [])), key=lambda b: bill_order(b["bill_id"]))
        sp.sort(key=lambda b: (b["introduced_date"] or "", b["number"]), reverse=True)
        co = sorted(cosponsored_by.get(bg, []), key=lambda c: bill_order(c["bill_id"]))
        co.sort(key=lambda c: c["date"] or "", reverse=True)
        my_side = side_of(bg, s["party"])
        bipartisan = sum(1 for b in sp if any(side_of(c["bioguide_id"], c["party"]) != my_side
                                             for c in cos[b["bill_id"]] if not c["withdrawn_date"]))
        cross_co = sum(1 for c in co if bills.get(c["bill_id"]) and
                       side_of(bills[c["bill_id"]]["sponsor_id"], bills[c["bill_id"]]["sponsor_party"]) != my_side)
        sp_bills = [b for b in sp if b["bill_type"] in MAIN_TYPES[chamber]]
        mon = monthly[bg]
        for b in sp:
            if b["introduced_date"]:
                mon[b["introduced_date"][:7]]["sp"] += 1
        for c in co:
            if c["date"]:
                mon[c["date"][:7]]["co"] += 1
        for b in sp:
            tstats[bg][summaries[b["bill_id"]]["tp"]]["sp"] += 1
        for c in co:
            if c["bill_id"] in summaries:
                tstats[bg][summaries[c["bill_id"]]["tp"]]["co"] += 1

        stats = {
            "eligible": st["eligible"], "missed": st["missed"], "present": st["present"],
            "missedPct": pct(st["missed"], st["eligible"]),
            "partyLineVotes": st["unity_votes"], "unity": pct(st["unity_with"], st["unity_votes"]),
            "winPct": pct(st["won"], st["decided"]),
            "sponsored": len(sp), "sponsoredBills": len(sp_bills), "sponsoredRes": len(sp) - len(sp_bills),
            "cosponsored": len(co),
            "enacted": sum(1 for b in sp if b["status"] == "law"),
            ("passedHouse" if house else "passedSenate"): sum(1 for b in sp_bills if b["status"] in ADVANCED),
            "bipartisan": bipartisan, "bipartisanPct": pct(bipartisan, len(sp)),
            "crossCosponsorPct": pct(cross_co, len(co)),
        }
        computed[bg] = (stats, sp, co)

    current_ids = [s["id"] for s in senators if s["current"]]
    voting_ids = [bg for bg in current_ids if bg not in nonvoting]  # the Senate: everyone

    def med(key):
        values = [computed[bg][0][key] for bg in voting_ids if computed[bg][0][key] is not None]
        return round(median(values), 1) if values else None

    medians = {k: med(k) for k in ("missedPct", "unity", "sponsored", "cosponsored", "bipartisanPct", "enacted")}
    ranked = sorted((computed[bg][0]["unity"], bg) for bg in voting_ids if computed[bg][0]["unity"] is not None)
    ctx = {"medians": medians, "unity_rank": {bg: i + 1 for i, (_, bg) in enumerate(ranked)},
           "n_ranked": len(ranked), "confirms": confirms}

    thumbs = house_thumbs(conn, current_ids, log=log) if house else {}
    for s in senators:
        if house and s["current"]:
            s["thumb"] = thumbs.get(s["id"])

    # ---- pass 2: per-member files
    listing = []
    for s in senators:
        bg = s["id"]
        stats, sp, co = computed[bg]
        mon = monthly[bg]
        public = {k: v for k, v in s.items() if not k.startswith("_")}
        listing.append({**public, "stats": stats})
        topic_rows = sorted(
            ({"id": tp, **{k: c[k] for k in ("votes", "pl", "withD", "withR", "sp", "co")}}
             for tp, c in tstats[bg].items()),
            key=lambda t: (-(t["pl"] + t["sp"] + t["votes"]), t["id"]))

        rows = agreement.get(bg, [])
        fmt = lambda r: {"id": r[1], "pct": round(100 * r[0], 1), "n": r[2]}
        cur = s["_cur"]
        detail = {
            **public,
            "official": s["_m"]["official_name"],
            "birthday": s["_m"]["birthday"],
            "gender": s["_m"]["gender"],
            "url": web_url(cur["url"]), "phone": cur["phone"], "office": cur["office"],
            "contact": web_url(cur["contact_form"]),
            "links": member_links(s),
            "career": career(s["_terms"]),
            "committees": s["_committees"],
            "stats": stats,
            "monthly": [{"m": m, "e": mon[m]["e"], "mv": mon[m]["mv"], "uv": mon[m]["uv"],
                         "uw": mon[m]["uw"], "sp": mon[m]["sp"], "co": mon[m]["co"]} for m in months],
            "agreement": {
                "top": [fmt(r) for r in sorted(rows, reverse=True)[:5]],
                "cross": [fmt(r) for r in sorted((r for r in rows if caucus_of.get(r[1]) != s["caucus"]),
                                                 reverse=True)[:5]],
                "ownLow": [fmt(r) for r in sorted(r for r in rows if caucus_of.get(r[1]) == s["caucus"])[:5]],
            },
            "policyAreas": Counter(b["policy_area"] for b in sp if b["policy_area"]).most_common(),
            "topics": topic_rows,
            "summary": (summarize_house if house else summarize)(s, stats, topic_rows, ctx),
            "sponsored": [summaries[b["bill_id"]] for b in sp],
            "cosponsored": [{**summaries[c["bill_id"]], "cd": c["date"], "orig": c["is_original"]}
                            for c in co if c["bill_id"] in summaries],
        }
        write_json(out / "members" / f"{bg}.json", detail)

    for stale in (out / "members").glob("*.json"):
        if stale.stem not in ids:
            stale.unlink()
    write_json(out / ("representatives.json" if house else "senators.json"), listing)

    # ---- votes (with every member's position, in `members` order)
    write_json(out / "votes.json", {
        "members": ids,
        "votes": votes,
        "bills": {bid: {"label": summaries[bid]["label"], "title": summaries[bid]["title"],
                        "st": summaries[bid]["st"], "law": summaries[bid]["law"]}
                  for bid in sorted(referenced) if bid in summaries},
    })

    # ---- bills: one searchable index (the details are shared by both chambers: export_bills)
    index = sorted(summaries.values(), key=lambda x: (x["intro"] or "", x["id"]), reverse=True)
    write_json(out / "bills" / "index.json", index)

    # ---- recent activity feed
    chamber_measures = [x for x in index if parse_bill_id(x["id"])[0] in BILL_TYPES[chamber]]
    write_json(out / "recent.json", {
        "introduced": chamber_measures[:60],
        "moving": sorted((x for x in summaries.values() if x["st"] not in ("introduced", None)),
                         key=lambda x: (x["la"] or "", x["id"]), reverse=True)[:60],
        "laws": sorted((x for x in summaries.values() if x["st"] == "law"),
                       key=lambda x: (x["sd"] or "", x["id"]), reverse=True),
    })

    # ---- topics: what is happening on each subject, and who leads or crosses party lines on it
    topic_list = [t for t in TOPICS if not (house and t["id"] == "nominations")]
    measures_by_topic, all_by_topic, votes_by_topic = defaultdict(list), defaultdict(list), defaultdict(list)
    for x in chamber_measures:
        measures_by_topic[x["tp"]].append(x)
    for x in summaries.values():
        all_by_topic[x["tp"]].append(x)
    for v in votes:
        votes_by_topic[v["tp"]].append(v)
    topics_out = []
    for t in topic_list:
        tid = t["id"]
        tb, tv = measures_by_topic.get(tid, []), votes_by_topic.get(tid, [])
        crossers = []
        for bg in voting_ids:
            c = tstats[bg].get(tid)
            if not c or c["pl"] < 3 or caucus_of[bg] not in ("D", "R"):
                continue
            cross = c["withR"] if caucus_of[bg] == "D" else c["withD"]
            if cross:
                crossers.append((cross / c["pl"], cross, c["pl"], bg))
        crossers.sort(key=lambda r: (-r[0], -r[1]))
        laws = sorted((x for x in all_by_topic.get(tid, []) if x["st"] == "law"),
                      key=lambda x: (x["sd"] or "", x["id"]), reverse=True)
        moving = sorted((x for x in all_by_topic.get(tid, []) if x["st"] not in ("introduced", None)),
                        key=lambda x: (x["la"] or "", x["id"]), reverse=True)
        sponsors = Counter(x["sp"] for x in tb if x["sp"] in current_ids)
        topics_out.append({
            "id": tid, "label": t["label"], "areas": t["areas"],
            "counts": {"bills": len(tb), "passed": sum(1 for x in tb if x["st"] in ADVANCED or x["st"] == "agreed_to"),
                       "laws": len(laws), "votes": len(tv), "partyLine": sum(1 for v in tv if v["pl"])},
            "topSponsors": [{"id": bg, "n": n} for bg, n in sponsors.most_common(6)],
            "crossers": [{"id": bg, "cross": cr, "n": n} for _, cr, n, bg in crossers[:6]],
            "newest": tb[:8], "moving": moving[:8], "laws": laws[:12],
            "recentVotes": [v["id"] for v in reversed(tv[-8:])],
        })
    write_json(out / "topics.json", topics_out)

    # ---- meta: freshness, composition, chamber-wide reference values
    current = [x for x in listing if x["current"]]
    voting = [x for x in current if x.get("voting", True)]
    sync = {r["source"]: dict(r) for r in conn.execute("SELECT * FROM sync_log")}
    intro_by_month = Counter((x["intro"] or "")[:7] for x in chamber_measures)
    laws_by_month = Counter((x["sd"] or "")[:7] for x in chamber_measures if x["st"] == "law")
    if house:
        counts = {"members": len(voting), "delegates": len(current) - len(voting),
                  "former": len(listing) - len(current), "votes": len(votes), "measures": len(chamber_measures)}
    else:
        counts = {"senators": len(current), "former": len(listing) - len(current),
                  "votes": len(votes), "measures": len(chamber_measures), "members": len(current)}
    sources = dict(HOUSE_SOURCES if house else SOURCES)
    stamps = {key: (sync.get(key, {}).get("checked_at"), sync.get(key, {}).get("changed_at")) for key in sources}
    clerk_data = house and CLERK_SOURCE_KEY in sync  # the 'clerk:house' step has run
    if thumbs or clerk_data:  # the Clerk appears once, for its member data and/or its photos
        used = [k for k, on in ((CLERK_SOURCE_KEY, clerk_data), ("photos:house", bool(thumbs))) if on]
        key = used[0]
        sources[key] = (PHOTO_SOURCE[0], PHOTO_SOURCE[1], CLERK_DATA_AND_PHOTOS if len(used) == 2
                        else CLERK_MEMBER_DATA if clerk_data else PHOTO_SOURCE[2])
        checked = [sync[k]["checked_at"] for k in used if sync.get(k, {}).get("checked_at")]
        changed = [sync[k]["changed_at"] for k in used if sync.get(k, {}).get("changed_at")]
        # "Checked" is the older of the two checks, "last changed" the newer change.
        stamps[key] = (min(checked) if checked else None, max(changed) if changed else None)
    meta = {
        "generatedAt": utc_now(),
        "chamber": chamber, "seats": SEATS[chamber],
        "congress": congress, "congressLabel": f"{ordinal(congress)} Congress",
        "congressStart": start, "congressEnd": end,
        "composition": Counter(x["party"] for x in voting),
        "counts": counts,
    }
    if house:
        meta["vacancies"] = vacancies(listing, today)
        meta["apportionment"] = dict(sorted(APPORTIONMENT.items()))
    meta.update({
        "latestVote": votes[-1]["d"] if votes else None,
        "latestBillUpdate": max((bills[bid]["update_date"] or "" for bid in scope), default=None),
        "months": months,
        "monthly": {"introduced": [intro_by_month.get(m, 0) for m in months],
                    "laws": [laws_by_month.get(m, 0) for m in months]},
        "caucusUnity": {c: [pct(caucus_monthly[(c, m)]["uw"], caucus_monthly[(c, m)]["uv"]) for m in months]
                        for c in ("D", "R")},
        "medians": medians,
        "agreementBaseline": agreement_baseline(votes, ids, listing),
        "topics": [{"id": t["id"], "label": t["label"], "areas": t["areas"]} for t in topic_list],
        "sources": [{"key": key, "name": name, "url": url, "what": what,
                     "checkedAt": stamps[key][0], "changedAt": stamps[key][1]}
                    for key, (name, url, what) in sources.items()],
    })
    write_json(out / "meta.json", meta)

    noun = "representatives" if house else "senators"
    log(f"export ({chamber}): {len(listing)} {noun} ({len(current)} current), {len(votes)} votes, "
        f"{len(summaries)} bills -> {out}")
    keyed = [v for v in votes if v.get("key")]
    by_reason = Counter(r for v in keyed for r in v["key"])
    log(f"export ({chamber}): {len(keyed)} key votes: "
        + ", ".join(f"{r} {n}" for r, n in by_reason.most_common()))
    return True


def export_senate(conn, congress: int, log=print) -> None:
    export_chamber(conn, congress, "senate", log=log)


# BILLSTATUS words a related bill's relationship ("Identical bill", "Procedurally related"), except for
# two codes the Government Publishing Office adds as a pair, so far on the record of a bill that became
# law for its companion bill: PrimaryCompanionBillBecameLaw and SecondaryCompanionBillBecameLaw.
COMPANION_CODES = frozenset({"PrimaryCompanionBillBecameLaw", "SecondaryCompanionBillBecameLaw"})
CAMEL_BREAK_RE = re.compile(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")


def camel_words(code: str) -> str:
    """'SomeNewCode' -> 'Some new code' (an acronym keeps its capitals: 'CRSNote' -> 'CRS note')."""
    first, *rest = CAMEL_BREAK_RE.sub(" ", code).split()
    return " ".join([first, *(w.lower() if w[1:].islower() else w for w in rest)])


def relation_words(rel: str | None, related_law: bool) -> str | None:
    """A related bill's relationship types (stored joined by ", ") with any code in plain words, each
    once, sorted. The companion codes read "Companion bill", or "Companion bill that became law" when
    the related bill is the one that became law; any other CamelCase code is split into words."""
    kinds = (rel or "").split(", ")
    if not any(k.isalnum() and CAMEL_BREAK_RE.search(k) for k in kinds):
        return rel
    words = set()
    for kind in kinds:
        if kind in COMPANION_CODES:
            kind = "Companion bill that became law" if related_law else "Companion bill"
        elif kind.isalnum() and CAMEL_BREAK_RE.search(kind):
            kind = camel_words(kind)
        words.add(kind)
    return ", ".join(sorted(words))


def export_bills(conn, congress: int, log=print, out_dir=None, remove_legacy: bool | None = None) -> None:
    """Write the bill details both chambers share: web/data/bills/detail/<type>-<number // 50>.json.
    Covers every bill in the database (the union of both chambers' scopes), with the roll calls of
    both chambers. Run it after the chamber exports, whichever chambers were exported."""
    base = Path(out_dir or WEB_DATA_DIR)
    out = base / "bills" / "detail"
    bills, cos, actions, subjects = load_bills(conn, congress)
    names = member_names(conn, congress)
    summaries = {bid: bill_summary(b, cos[bid], names) for bid, b in bills.items()}
    amendments = amendment_texts(conn, congress)
    stages = house_stage(conn, congress, bills)

    votes_by_bill = defaultdict(list)
    for r in conn.execute("SELECT * FROM votes WHERE congress=? AND bill_id IS NOT NULL "
                          "ORDER BY date, chamber, session, number", (congress,)):
        v = vote_row(r)
        bill = summaries.get(v["bill_id"])
        base_vote = {"q": v["question"], "cat": v["category"], "ok": v["passed"], "req": v["majority_req"],
                     "t": [v["yea"], v["nay"], v["present"], v["not_voting"]]}
        stage = stages.get(v["vote_id"])  # House votes only
        if v["chamber"] == "house":
            kind, desc, amdt = house_vote_text(v, amendments)
            reasons = house_key_reasons({**base_vote, "desc": desc, "k": kind}, stage_bill(bill, stage))
        else:
            kind, desc, amdt = None, v["description"], None
            reasons = key_reasons({**base_vote, "desc": desc}, bill)
        row = {"id": v["vote_id"], "d": v["date"], "q": v["question"], "r": v["result"], "t": base_vote["t"],
               "cat": v["category"], "desc": desc, "ok": v["passed"], "key": reasons or None,
               "ch": v["chamber"], "k": kind}
        if amdt:
            row["amdt"] = amdt
        if stage:
            row["vt"] = stage["vt"]
        votes_by_bill[v["bill_id"]].append(row)

    laws = {bid for bid, b in bills.items() if b["law_number"]}  # for relation_words
    shards = defaultdict(dict)
    for bid, b in bills.items():
        shards[f"{b['bill_type']}-{b['number'] // SHARD_SIZE}"][bid] = {
            **summaries[bid],
            "shortTitle": b["short_title"], "officialTitle": b["official_title"],
            "summary": b["summary"], "summaryVersion": b["summary_version"],
            "textUrl": web_url(b["text_url"]), "url": bill_url(bid), "origin": b["origin_chamber"],
            "committees": json.loads(b["committees_json"] or "[]"),
            "related": [{**r, "rel": relation_words(r.get("rel"), r.get("id") in laws)}
                        for r in json.loads(b["related_json"] or "[]")],
            "cbo": [{**c, "title": unescape_refs(c.get("title")), "url": web_url(c.get("url"))}
                    for c in json.loads(b["cbo_json"] or "[]")],
            "stages": json.loads(b["stages_json"] or "{}"),
            "subjects": subjects.get(bid, []),
            "cosponsors": [{"id": c["bioguide_id"], "name": names.get(c["bioguide_id"]) or c["name"],
                            "party": c["party"], "state": c["state"], "d": c["date"],
                            "orig": c["is_original"], "wd": c["withdrawn_date"]} for c in cos[bid]],
            "actions": unique_actions(actions.get(bid, [])),
            "votes": votes_by_bill.get(bid, []),
            "updated": b["update_date"],
        }
    written = sum(write_json(out / f"{key}.json", payload) for key, payload in shards.items())
    # The list of files, so the website can tell a bill number past the last one is unknown without
    # requesting a file that does not exist (web/js/data.js loadBill). Kept outside detail/.
    write_json(base / "bills" / "shards.json", sorted(shards))
    removed = 0
    for stale in out.glob("*.json"):
        if stale.stem not in shards:
            stale.unlink()
            removed += 1
    for law, claimed_by in duplicate_laws(conn, congress):
        log(f"WARNING bills: {law} is claimed by more than one bill: {claimed_by}")
    log(f"export (bills): {len(bills)} bills in {len(shards)} files ({written} changed, {removed} removed) -> {out}")

    # Bill details used to live under senate/bills/detail/. TRACKER_KEEP_LEGACY_SHARDS=1 keeps that
    # old copy (only useful while an older version of the website that still reads it is served).
    if remove_legacy is None:
        remove_legacy = not os.environ.get("TRACKER_KEEP_LEGACY_SHARDS")
    legacy = base / LEGACY_SHARD_DIR
    if remove_legacy and legacy.is_dir():
        try:  # cleanup only: never fail the run over it (e.g. OneDrive holding the folder open)
            shutil.rmtree(legacy)
            log(f"export (bills): removed the old copy in {legacy}")
        except OSError as err:
            log(f"WARNING export (bills): could not fully remove the old copy in {legacy} ({err}); "
                "it is no longer used and can be deleted by hand")
