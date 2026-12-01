"""Shared settings: where files live, which Congress to track, and the data sources."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# TRACKER_DATA_DIR and TRACKER_WEB_DATA_DIR move these folders (e.g. to run against a scratch copy);
# without them the project's own data/ and web/data/ are used.
DATA_DIR = Path(os.environ.get("TRACKER_DATA_DIR") or ROOT / "data")  # raw downloads + SQLite database
RAW_DIR = DATA_DIR / "raw"
DB_PATH = DATA_DIR / "tracker.db"
WEB_DIR = ROOT / "web"
WEB_DATA_DIR = Path(os.environ.get("TRACKER_WEB_DATA_DIR") or WEB_DIR / "data")  # JSON the website reads

# 119th Congress = Jan 3, 2025 to Jan 3, 2027. Override with the TRACKER_CONGRESS env var (the
# GitHub workflow sets it). Moving to the next Congress is a deliberate step: see "The Congress
# rollover" in README.md.
CURRENT_CONGRESS = int(os.environ.get("TRACKER_CONGRESS") or "119")

USER_AGENT = "VotingTracker/0.1 (personal civic-data project)"

# Bump this whenever a change to the parsing code (members.py, votes.py, bills.py, clerk.py) changes
# what is stored in the database. Each of those steps remembers the version it last ran with (in
# sync_log) and re-processes everything once when it differs, so a cached database (CI) never keeps
# stale values.
PARSER_VERSION = 3

# Data sources: all free and public, no API key needed.
LEGISLATORS_BASE = "https://unitedstates.github.io/congress-legislators"
VOTEVIEW_BASE = "https://voteview.com/static/data/out"
GOVINFO_BULK = "https://www.govinfo.gov/bulkdata"
# The Clerk of the House's list of current members (about 560 KB): when members left their seats,
# and committee assignments that congress-legislators has not caught up with yet (see clerk.py).
CLERK_MEMBER_DATA = "https://clerk.house.gov/xml/lists/MemberData.xml"
PHOTO_URL = "https://bioguide.congress.gov/photo/{bioguide}.jpg"
# Smaller official photos (335x410, about 50-140 KB) for House lists and seat charts; the
# Biographical Directory's originals above run up to 1.4 MB. Used only when the Clerk has a photo
# for at least THUMB_MIN_COVERAGE of current House members (checked once per member, see photos.py).
THUMB_URL = "https://clerk.house.gov/images/members/{bioguide}.jpg"
THUMB_MIN_COVERAGE = 0.98

CHAMBERS = ("senate", "house")
SENATE_BILL_TYPES = ("s", "sjres", "sconres", "sres")
HOUSE_BILL_TYPES = ("hr", "hjres", "hconres", "hres")
BILL_TYPES = {"senate": SENATE_BILL_TYPES, "house": HOUSE_BILL_TYPES}
# Bills and joint resolutions: the measures that can become law.
MAIN_TYPES = {"senate": ("s", "sjres"), "house": ("hr", "hjres")}
SEATS = {"senate": 100, "house": 435}

# Places with a non-voting House member: five delegates and Puerto Rico's Resident Commissioner.
NONVOTING = {"DC", "PR", "GU", "VI", "AS", "MP"}

# House seats per state after the 2020 census (in effect from the 118th Congress, 2023).
APPORTIONMENT = {
    "AL": 7, "AK": 1, "AZ": 9, "AR": 4, "CA": 52, "CO": 8, "CT": 5, "DE": 1, "FL": 28, "GA": 14,
    "HI": 2, "ID": 2, "IL": 17, "IN": 9, "IA": 4, "KS": 4, "KY": 6, "LA": 6, "ME": 2, "MD": 8,
    "MA": 9, "MI": 13, "MN": 8, "MS": 4, "MO": 8, "MT": 2, "NE": 3, "NV": 4, "NH": 2, "NJ": 12,
    "NM": 3, "NY": 26, "NC": 14, "ND": 1, "OH": 15, "OK": 5, "OR": 6, "PA": 17, "RI": 2, "SC": 7,
    "SD": 1, "TN": 9, "TX": 38, "UT": 4, "VT": 1, "VA": 11, "WA": 10, "WV": 2, "WI": 8, "WY": 1,
}
assert len(APPORTIONMENT) == 50 and sum(APPORTIONMENT.values()) == 435


def congress_start(congress: int) -> str:
    """First day of a Congress (Jan 3 of an odd year, true since the 74th Congress)."""
    return f"{1789 + 2 * (congress - 1)}-01-03"


def congress_end(congress: int) -> str:
    return congress_start(congress + 1)
