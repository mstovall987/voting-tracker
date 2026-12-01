# Voting Tracker

A website that tracks what members of Congress propose and how they vote, rebuilt from free
official data. **It covers the U.S. Senate and the U.S. House of Representatives (119th Congress,
2025–2027).** The President and state legislatures are planned next (see the roadmap below).

- **Overview**: a seat chart of the chamber ordered by voting record, a quick search (press `/`)
  for any member, state, topic or bill, and a map of every state's members. Light and dark themes
  follow your system setting; the button in the header switches them. The header switches between
  the Senate and the House.
- **Member profiles**: how they voted on the key votes, a plain-English summary and a topic-by-topic
  table of where they stand, party unity month by month, missed votes, an ideology score compared with
  every other member, who they vote with across the aisle, committee seats, what they sponsor and
  cosponsor, and their full voting record (filterable by topic, key votes, or "votes against their party").
- **Key votes**: about 100 of the 900+ Senate roll calls and about 125 of the 670+ House roll calls are
  flagged as key (laws, budget and spending fights, close votes, war powers, veto overrides; in the
  Senate also cabinet-level confirmations; in the House also failed rules, discharge petitions,
  impeachment, censure and disapproval votes, and the Speaker election) and lead each member's record.
- **Plain English**: every vote says what kind of vote it was (cloture, motion to proceed, a Congressional
  Review Act resolution, a House rule or "suspension of the rules"...) and what Yea and Nay actually
  meant, e.g. "voted to overturn the rule".
- **Compare**: pick any two members of a chamber to see how often they agree (overall and by topic),
  their key votes side by side, every vote where they split, and the bills they worked on together.
- **Topics**: every bill and roll-call vote is tagged with one of about 20 topics (health care,
  immigration, taxes and so on). Each topic page shows its latest votes, newest bills, what became law,
  the most active members and who crosses party lines on it. Votes and bill search filter by topic too.
- **Legislation**: newly introduced bills, bills with recent action, everything that became law this
  Congress, and a search over every bill and resolution of the chamber. Each bill has a progress
  tracker, its CRS summary, cosponsors, every action, both chambers' roll-call votes, and links to the
  full text.
- **Floor votes**: every roll-call vote, how each party split, and how every member voted.

## Quick start

Requires Python 3.10+ (no extra packages) and an internet connection.

**On Windows, just double-click `Start Voting Tracker.bat`.** It starts the local web server and opens
the site in your browser; keep its window open while you browse. Double-click `Update data.bat` to
download the newest votes and bills. (Opening `web/index.html` directly shows only the header: browsers
block pages opened from a file from loading their data.)

From a terminal instead:

```bash
python -m pipeline update
```

