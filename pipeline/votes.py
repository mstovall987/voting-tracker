"""Roll-call votes from Voteview (voteview.com, UCLA), for the Senate and the House.

Voteview republishes every House and Senate roll call with each member's position, normally by
the morning after the vote. We use it because senate.gov's own XML feed blocks automated
downloads, and because it already carries each vote's required majority. Quorum calls are not
roll-call votes on a question, and Voteview leaves them out.
"""
from __future__ import annotations

import csv
import re
from collections import defaultdict

from .config import RAW_DIR, VOTEVIEW_BASE
from .db import ensure_schema
from .fetch import download
from .state import Inputs, Synced

PREFIX = {"senate": "S", "house": "H"}
# Voteview cast codes. Paired/announced positions (2-5) are not recorded votes, so they count
# as "Not Voting", the same way the official tallies treat them.
CAST = {"1": "Yea", "6": "Nay", "7": "Present", "8": "Present"}
PARTY = {"100": "D", "200": "R"}
DOC_RE = re.compile(r"^(HCONRES|HJRES|HRES|HR|SCONRES|SJRES|SRES|S)(\d+)$")
PASSAGE = {
    "on passage of the bill", "on passage", "on the joint resolution", "on the resolution",
    "on the concurrent resolution", "on the conference report", "on the resolution of ratification",
    "on overriding the veto",
}
NEGATIVE = ("rejected", "defeated", "failed", "not agreed", "not sustained", "not well taken",
            "not confirmed", "not invoked", "not passed")
POSITIVE = ("agreed", "passed", "confirmed", "sustained", "well taken", "adopted", "invoked",
            "ratified", "overridden")

VOTE_COLUMNS = ("vote_id", "chamber", "congress", "session", "number", "date", "question", "result",
                "description", "category", "document", "bill_id", "majority_req", "yea", "nay",
                "present", "not_voting", "passed", "source")

# ---- House vote kinds. The House words its questions differently from the Senate ("On Motion to
# Suspend the Rules and Pass", "On Agreeing to the Amendment", "On Ordering the Previous Question"),
# and several kinds can only be told apart by the description, so each House roll call gets a
# finer "kind" (explained on the website) plus a broad category for the filters.
RULE_RE = re.compile(r"^(Provid\w* for (the )?(consideration|disposition|concurrence|proceedings)|"
                     r"Relating to (the )?consideration|Waiving (a|the) requirement|"
                     r"Providing that section \d+ of House Resolution)", re.I)  # "Providng" typo too
HOUSE_RULES_RE = re.compile(r"^Adopting the Rules of the House", re.I)
IMPEACH_RE = re.compile(r"^Impeaching\b", re.I)
DISCIPLINE_RE = re.compile(r"^(Censuring|Reprimanding|Expelling|Disapproving the behavior|In the matter of)", re.I)
CRA_RE = re.compile(r"congressional disapproval|disap+r?ov\w* (of )?the rule (submitted|issued)", re.I)
WAR_RE = re.compile(r"war powers|from hostilities|removal of United States Armed Forces|"
                    r"remove (the )?United States Armed Forces", re.I)
EMERGENCY_RE = re.compile(r"national emergency", re.I)
BUDGET_RES_RE = re.compile(r"(establishing|setting forth) the congressional budget", re.I)
CONSTITUTION_RE = re.compile(r"^Proposing an amendment to the Constitution", re.I)

# Broad category (the website's filter chips) for each House kind; any kind not listed is
# "procedural", and every "suspend the rules" vote is "suspension" (house_category).
HOUSE_CAT = {
    **dict.fromkeys(("passage", "cra", "emergency", "war", "concur", "veto", "resolution",
                     "budgetResolution", "discipline", "houseRules", "constitutionalAmendment",
                     "conference", "impeach"), "passage"),
    **dict.fromkeys(("suspension", "suspensionAgree", "suspensionConcur"), "suspension"),
    "amendment": "amendment",
    **dict.fromkeys(("rule", "previousQuestion", "consideration"), "rule"),
    "speaker": "speaker",
}
# Votes that decide a measure itself (used by the key-vote rules and "final vote" logic).
HOUSE_FINAL_KINDS = frozenset((
    "passage", "suspension", "suspensionAgree", "suspensionConcur", "concur", "veto", "cra", "war",
    "emergency", "budgetResolution", "resolution", "constitutionalAmendment", "houseRules",
    "discipline", "conference", "impeach",
))


