"""SQLite schema and connection helper. The database (data/tracker.db) is the source of truth;
the website's JSON files are generated from it by export.py."""
from __future__ import annotations

import sqlite3

from .config import DB_PATH

SCHEMA = """
CREATE TABLE IF NOT EXISTS members (
    bioguide_id    TEXT PRIMARY KEY,     -- Congress's permanent member ID, e.g. S000148
    first_name     TEXT,
    middle_name    TEXT,
    last_name      TEXT,
    suffix         TEXT,
    nickname       TEXT,
    official_name  TEXT,
    birthday       TEXT,
    gender         TEXT,
    lis_id         TEXT,
    icpsr          INTEGER,
    govtrack_id    INTEGER,
    opensecrets_id TEXT,
    ballotpedia    TEXT,
    wikipedia      TEXT,
    is_current     INTEGER NOT NULL DEFAULT 0,
    social_json    TEXT
);
CREATE TABLE IF NOT EXISTS terms (
    bioguide_id  TEXT NOT NULL,
    chamber      TEXT NOT NULL,          -- 'senate' | 'house'
    start_date   TEXT NOT NULL,
    end_date     TEXT,
    state        TEXT,
    district     INTEGER,
    senate_class INTEGER,
    state_rank   TEXT,
    party        TEXT,
    caucus       TEXT,                   -- set for independents, e.g. 'Democrat'
    how          TEXT,                   -- e.g. 'appointment'
    url          TEXT,
    phone        TEXT,
    office       TEXT,
    contact_form TEXT,
    parties_json TEXT,                   -- party changes during the term (party_affiliations), JSON
    PRIMARY KEY (bioguide_id, chamber, start_date)
);
CREATE TABLE IF NOT EXISTS committees (
    committee_id TEXT PRIMARY KEY,
    name         TEXT,
    chamber      TEXT,
    parent_id    TEXT,
    url          TEXT
);
CREATE TABLE IF NOT EXISTS committee_members (
    committee_id TEXT NOT NULL,
    bioguide_id  TEXT NOT NULL,
    side         TEXT,                   -- 'majority' | 'minority'
    title        TEXT,
    rank         INTEGER,
    PRIMARY KEY (committee_id, bioguide_id)
);
CREATE TABLE IF NOT EXISTS member_scores (
    bioguide_id   TEXT NOT NULL,
    chamber       TEXT NOT NULL,
    congress      INTEGER NOT NULL,
    nominate_dim1 REAL,                  -- DW-NOMINATE: -1 most liberal .. +1 most conservative
    nominate_dim2 REAL,
    PRIMARY KEY (bioguide_id, chamber, congress)
);
CREATE TABLE IF NOT EXISTS votes (
    vote_id      TEXT PRIMARY KEY,       -- e.g. 's119-2-256' = Senate, 119th Congress, session 2, roll call 256
    chamber      TEXT NOT NULL,
    congress     INTEGER NOT NULL,
    session      INTEGER NOT NULL,
    number       INTEGER NOT NULL,
    date         TEXT NOT NULL,
    question     TEXT,
    result       TEXT,
    description  TEXT,
    category     TEXT,                   -- Senate: passage | nomination | amendment | cloture | impeachment
                                         -- | procedural; House: passage | suspension | amendment | rule
                                         -- | procedural | speaker (votes.classify)
    document     TEXT,                   -- e.g. 'HR1', 'PN1129'
    bill_id      TEXT,                   -- e.g. 'hr1-119' when the vote concerns a bill
    majority_req TEXT,
    yea          INTEGER,
    nay          INTEGER,
    present      INTEGER,
    not_voting   INTEGER,
    passed       INTEGER,
    source       TEXT
);
CREATE INDEX IF NOT EXISTS votes_bill ON votes(bill_id);
CREATE TABLE IF NOT EXISTS vote_positions (
    vote_id     TEXT NOT NULL,
    bioguide_id TEXT NOT NULL,
    position    TEXT NOT NULL,           -- Yea | Nay | Present | Not Voting
    party       TEXT,                    -- D | R | I at the time of the vote
    state       TEXT,
    PRIMARY KEY (vote_id, bioguide_id)
);
CREATE INDEX IF NOT EXISTS positions_member ON vote_positions(bioguide_id);
CREATE TABLE IF NOT EXISTS bills (
    bill_id            TEXT PRIMARY KEY, -- e.g. 's5-119'
    congress           INTEGER NOT NULL,
    bill_type          TEXT NOT NULL,
    number             INTEGER NOT NULL,
    title              TEXT,
    short_title        TEXT,
    official_title     TEXT,
    introduced_date    TEXT,
    origin_chamber     TEXT,
    sponsor_id         TEXT,
    sponsor_name       TEXT,
    sponsor_party      TEXT,
    sponsor_state      TEXT,
    policy_area        TEXT,
    latest_action_date TEXT,
    latest_action_text TEXT,
    status             TEXT,
    status_date        TEXT,
    law_number         TEXT,
    summary            TEXT,
    summary_version    TEXT,
    text_url           TEXT,
    committees_json    TEXT,
    related_json       TEXT,
    cbo_json           TEXT,
    update_date        TEXT,
    stages_json        TEXT              -- {milestone: first date}, e.g. {"passed_senate": "2025-03-04"}
);
CREATE INDEX IF NOT EXISTS bills_sponsor ON bills(sponsor_id);
CREATE TABLE IF NOT EXISTS cosponsors (
    bill_id        TEXT NOT NULL,
    bioguide_id    TEXT NOT NULL,
    name           TEXT,
    party          TEXT,
    state          TEXT,
    date           TEXT,
    is_original    INTEGER,
    withdrawn_date TEXT,
    PRIMARY KEY (bill_id, bioguide_id)
);
CREATE INDEX IF NOT EXISTS cosponsors_member ON cosponsors(bioguide_id);
CREATE TABLE IF NOT EXISTS bill_actions (
    bill_id  TEXT NOT NULL,
    seq      INTEGER NOT NULL,
    date     TEXT,
    time     TEXT,
    text     TEXT,
    type     TEXT,
    chamber  TEXT,
    vote_ref TEXT,                       -- roll call id when the action was a recorded vote
    PRIMARY KEY (bill_id, seq)
);
CREATE TABLE IF NOT EXISTS bill_subjects (
    bill_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    PRIMARY KEY (bill_id, subject)
);
CREATE TABLE IF NOT EXISTS amendment_votes ( -- roll calls on amendments, from BILLSTATUS <amendments>
    vote_id     TEXT NOT NULL,               -- e.g. 'h119-1-82' (chamber, Congress, session, roll call)
    bill_id     TEXT NOT NULL,               -- the measure the amendment would change
    amendment   TEXT NOT NULL,               -- e.g. 'H.Amdt. 15'
    purpose     TEXT,                        -- "Amendment sought to ..."
    description TEXT,                        -- "An amendment numbered 6 printed in House Report ... to ..."
    PRIMARY KEY (vote_id, bill_id, amendment)
);
CREATE TABLE IF NOT EXISTS photo_checks (   -- whether a member's small photo exists (checked once)
    bioguide_id TEXT PRIMARY KEY,
    url         TEXT NOT NULL,
    ok          INTEGER NOT NULL,            -- 1 = the URL served an image, 0 = it did not
    checked_at  TEXT NOT NULL,
    unsure      INTEGER                      -- 1 = the check could not tell (ok is then 0), asked again after a day
);
CREATE TABLE IF NOT EXISTS source_files (   -- last-modified stamps of individual source files
    source        TEXT NOT NULL,
    name          TEXT NOT NULL,
    last_modified TEXT,
    PRIMARY KEY (source, name)
);
CREATE TABLE IF NOT EXISTS loaded_files (   -- the version of each downloaded file that stored data came from
    loader    TEXT NOT NULL,                 -- the step that read it: 'members', 'votes:house:119', 'clerk:house'
    path      TEXT NOT NULL,                 -- folder under data/raw and file name, e.g. 'voteview/H119_votes.csv'
    sha256    TEXT NOT NULL,
    context   TEXT,                          -- what else the data depends on, e.g. 'congress=119'
    loaded_at TEXT NOT NULL,
    PRIMARY KEY (loader, path)
);
CREATE TABLE IF NOT EXISTS clerk_vacates (      -- House members who left their seat, from MemberData.xml
    bioguide_id TEXT PRIMARY KEY,                -- predecessor-info/pred-memindex
    vacate_date TEXT NOT NULL,                   -- ISO yyyy-mm-dd, from pred-vacate-date/@date (yyyymmdd)
    cause       TEXT,                            -- predecessor-info/@cause as given (e.g. 'D'), else NULL
    successor   TEXT                             -- bioguideID of the member whose record names them, else NULL
);
CREATE TABLE IF NOT EXISTS clerk_committees (   -- House committee and subcommittee assignments
    bioguide_id  TEXT NOT NULL,
    committee_id TEXT NOT NULL,                  -- congress-legislators form: comcode 'BA00' -> 'HSBA', subcomcode 'BA01' -> 'HSBA01'
    parent_id    TEXT,                           -- 'HSBA' for a subcommittee, else NULL
    name         TEXT,                           -- committee-fullname / subcommittee-fullname from the file's <committees> list
    rank         INTEGER,
    title        TEXT,                           -- @leadership (e.g. 'Chairman', 'Ranking Member'), else NULL
    PRIMARY KEY (bioguide_id, committee_id)
);
CREATE TABLE IF NOT EXISTS sync_log (       -- when each source was last checked / last changed
    source     TEXT PRIMARY KEY,
    checked_at TEXT,                         -- the last check that reached the source
    changed_at TEXT,                         -- when its content last changed (not --force or a parser change)
    detail     TEXT                          -- JSON: {"parser": 3, "processed_at": ...} (config.PARSER_VERSION)
);
"""


# Columns added after the first release: table -> {column: type}. Only ever add columns here; new
# tables go in SCHEMA above (CREATE TABLE IF NOT EXISTS). INSERTs name their columns, so an added
# column never shifts the values of an existing statement.
MIGRATIONS = {
    "bills": {"stages_json": "TEXT"},
    "terms": {"parties_json": "TEXT"},
    "photo_checks": {"unsure": "INTEGER"},
}


def ensure_schema(conn: sqlite3.Connection) -> None:
    """Create any missing table or column. connect() does this; steps that need a newer table also
    call it, so they work on a connection opened some other way (e.g. a test's copy)."""
    conn.executescript(SCHEMA)
    for table, columns in MIGRATIONS.items():
        have = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}  # r[1]: the column name
        for column, ctype in columns.items():
            if column not in have:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ctype}")
    conn.commit()


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    ensure_schema(conn)
    return conn