The first run takes about 3–4 minutes (it downloads roughly 80 MB, mostly the House's bill records).
Then start the site:

```bash
python serve.py --open
```

That opens http://localhost:8000. To keep the data current while you work:

```bash
python -m pipeline watch
```

`watch` checks every source every 30 minutes (`--every 10` for every 10 minutes). Each check only
downloads what changed, so a run with no news takes well under a minute.

**Options** (for `update`, `watch` and `export`):

| Option | What it does |
|---|---|
| `--chamber senate`, `--chamber house` | Update or rebuild one chamber only (default `--chamber all`). Bill details are always rebuilt from both chambers' votes. |
| `--force` | Re-process everything from the downloaded files (`update`, `watch`). House photos that were already checked are not checked again, and the footer's "last changed" times stay as they are (nothing changed at the source). |
| `--skip-bills` | Only members and votes (`update`, `watch`). |
| `--every N` | Minutes between checks (`watch`). |
| `--congress N` | Another Congress, e.g. `--congress 120` (or set `TRACKER_CONGRESS`; see [The Congress rollover](#the-congress-rollover)). |

`python -m pipeline export` rebuilds the website data from the local database without downloading.

If one source or one chamber fails, the rest still updates and the error is printed. `update` then
tells the two kinds of failure apart by its exit status:

| Exit status | What happened | Is web/data safe to publish? |
|---|---|---|
| 0 | Everything worked. A source that could not be reached (no answer, or an HTTP error) is only a warning: its data from the last good run is kept. | Yes |
| 2 | A source step failed (for example a file that could not be read). The website data was still rebuilt, from the last good database. | Yes |
| 1 | Building the website data failed for a chamber or for the bill details. | No: keep what was published before |

If GovInfo does not answer at all (rather than answering with an error), the run skips the rest of its
bill downloads instead of waiting out a timeout for every bill type; the next run picks them up. If that
happens while the bills are being re-processed after a `PARSER_VERSION` change, the next run re-processes
them again in full.

`export` exits with status 1 when building the website data failed, and 0 otherwise.

## Where the data comes from, and how fresh it is

| What | Source | How fresh |
|---|---|---|
| Senate and House roll-call votes, each member's position, the majority each vote needed, ideology scores | [Voteview](https://voteview.com/data) (UCLA) | Usually by the morning after a vote |
| Bills, sponsors, cosponsors, actions, CRS summaries, subjects, and the descriptions of House amendment votes | [GovInfo BILLSTATUS](https://www.govinfo.gov/bulkdata/BILLSTATUS) (the records behind Congress.gov) | Several times a day |
| Senators and representatives (including the five delegates and Puerto Rico's Resident Commissioner), terms, districts, contact info, committees, social accounts | [@unitedstates/congress-legislators](https://github.com/unitedstates/congress-legislators) | Within a day or two of a change |
| The day each representative who left during the Congress gave up their seat, and the committee seats of representatives congress-legislators has not listed yet | The [Clerk of the House](https://clerk.house.gov)'s [member list](https://clerk.house.gov/xml/lists/MemberData.xml) | Updated by the Clerk as members come and go |
| Photos | [Biographical Directory of Congress](https://bioguide.congress.gov); smaller House photos from the [Clerk of the House](https://clerk.house.gov) | Updated by Congress; brand-new members may lag |
| House seats per state | 2020 census apportionment (in `pipeline/config.py`) | Fixed until the 2030 census |
| Map shapes | [us-atlas](https://github.com/topojson/us-atlas) (Census boundaries), loaded from a CDN | Static |

None of these need an API key. The Senate's own roll-call XML on senate.gov is the fastest source
(minutes after a vote), but its firewall blocks automated downloads, which is why votes come from
Voteview. Nothing here is "live during the vote", but it is close: votes arrive by the next morning and
bills within hours.

Each page's footer lists its sources with two times: when the source was last checked, and when its
content last changed. For a source the pipeline downloads as whole files (Voteview, congress-legislators,
the Clerk's member list) that is the newest Last-Modified date the server gave for the changed files;
otherwise it is the time of the check that first saw the change. Re-processing (`--force`, or a new
`PARSER_VERSION`) does not count as a change.

## How the numbers are defined

- **Missed votes**: roll calls held while the member was in office that they did not vote on. When the
  Speaker of the House does not vote, the vote records list no position at all, so those roll calls
  are not counted as missed.
- **Party-line vote**: a roll call where most voting Democrats and most voting Republicans took opposite
  sides. Independents count with the party they caucus with (in the House, Kevin Kiley with the
  Republicans).
- **Party unity**: on party-line votes, how often the member sided with their own party.
- **Broke with party**: any vote where the member voted against most of their own party.
- **Agreement**: share of votes, where both members voted Yea or Nay, on which they voted the same way
  (at least 25 shared votes).
- **Non-voting House members**: the delegates for D.C., Guam, the Virgin Islands, American Samoa and the
  Northern Mariana Islands and Puerto Rico's Resident Commissioner can vote only on amendments in the
  Committee of the Whole. Their own numbers cover the votes they could cast, and they are left out of
  the party majorities, rankings, medians and other members' agreement lists.
- **Bipartisan bills**: sponsored measures with at least one cosponsor from the other party.
- **Ideology score**: Voteview's DW-NOMINATE first dimension, from -1 (most liberal) to +1 (most
  conservative), estimated from every roll-call vote. For a member who switched parties, the score
  covering more votes is used.
- **Bill status**: the furthest milestone reached (introduced, out of committee, passed a chamber, sent
  to the President, became law), read from the official action history. A law number in the record is
  trusted only when the actions say the measure became law.
- **Key vote (Senate)**: a final vote on a measure that became law; final passage of any bill; a final
  vote on a budget, reconciliation or spending bill; a veto override; confirmation of a cabinet-level
  official, Supreme Court justice or Fed chair; any final passage or confirmation decided by 2 votes or
  fewer; or a war powers vote. The rules live in `key_reasons()` in `pipeline/export.py`.
- **Key vote (House)**: a final vote on a measure that became law or on a budget measure; a veto
  override; a final vote that 2 or fewer members switching sides would have reversed; a war powers
  vote; a rule the House rejected; an adopted discharge motion; impeachment; the Speaker election; the
  vote that decided a resolution to censure, reprimand, expel or disapprove of a member (the site's
  "Censure, reprimand or disapproval"); a proposed constitutional amendment; a bill that failed; and
  the rules package. The rules live in `house_key_reasons()` in `pipeline/export.py`.

## Topics, and "where they stand"

- **Bills** get their topic from the policy area the Congressional Research Service assigns every bill
  (only a handful lack one). `pipeline/topics.py` groups the ~33 official policy areas into about 20
  plain-language topics.
- **Votes** take the topic of the bill they are about. Nomination votes are "Nominations". House votes on
  a rule (which sets the terms of debate) take the topic of the bill the rule brings up. A House vote
  taken before the Senate passed the bill with an amendment that gave it a new title takes the topic of
  what the House voted on (`house_stage()` in `pipeline/export.py`): the House passed H.R. 6500 as the
  AGOA Extension Act on Jan 12, 2026, and the Senate made it a stopgap spending law, so that vote is
  under business, finance & trade while the bill is under budget & spending. Amendments to budget and
  spending bills (budget resolutions, reconciliation, appropriations) cover every subject, so their
  topic is read from the amendment's own text with keyword rules (e.g. "Medicaid" → health care,
  "tariffs" → business, finance & trade). The shared rules are in `topics.py`. House texts first pass a
  few House-only rules (`house_text_topic()` in `pipeline/export.py`): the names of other laws ("the
  ... Act") and of regional commissions are ignored, foreign-aid phrases (foreign military financing,
  "foreign countries", aid or funding for a named country) mean foreign policy, and "duty-free" or
  "trade preferences" mean business, finance & trade.
- **Where they stand**: a Yea vote is not support for a topic, because bills on the same topic pull in
  opposite directions. So each topic shows which side the member took when the parties split (party-line
  votes), plus how many bills they sponsored and cosponsored on it.
- **The summary** on each profile is written by fixed rules from those same numbers (party-unity rank,
  the topics where they cross party lines most, what they introduce, bipartisan cosponsors, confirmation
  votes, attendance). No AI writes it, so every claim can be traced to a number on the page. A House
  profile is summarized only once the member has cast 40 Yea or Nay votes, and its party-unity
  sentences need at least 20 party-line votes.

## Project layout

```
pipeline/            Python data pipeline (standard library only)
  members.py         members, terms, committees      <- congress-legislators
  clerk.py           House departure dates, committee seats congress-legislators lacks  <- Clerk of the House
  votes.py           roll calls + positions, vote kinds (both chambers)   <- Voteview
  bills.py           bills, cosponsors, actions, amendment votes          <- GovInfo BILLSTATUS
  photos.py          checks the small House photos (once per member, one at a time, at most
                     3 minutes per run)  <- Clerk of the House
  topics.py          topic groups + shared amendment keyword rules (House-only rules in export.py)
  export.py          computes the statistics and summaries, writes web/data/*.json
  state.py           which downloaded files the stored data was built from
  config.py          sources, chambers, House apportionment, PARSER_VERSION
  db.py              SQLite schema (data/tracker.db is the source of truth)
web/                 static website (plain HTML/CSS/JavaScript, no build step)
  js/views/          one file per page
  js/voteguide.js    plain-English explanations of each kind of vote
  data/              generated JSON (rebuilt by the pipeline):
    senate/, house/    each chamber's members, votes, bill index, topics and recent activity
    bills/detail/      bill details shared by both chambers
data/                raw downloads + SQLite database (generated, safe to delete)
serve.py             local web server (Start Voting Tracker.bat runs it)
.github/workflows/   the scheduled job that updates and publishes the site on GitHub
```

When you change how members, votes or bills are parsed (`members.py`, `clerk.py`, `votes.py`,
`bills.py`), raise `PARSER_VERSION` in `pipeline/config.py`: the next update then re-processes the
stored data once, locally and on GitHub. A downloaded file that has not been loaded yet is loaded on
the next run even if the run that downloaded it failed halfway: each step remembers which version of
every file its data was built from.

## Put it online (free, updates itself)

The included GitHub workflow (`.github/workflows/update-and-publish.yml`) downloads new data on a
schedule and republishes the site to GitHub Pages, so the public site stays current without your
computer. The schedule asks for two runs an hour, but GitHub starts scheduled runs late and skips some,
so in practice the site refreshes about once an hour. Pushing a change to `master` also republishes it.

1. Create a free account at [github.com](https://github.com) if you don't have one.
2. Put this folder on GitHub as a **public** repository. Free Pages hosting and unlimited workflow
   minutes need a public repo; the code becomes visible, and the data is public anyway. The easiest way
   is [GitHub Desktop](https://desktop.github.com): sign in, then *File → Add local repository* → choose
   this folder → *create a repository* → *Publish repository*, unticking "Keep this code private".
   `.gitignore` keeps the downloaded data out. With the GitHub CLI instead: `gh auth login`, then
   `gh repo create voting-tracker --public --source . --push`.
3. On the repository page: *Settings → Pages → Build and deployment → Source: GitHub Actions*.
4. *Actions* tab → *Update data and publish site* → *Run workflow*. A few minutes later the site is
   live at `https://YOUR-USERNAME.github.io/voting-tracker/`. Later runs take about a minute or two.

When a source fails, the run still publishes the rebuilt site (exit status 2) and shows the error on
the run's page in the Actions tab. When building the site data fails (exit status 1), the run stops
before publishing, so the last good version stays online, and GitHub reports the failed run.

GitHub pauses scheduled workflows in a repository that has had no commits for 60 days; if the site stops
updating, open the Actions tab and re-enable the workflow (or push any small change).

## The Congress rollover

The 119th Congress ends on Jan 3, 2027, when the 120th begins. The pipeline follows one Congress at a
time, set by `TRACKER_CONGRESS`: the GitHub workflow pins it to `"119"`, and locally the default in
`pipeline/config.py` is 119.

**Until you switch**, the site keeps showing the 119th Congress: after Jan 3, its final roster and its
whole record, even once congress-legislators lists the new terms. Each run still checks the sources.
The Clerk's member list then describes the 120th, so the pipeline keeps the 119th's departure dates and
committee seats, and says so in its log.

**To move to the 120th**, wait until both sources have it:

- congress-legislators lists the new terms (`legislators-current.json` has terms starting 2027-01-03;
  usually on or soon after Jan 3);
- Voteview has published both chambers' 120th files: `https://voteview.com/static/data/out/votes/H120_votes.csv`
  and `.../S120_votes.csv` download instead of answering "not found" (usually the morning after each
  chamber's first roll call).

Then change `TRACKER_CONGRESS: "119"` to `"120"` in `.github/workflows/update-and-publish.yml` and push.
For local runs, set `TRACKER_CONGRESS=120`, pass `--congress 120`, or change the default in
`pipeline/config.py`.

What switching changes:

- **Downloads**: Voteview's `S120_*.csv` and `H120_*.csv` (new files beside the 119th's), and the 120th's
  bill records from GovInfo: one file at a time, or one bulk zip per bill type when more than 300 of that
  type are new. congress-legislators and the Clerk's list are the same files as before. If a 120th file
  is not published yet (HTTP 404), that step only warns, and the site shows the 120th without that
  data, which is why you wait.
- **The database** (`data/tracker.db`): members, terms and committees are rebuilt for the 120th. The
  Congress is part of what the member data is built from, so this happens on the first run even when
  the files did not change. The Clerk tables are refilled from the 120th's list. The 119th's roll calls,
  bills and ideology scores stay in the database but are no longer exported.
- **Bill caches**: bill files are tracked by name, and the names carry the Congress
  (`BILLSTATUS-120hr1.xml`), so every 120th bill is new to the pipeline. The 119th's bulk zips
  (`data/raw/govinfo/BILLSTATUS-119-*.zip`, about 50 MB) and vote files (`data/raw/voteview/*119_*.csv`)
  are no longer used; you can delete them.
- **Photo checks**: kept, since they belong to members, not to a Congress. Only new members are
  checked, at most 3 minutes per run. Until 98% of current representatives have a small photo, House
  pages use the Biographical Directory photos.
- **The website**: `web/data` is rebuilt for the 120th. The 119th's member pages, roll calls and bill
  pages are replaced; the site shows one Congress at a time.
- **The CI cache** (`tracker-data-v2-<date>`): no change is needed. The cached `data/` folder carries
  over, with the 119th's downloads still in it.

**The first run after the switch** takes longer than usual: it reloads the members, downloads the 120th's
votes and bill records, checks the new members' photos (any it does not reach are checked on the next
run) and rebuilds the site. Expect a few minutes.

## Roadmap

1. **Senate** (done).
2. **House** (done): all 435 seats plus the six non-voting members, with House vote kinds, district
   seats and vacancies. Next: congressional-district maps and the Clerk of the House's roll-call XML,
   which is posted within minutes of a vote (Voteview usually has it by the next morning).
3. **President**: executive orders and proclamations (Federal Register API, no key), bills signed or
   vetoed, and nominations tied to the Senate confirmation votes already tracked.
4. **States**: Open States or LegiScan (both have free API keys). Coverage and speed vary by state.

## Notes

- To track another Congress, set `TRACKER_CONGRESS` (see [The Congress rollover](#the-congress-rollover)).
- `TRACKER_DATA_DIR` and `TRACKER_WEB_DATA_DIR` point the pipeline at other folders than `data/` and
  `web/data/`, for example to try something on a copy.
- `data/` and `web/data/` are rebuilt on every run. Delete them to start fresh.
- Sizes with both chambers: `data/` is about 170 MB (76 MB of downloads plus a 96 MB database) and
  `web/data/` about 165 MB in roughly 970 files (about 28 MB once compressed, which is how GitHub Pages
  serves it). Most of `web/data/` is the member pages (House about 72 MB, Senate 20 MB) and the shared
  bill details (60 MB).
- This folder lives in OneDrive, so OneDrive syncs the generated files too. If that gets in the way,
  move the project outside OneDrive.