def bill_id_for(document: str, congress: int) -> str | None:
    m = DOC_RE.match(document or "")
    return f"{m.group(1).lower()}{int(m.group(2))}-{congress}" if m else None


def _house_question(question: str | None) -> str:
    return re.sub(r",\s*as (amended|modified)$", "", (question or "").strip(), flags=re.I).lower()


def house_kind(question: str | None, document: str | None = "", desc: str | None = "") -> str:
    """The kind of a House roll call (see GUIDE_HOUSE on the website). First match wins."""
    q = _house_question(question)
    doc = (document or "").strip().upper()
    d = (desc or "").strip()
    if "election of the speaker" in q:
        return "speaker"
    if q in ("call of the house", "call by states") or "quorum" in q:
        return "quorum"
    if "suspend the rules" in q:
        if CONSTITUTION_RE.search(d):
            return "constitutionalAmendment"
        if "concur" in q:
            return "suspensionConcur"
        if q.endswith("and agree") or "and agree to" in q:
            return "suspensionAgree"
        return "suspension"
    if "objections of the president" in q or "veto" in q:
        return "veto"
    if "previous question" in q:
        return "previousQuestion"
    if q.startswith("on motion to table"):
        return "impeachTable" if IMPEACH_RE.search(d) else "table"
    if "recommit" in q or q.startswith("on motion to commit"):
        return "recommit"
    if "conference report" in q:
        return "conference"
    if "instruct conferees" in q:
        return "instruct"
    if "concur" in q or "agree to the senate amendment" in q:
        return "concur"
    for word, kind in (("journal", "journal"), ("adjourn", "adjourn"), ("reconsider", "reconsider"),
                       ("refer", "refer"), ("discharge", "discharge"), ("consideration", "consideration")):
        if word in q:
            return kind
    if q.startswith("on retaining"):
        return "retainDivision"
    if "amendment" in q:
        return "amendment"
    if q.startswith("on passage"):
        for rx, kind in ((CONSTITUTION_RE, "constitutionalAmendment"), (CRA_RE, "cra"), (WAR_RE, "war"),
                         (EMERGENCY_RE, "emergency")):
            if rx.search(d):
                return kind
        return "passage"
    if q.startswith(("on agreeing to the resolution", "on agreeing to the concurrent resolution")):
        if HOUSE_RULES_RE.search(d):
            return "houseRules"
        if doc.startswith("HRES") and RULE_RE.search(d):
            return "rule"
        if IMPEACH_RE.search(d):
            return "impeach"
        if DISCIPLINE_RE.search(d):
            return "discipline"
        if WAR_RE.search(d):
            return "war"
        if BUDGET_RES_RE.search(d):
            return "budgetResolution"
        return "resolution"
    return "other"


def house_category(kind: str, question: str | None) -> str:
    if "suspend the rules" in _house_question(question):
        return "suspension"
    return HOUSE_CAT.get(kind, "procedural")


def classify(question: str, document: str, desc: str | None = "", chamber: str = "senate") -> str:
    """Broad category of a roll call. The Senate categories are unchanged by the House rules."""
    if chamber == "house":
        return house_category(house_kind(question, document, desc), question)
    q = (question or "").strip().lower()
    if document.startswith("PN"):
        return "nomination"
    if "cloture" in q:
        return "cloture"
    if q == "on the amendment":
        return "amendment"
    if q in PASSAGE or q.startswith("on the motion to concur") or "veto" in q:
        return "passage"
    if q.startswith("guilty"):
        return "impeachment"
    return "procedural"


def outcome(result: str) -> int | None:
    r = (result or "").lower()
    if any(w in r for w in NEGATIVE):
        return 0
    if any(w in r for w in POSITIVE):
        return 1
    return None


def _count(value: str | None) -> int:
    try:
        return int(float(value or 0))
    except ValueError:
        return 0


def sync_votes(conn, chamber: str, congress: int, force: bool = False, log=print) -> Synced:
    """Load one chamber's roll calls when a Voteview file differs from what they were built from
    (state.Inputs), on the first load, or with force. True when the votes were rebuilt."""
    prefix = PREFIX[chamber]
    raw = RAW_DIR / "voteview"
    names = {kind: f"{prefix}{congress}_{kind}.csv" for kind in ("rollcalls", "votes", "members")}
    for kind, name in names.items():
        download(f"{VOTEVIEW_BASE}/{kind}/{name}", raw / name)
    ensure_schema(conn)
    inputs = Inputs(conn, f"votes:{chamber}:{congress}", [raw / name for name in names.values()])
    have = conn.execute("SELECT COUNT(*) FROM votes WHERE chamber=? AND congress=?",
                        (chamber, congress)).fetchone()[0]
    if not (inputs.stale or force or not have):
        log(f"votes ({chamber}): unchanged, {have} roll calls")
        return Synced()

    def rows(kind):
        with open(raw / names[kind], newline="", encoding="utf-8") as fh:
            return list(csv.DictReader(fh))

    # Keyed by ICPSR: a member who switches parties gets a new ICPSR (and a second row), so one
    # bioguide ID can appear twice (e.g. Kevin Kiley, Republican and then Independent in 2026).
    members = {m["icpsr"]: m for m in rows("members")
               if m["chamber"].lower() == chamber and m["bioguide_id"]}
    by_roll = defaultdict(list)
    for v in rows("votes"):
        if v["cast_code"] != "0":
            by_roll[v["rollnumber"]].append(v)

    vote_rows, position_rows = [], []
    for rc in rows("rollcalls"):
        if chamber == "house" and house_kind(rc["vote_question"]) == "quorum":
            continue
        session, number = int(rc["session"]), int(rc["clerk_rollnumber"])
        vote_id = f"{prefix.lower()}{congress}-{session}-{number}"
        document = (rc["bill_number"] or "").strip().upper()
        tally = {"Yea": 0, "Nay": 0, "Present": 0, "Not Voting": 0}
        seen = set()
        for v in by_roll.get(rc["rollnumber"], []):
            m = members.get(v["icpsr"])
            if not m or m["bioguide_id"] in seen:
                continue
            seen.add(m["bioguide_id"])
            position = CAST.get(v["cast_code"], "Not Voting")
            tally[position] += 1
            position_rows.append((vote_id, m["bioguide_id"], position,
                                  PARTY.get(m["party_code"], "I"), m["state_abbrev"]))
        vote_rows.append((
            vote_id, chamber, congress, session, number, rc["date"], rc["vote_question"],
            rc["vote_result"], rc["vote_desc"],
            classify(rc["vote_question"], document, rc["vote_desc"], chamber), document,
            bill_id_for(document, congress), rc["majority_requirement"], tally["Yea"], tally["Nay"],
            tally["Present"], tally["Not Voting"], outcome(rc["vote_result"]), "voteview",
        ))

    # One ideology score per member: for a party switcher, the row with the most votes behind it.
    scores = {}
    for m in members.values():
        if not m["nominate_dim1"]:
            continue
        n = _count(m.get("nominate_number_of_votes"))
        if m["bioguide_id"] not in scores or n > scores[m["bioguide_id"]][0]:
            scores[m["bioguide_id"]] = (n, m)

    with conn:
        conn.execute("DELETE FROM vote_positions WHERE vote_id IN "
                     "(SELECT vote_id FROM votes WHERE chamber=? AND congress=?)", (chamber, congress))
        conn.execute("DELETE FROM votes WHERE chamber=? AND congress=?", (chamber, congress))
        conn.executemany(f"INSERT INTO votes ({','.join(VOTE_COLUMNS)}) "
                         f"VALUES ({','.join('?' * len(VOTE_COLUMNS))})", vote_rows)
        conn.executemany("INSERT OR REPLACE INTO vote_positions (vote_id, bioguide_id, position, party, state) "
                         "VALUES (?,?,?,?,?)", position_rows)
        conn.execute("DELETE FROM member_scores WHERE chamber=? AND congress=?", (chamber, congress))
        conn.executemany(
            "INSERT OR REPLACE INTO member_scores (bioguide_id, chamber, congress, nominate_dim1, nominate_dim2) "
            "VALUES (?,?,?,?,?)",
            [(bg, chamber, congress, float(m["nominate_dim1"]),
              float(m["nominate_dim2"]) if m["nominate_dim2"] else None) for bg, (_, m) in scores.items()])
        inputs.record(conn)
    log(f"votes ({chamber}): loaded {len(vote_rows)} roll calls, {len(position_rows)} positions")
    return inputs.outcome(first_load=not have)
