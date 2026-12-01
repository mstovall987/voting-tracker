// House home: a dark "stage" (headline, search, the 435-seat chart, headline numbers, live ticker),
// then the state explorer (a dot map beside the chosen delegation), the votes that mattered and
// what's moving. home.js loads this module the first time a House overview opens; it reuses the
// shared parts exported by home.js (ticker, section titles, the laws card, card figures).

import { house, membersById } from '../data.js';
import {
  h, avatar, partyTag, seatTag, PARTY_NAME, PARTY_PLURAL, STATE_NAMES, PLACE_NAMES, fmtDate, num, pctText, year,
  statTile, billRow, voteRow, memberHref, timeAgo, topicTag, topicList, animateCounts, foldText, commitOnPick, setStatus,
} from '../ui.js';
import { CHAMBERS, TERRITORY_NAMES, seatName } from '../chambers.js';
import { KEY_REASON } from '../voteguide.js';
import { drawHouseMap } from '../map.js';
import { legend, hemicycle, sparkline, tableView } from '../charts.js';
import { searchBox } from '../search.js';
import {
  ticker, sectionHead, lawsCard, mini, termText, syncPick, scrollToCard, pickFollow, focusPanelHeading,
} from './home.js';

const HOUSE = CHAMBERS.house;
let mounted = null; // { root, select(code, opts) }

export function isMounted() {
  return Boolean(mounted && mounted.root.isConnected);
}

export function selectState(code) {
  mounted?.select(code, { scroll: true });
}

const IDEO_FALLBACK = { D: -0.35, R: 0.5 }; // by caucus, only for a member with no score yet
const CARD_MAX = 4; // delegations this small get full cards; larger ones get compact rows
const FILTER_MIN = 9; // a filter box above delegations of more than 8
const FIRST_ROWS = 12; // rows shown before "Show all"
// The non-voting places, in the order the House lists them.
const NONVOTING = ['DC', 'PR', 'GU', 'VI', 'AS', 'MP'].filter((code) => TERRITORY_NAMES[code]);
// Key-vote reasons as a phrase (plural nouns), for the key-vote copy.
const REASON_WORDS = {
  law: 'laws', budget: 'budget fights', close: 'close calls', war: 'war powers', discipline: 'censure and disapproval votes',
  ruleFailed: 'failed rules', discharge: 'discharge petitions', failedPassage: 'failed bills', impeachment: 'impeachment',
  veto: 'veto overrides', constitution: 'constitutional amendments', speaker: 'the Speaker election', houseRules: 'the rules package',
};
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** "Laws, budget fights, close calls, war powers": the commonest key-vote reasons, most common first. */
function reasonPhrase(keyVotes, count) {
  const tally = new Map();
  for (const v of keyVotes) for (const r of v.key) tally.set(r, (tally.get(r) || 0) + 1);
  const words = [...tally].sort((a, b) => b[1] - a[1]).slice(0, count)
    .map(([r]) => REASON_WORDS[r] || (KEY_REASON[r] || r).toLowerCase());
  const text = words.join(', ');
  return text ? text[0].toUpperCase() + text.slice(1) : 'No key votes yet';
}

const caucusOf = (m) => m.caucus || m.party;

/** "Republican", or "Independent (caucuses with Republicans)". */
function partyLabel(m) {
  const caucus = caucusOf(m);
  if (m.party === 'I' && caucus !== 'I' && PARTY_PLURAL[caucus]) return `Independent (caucuses with ${PARTY_PLURAL[caucus]})`;
  return PARTY_NAME[m.party] || m.party;
}

/**
 * A vacancy in two lines: "Vacant since Apr 21, 2026", then "Previously <a>Sheila Cherfilus-McCormick</a>"
 * (null without a previous member). Two lines, because together they never fit a row or card.
 */
function vacancyLines(v) {
  return [
    v.since ? `Vacant since ${keepDate(v.since)}` : 'Vacant',
    v.previous ? ['Previously ', v.previousId ? h('a', { href: memberHref(v.previousId, 'house') }, v.previous) : v.previous] : null,
  ];
}

/** The floating card over a hovered (or focused) seat in the chart. */
function seatCard(x) {
  if (x.vacant) {
    return h('div', { class: 'seat-card' },
      h('span', { class: 'avatar avatar-sm ring-V', 'aria-hidden': 'true' }),
      h('div', null,
        h('div', { class: 'seat-name' }, `Vacant seat · ${x.seat}`),
        h('div', { class: 'seat-meta' }, seatName(x)),
        h('div', { class: 'seat-stats' }, x.since ? `Vacant since ${fmtDate(x.since)}` : 'Vacant'),
        x.previous ? h('div', { class: 'seat-meta' }, `Previously ${x.previous}`) : null));
  }
  return h('div', { class: 'seat-card' },
    avatar(x, 'sm'),
    h('div', null,
      h('div', { class: 'seat-name' }, x.name),
      h('div', { class: 'seat-meta' }, `${PARTY_NAME[x.party]} · ${x.seat}`),
      h('div', { class: 'seat-stats' }, // one decimal, so 99.6% never reads as a perfect 100%
        h('span', null, h('b', null, pctText(x.stats.unity, 1)), ' party unity'),
        h('span', null, h('b', null, pctText(x.stats.missedPct, 1)), ' missed'))));
}

/** "Jan 3, 2027" with no-break spaces. */
const keepDate = (iso) => fmtDate(iso).replace(/ /g, '\u00a0');

/** A member card like the Senate's (for delegations of four or fewer, and the non-voting members). */
function repCard(m) {
  const nonVoting = m.voting === false;
  return h('a', { class: 'senator-card rep-card', href: memberHref(m.id, 'house') },
    avatar(m, 'md'),
    h('div', null,
      h('div', { class: 'name' }, m.name, ' ', partyTag(m.party, m.seat)),
      h('div', { class: 'meta' }, `${partyLabel(m)} · ${seatName(m)}`),
      // Two facts (chambers.css .rep-facts), so a narrow card breaks the line only between them.
      // The pipeline gives the Resident Commissioner his four-year term's real end. Worded as on the
      // profile and the Senate's cards (termText): "term ended …" once a Congress is over.
      h('div', { class: 'meta rep-facts' },
        h('span', null, `Serving since ${fmtDate(m.since)}`),
        m.termEnd ? h('span', null, termText(m)) : null),
      nonVoting ? h('span', { class: 'nonvoting' }, 'Non-voting member') : null,
      // The sponsored and cosponsored counts take in resolutions too, as on the profile's tiles.
      h('div', { class: 'mini-stats' }, nonVoting
        ? [ // they vote only on some amendments, so a missed-votes share would mislead
          mini('Bills & resolutions', num(m.stats.sponsored)),
          mini('Cosponsored', num(m.stats.cosponsored)),
          mini('Passed the House', num(m.stats.passedHouse)),
          mini('Became law', num(m.stats.enacted))]
        : [
          mini('Missed votes', pctText(m.stats.missedPct)),
          mini('Party unity', pctText(m.stats.unity)),
          mini('Bills & resolutions', num(m.stats.sponsored)),
          mini('Became law', num(m.stats.enacted))])));
}

function vacantCard(v) {
  return h('div', { class: 'senator-card rep-card vacant-card' },
    h('span', { class: 'avatar avatar-md ring-V', 'aria-hidden': 'true' }),
    h('div', null,
      h('div', { class: 'name' }, 'Vacant seat ', seatTag(v, { vacant: true })),
      h('div', { class: 'meta' }, seatName(v)),
      vacancyLines(v).map((line) => (line ? h('div', { class: 'meta' }, line) : null))));
}

/** A whole percent for the compact rows that never shows 0% or 100% unless it is exactly that. */
function wholePct(v) {
  if (v === null || v === undefined) return '—';
  if (v > 0 && v < 1) return '<1%';
  if (v > 99 && v < 100) return '99%';
  return `${Math.round(v)}%`;
}

/**
 * One compact row: district badge, photo, name and party, then "since 2013 · 98% unity · 1% missed".
 * Each fact is its own span, so a narrow panel breaks the line only between facts (chambers.css
 * draws the dots between them and hides the one that would start a line).
 */
function repRow(m) {
  return h('a', { class: 'rep-row', href: memberHref(m.id, 'house') },
    seatTag(m),
    avatar(m, 'sm'),
    h('span', { class: 'rep-text' },
      h('span', { class: 'rep-name' }, m.name, ' ', partyTag(m.party)),
      h('span', { class: 'rep-meta rep-facts', title: `Party unity ${pctText(m.stats.unity)} · missed ${pctText(m.stats.missedPct)} of roll calls` },
        h('span', null, `since ${year(m.since)}`),
        h('span', null, `${wholePct(m.stats.unity)} unity`),
        h('span', null, `${wholePct(m.stats.missedPct)} missed`))));
}

function vacantRow(v) {
  return h('div', { class: 'rep-row vacant' },
    seatTag(v, { vacant: true }),
    h('span', { class: 'avatar avatar-sm ring-V', 'aria-hidden': 'true' }),
    h('span', { class: 'rep-text' },
      h('span', { class: 'rep-name' }, 'Vacant seat'),
      vacancyLines(v).map((line) => (line ? h('span', { class: 'rep-meta' }, line) : null))));
}

/**
 * What a seat row is found by, folded like the filter's text (no accents, lower case): the name, the
 * seat as "ca-12", "ca12" and "ca 12", the party (or "vacant") and, for an open seat, who held it.
 */
function seatText(x) {
  const seat = foldText(x.seat);
  return foldText([x.name, seat, seat.replace('-', ''), seat.replace('-', ' '),
    x.vacant ? 'vacant' : PARTY_NAME[x.party], x.vacant ? x.previous : null].filter(Boolean).join(' '));
}

/**
 * Compact rows for a large delegation: a filter box above 8 seats, then the first 12 rows (and any
 * vacant seat further down, which is where a vacancy's links lead) and "Show all". The filter's
 * result is announced ("12 of 52 seats") in a status line under the box.
 */
function seatRows(seats, placeName) {
  const list = h('div', { class: 'rep-rows', tabindex: '-1' });
  const more = seats.length > FIRST_ROWS ? h('button', { class: 'btn more', type: 'button' }, `Show all ${seats.length}`) : null;
  const filter = seats.length >= FILTER_MIN ? h('input', {
    class: 'input rep-filter', type: 'search', placeholder: 'Filter by name or district', autocomplete: 'off',
    'aria-label': `Filter ${placeName}’s representatives by name or district`,
  }) : null;
  const status = filter ? h('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' }) : null;
  const texts = seats.map(seatText);
  let expanded = !more;
  let sayLater = 0;
  const say = (text) => { // once typing pauses, so a screen reader is not handed every keystroke's count
    clearTimeout(sayLater);
    sayLater = setTimeout(() => setStatus(status, text), 400); // an unchanged count is not announced again
  };
  const draw = () => {
    const typed = filter?.value.trim() || '';
    const q = foldText(typed).replace(/\s+/g, ' ');
    const hits = q ? seats.filter((x, i) => texts[i].includes(q)) : seats;
    const shown = q || expanded ? hits : seats.filter((x, i) => i < FIRST_ROWS || x.vacant);
    const none = `No seat matches “${typed}”.`;
    list.replaceChildren(...(shown.length
      ? shown.map((x) => (x.vacant ? vacantRow(x) : repRow(x)))
      : [h('p', { class: 'empty' }, none)]));
    if (more) more.hidden = Boolean(q) || expanded;
    if (status) say(!q ? '' : hits.length ? `${num(hits.length)} of ${num(seats.length)} seats` : none);
  };
  filter?.addEventListener('input', draw);
  more?.addEventListener('click', () => {
    expanded = true;
    draw();
    const next = list.children[FIRST_ROWS]; // keep keyboard users where the new rows start
    (next?.matches('a') ? next : list).focus();
  });
  draw();
  return h('div', { class: 'rep-list' }, filter, status, list, more);
}

/** "52 seats" with the party split in words and a bar (the words carry the numbers). */
function splitLine(seats) {
  const held = seats.filter((x) => !x.vacant);
  const parts = ['D', 'I', 'R'].map((p) => [p, held.filter((x) => x.party === p).length]).filter(([, c]) => c);
  const vacant = seats.length - held.length;
  const item = (cls, n, text) => h('span', { class: 'split-item' }, h('span', { class: `dot ${cls}`, 'aria-hidden': 'true' }), h('b', null, num(n)), ` ${text}`);
  return h('div', { class: 'house-split' },
    h('div', { class: 'split-text' },
      h('span', { class: 'split-total' }, seats.length === 1 ? '1 seat, elected at large' : `${num(seats.length)} seats`),
      seats.length > 1 ? [
        parts.map(([p, c]) => item(`party-${p}`, c, c === 1 ? PARTY_NAME[p] : PARTY_PLURAL[p])),
        vacant ? item('party-V', vacant, 'vacant') : null,
      ] : null),
    seats.length > 1 ? h('div', { class: 'seg-bar', 'aria-hidden': 'true' },
      [...parts, ['V', vacant]].filter(([, c]) => c).map(([p, c]) => h('span', { class: `bg-${p}`, style: { flexGrow: String(c) } }))) : null);
}

/** The map as a table (seats and party split for each state, then the total), linking to each state. */
function stateTable(seatsByState) {
  const tally = (seats, p) => seats.filter((x) => (p === 'V' ? x.vacant : !x.vacant && x.party === p)).length;
  const states = Object.keys(STATE_NAMES).sort((a, b) => STATE_NAMES[a].localeCompare(STATE_NAMES[b]));
  const rows = states.map((abbr) => {
    const seats = seatsByState.get(abbr) || [];
    return [h('a', { href: `${HOUSE.base}/state/${abbr}` }, STATE_NAMES[abbr]), num(seats.length),
      ...['D', 'R', 'I', 'V'].map((p) => num(tally(seats, p)))];
  });
  const all = states.flatMap((abbr) => seatsByState.get(abbr) || []);
  rows.push([h('b', null, 'All states'), h('b', null, num(all.length)), ...['D', 'R', 'I', 'V'].map((p) => h('b', null, num(tally(all, p))))]);
  return tableView(['State', 'Seats', 'D', 'R', 'I', 'Vacant'], rows);
}

function heroStage(meta, reps, kpis, votesData) {
  const voting = reps.filter((x) => x.current && x.voting !== false);
  const nonVoting = reps.filter((x) => x.current && x.voting === false);
  const vacant = (meta.vacancies || []).map((v) => ({ ...v, vacant: true }));
  const count = (p) => voting.filter((x) => x.party === p).length;
  const [d, r, i] = [count('D'), count('R'), count('I')];
  const side = (c) => voting.filter((x) => caucusOf(x) === c).length; // the majority counts by caucus
  const [dSide, rSide] = [side('D'), side('R')];
  const majority = rSide > dSide ? 'Republican majority' : dSide > rSide ? 'Democratic majority' : 'Evenly split';
  const ideo = (x) => x.ideo ?? IDEO_FALLBACK[caucusOf(x)] ?? 0;
  const seats = [...voting].sort((a, b) => ideo(a) - ideo(b));
  const aisle = seats.filter((x) => caucusOf(x) === 'D').length; // vacancies sit between the two caucuses
  const sub = [ // five delegates and the Resident Commissioner, so "members"
    vacant.length ? `${vacant.length} vacant` : null,
    nonVoting.length ? `${nonVoting.length} non-voting ${nonVoting.length === 1 ? 'member' : 'members'}` : null,
  ].filter(Boolean).join(' · ');
  const legendItem = (cls, n, label) => h('span', null, h('span', { class: `dot ${cls}`, 'aria-hidden': 'true' }), h('b', null, num(n)), label);
  // The dot only glows green when the data was rebuilt in the last two days.
  const fresh = Date.now() - Date.parse(meta.generatedAt) < 2 * 86400000;
  return h('section', { class: 'stage hero-stage' },
    h('div', { class: 'hero-copy-c' },
      h('div', { class: `live-pill${fresh ? ' fresh' : ''}`, title: fresh ? 'Data rebuilt in the last two days' : 'Data not rebuilt in the last two days' },
        h('span', { class: 'live-dot', 'aria-hidden': 'true' }), `U.S. House · ${meta.congressLabel}`),
      h('h1', { class: 'hero-title' },
        h('span', { class: 'line' }, h('span', null, 'The House,')),
        h('span', { class: 'line' }, h('span', null, h('em', null, 'vote by vote.')))),
      h('p', { class: 'hero-lede' }, 'What every representative writes, signs on to and votes for, rebuilt from official congressional records and refreshed as the House acts.'),
      searchBox(reps, meta.congress, 'house'), // its placeholder shortens where the full one is cut off
      h('div', { class: 'hero-meta' }, `Latest roll call ${fmtDate(meta.latestVote)} · updated ${timeAgo(meta.generatedAt)}`)),
    h('div', { class: 'hero-chart' },
      hemicycle(seats, {
        center: { small: majority, big: `${Math.max(rSide, dSide)}–${Math.min(rSide, dSide)}`, sub },
        card: seatCard,
        onPick: (id, seat) => { location.hash = id ? memberHref(id, 'house') : `${HOUSE.base}/state/${seat.state}`; },
        rows: HOUSE.hemicycleRows,
        inner: 130,
        ringRadii: [314], // only the outer ring: inner ones would run through the three-line label
        vacancies: vacant,
        aisle,
        stagger: 1.6,
        className: 'hemi-house',
        keyboard: true,
        label: `House seats: one dot for each of the ${num(seats.length + vacant.length)} voting seats, colored by party and ordered from most liberal on the left to most conservative on the right, with vacant seats in the aisle`,
        seatLabel: (x) => (x.vacant ? `${seatName(x)}, vacant` : `${x.name}, ${PARTY_NAME[x.party]}, ${seatName(x)}`),
      }),
      // Phones show the chart's small centre lines here instead (chambers.css): inside the arc they would be
      // too small to read. Screen readers still read them in the chart, before the seats, so not this copy.
      h('p', { class: 'hemi-sub-note', 'aria-hidden': 'true' }, h('span', null, majority), sub ? [' ', h('span', null, sub)] : null),
      h('div', { class: 'hero-legend house-legend' },
        legendItem('party-D', d, d === 1 ? 'Democrat' : 'Democrats'),
        i ? legendItem('party-I', i, i === 1 ? 'Independent' : 'Independents') : null,
        legendItem('party-R', r, r === 1 ? 'Republican' : 'Republicans'),
        vacant.length ? legendItem('party-V', vacant.length, 'Vacant') : null),
      h('p', { class: 'hero-caption-note' },
        'Seats run from most liberal (left) to most conservative (right) by voting record; vacant seats sit in the aisle and non-voting members are not shown. ',
        h('span', { class: 'hint-hover' }, 'Hover a seat to meet its representative, or '),
        h('span', { class: 'hint-touch' }, 'Tap a seat to meet its representative; tap again to open their page. Or '),
        h('a', { href: `${HOUSE.base}/${HOUSE.listPath}` }, 'see them all as a list'), '.')),
    kpis,
    ticker(votesData));
}

export async function render(stateCode) {
  const [meta, reps, votesData, recent, byId] = await Promise.all([
    house.meta(), house.members(), house.votes(), house.recent(), membersById('house'),
  ]);
  document.title = 'U.S. House · Voting Tracker';
  const current = reps.filter((x) => x.current);

  // Every place's seats in district order: current members plus open seats (meta.vacancies).
  const seatsByState = new Map();
  const add = (code, x) => {
    if (!seatsByState.has(code)) seatsByState.set(code, []);
    seatsByState.get(code).push(x);
  };
  for (const x of current) add(x.state, x);
  for (const v of meta.vacancies || []) add(v.state, { ...v, vacant: true });
  for (const seats of seatsByState.values()) seats.sort((a, b) => (a.district || 0) - (b.district || 0));
  const formerByState = new Map();
  for (const x of reps.filter((y) => !y.current)) {
    if (!formerByState.has(x.state)) formerByState.set(x.state, []);
    formerByState.get(x.state).push(x);
  }

  // ---- headline numbers
  const sessions = votesData.votes.reduce((acc, v) => { acc[v.s] = (acc[v.s] || 0) + 1; return acc; }, {});
  const sessionYear = (sNum) => Number(meta.congressStart.slice(0, 4)) + Number(sNum) - 1;
  const houseLaws = recent.laws.filter((b) => /^h/.test(b.id)).length; // laws that started as House bills
  const keyVotesAll = votesData.votes.filter((v) => v.key);
  const perMonth = (list) => {
    const counts = {};
    for (const v of list) counts[v.d.slice(0, 7)] = (counts[v.d.slice(0, 7)] || 0) + 1;
    return meta.months.map((m) => counts[m] || 0);
  };
  const kpis = h('div', { class: 'kpis' },
    statTile('Roll-call votes', num(meta.counts.votes),
      Object.entries(sessions).map(([sNum, n]) => `${num(n)} in ${sessionYear(sNum)}`).join(' · '),
      { count: meta.counts.votes, spark: sparkline(perMonth(votesData.votes), meta.months) }),
    statTile('Key votes', num(keyVotesAll.length), reasonPhrase(keyVotesAll, 4),
      { count: keyVotesAll.length, spark: sparkline(perMonth(keyVotesAll), meta.months) }),
    statTile('Bills & resolutions', num(meta.counts.measures), 'Introduced in the House this Congress',
      { count: meta.counts.measures, spark: sparkline(meta.monthly?.introduced || [], meta.months) }),
    statTile('Signed into law', num(houseLaws), `House bills, of ${num(recent.laws.length)} laws this Congress`,
      { count: houseLaws, spark: sparkline(meta.monthly?.laws || [], meta.months) }));

  // ---- state explorer: the dot map beside the chosen state's delegation
  const mapBox = h('div', { class: 'map-wrap house-map-wrap' }, h('div', { class: 'loading' }, 'Loading map'));
  const byName = (a, b) => PLACE_NAMES[a].localeCompare(PLACE_NAMES[b]);
  const select = h('select', { class: 'select', 'aria-label': 'Choose a state' },
    h('option', { value: '' }, 'Choose a state…'),
    h('optgroup', { label: 'States' }, Object.keys(STATE_NAMES).sort(byName).map((abbr) => h('option', { value: abbr }, STATE_NAMES[abbr]))),
    h('optgroup', { label: 'Non-voting members' }, [...NONVOTING].sort(byName).map((abbr) => h('option', { value: abbr }, PLACE_NAMES[abbr]))));
  const go = (code) => { location.hash = code ? `${HOUSE.base}/state/${code}` : HOUSE.base; };
  let viaSelect = false; // how the next state shown was picked in the select (commitOnPick, below), or false
  // The chips show the code; their accessible name spells the place out and keeps the code in it
  // (the tooltip says the same, so screen readers do not read it twice).
  const placeChips = NONVOTING.filter((code) => seatsByState.has(code)).map((code) => {
    const label = `${PLACE_NAMES[code]} (${code})`;
    return h('a', { class: 'chip', href: `${HOUSE.base}/state/${code}`, 'data-place': code, title: label, 'aria-label': label }, code);
  });
  const panel = h('div', { class: 'state-panel house-panel' });
  const status = h('div', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });
  const totalSeats = Object.keys(STATE_NAMES).reduce((a, abbr) => a + (seatsByState.get(abbr)?.length || 0), 0);
  const mapCol = h('div', { class: 'map-col' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'The map'), h('p', null, 'One dot per seat, colored by the party of the member who holds it.')),
      select),
    mapBox,
    placeChips.length ? h('div', { class: 'nv-places' },
      h('span', { class: 'nv-label', id: 'nv-places-label' }, 'Non-voting members'),
      h('div', { class: 'chips', role: 'group', 'aria-labelledby': 'nv-places-label' }, placeChips)) : null,
    h('div', { class: 'map-foot' },
      legend([['bg-D', 'Democrat', 'dot'], ['bg-R', 'Republican', 'dot'], ['bg-I', 'Independent', 'dot'],
        ['bg-V', 'Vacant', 'dot'], ['nv-key', 'Non-voting (DC)', 'dot']]),
      h('a', { class: 'more-link', href: `${HOUSE.base}/${HOUSE.listPath}` }, `All ${num(current.length)} representatives →`)),
    stateTable(seatsByState),
    status);
  const mapCard = h('section', { class: 'card map-card house-map-card', id: 'states' }, mapCol, panel);

  function summaryPanel() {
    const codes = Object.keys(STATE_NAMES).filter((abbr) => seatsByState.has(abbr));
    const kind = (abbr) => {
      const parties = new Set(seatsByState.get(abbr).filter((x) => !x.vacant).map((x) => x.party));
      return parties.size > 1 ? 'both' : [...parties][0] || 'none';
    };
    const tally = (k) => codes.filter((abbr) => kind(abbr) === k).length;
    const [dd, both, rr] = [tally('D'), tally('both'), tally('R')];
    const sizes = codes.map((abbr) => [abbr, seatsByState.get(abbr).length])
      .sort((a, b) => b[1] - a[1] || STATE_NAMES[a[0]].localeCompare(STATE_NAMES[b[0]]));
    const ones = sizes.filter(([, n]) => n === 1).length;
    const vacancies = [...seatsByState.values()].flat().filter((x) => x.vacant);
    const stat = (n, label, cls) => h('div', { class: 'deleg-stat' },
      h('span', { class: `dot ${cls}`, 'aria-hidden': 'true' }), h('b', null, String(n)), h('span', null, label));
    const states = (n) => (n === 1 ? 'state' : 'states');
    return h('div', { class: 'state-empty' },
      h('div', { class: 'eyebrow' }, 'Pick a state'),
      h('p', { class: 'state-empty-title' },
        sizes.length ? `Seats follow population: ${STATE_NAMES[sizes[0][0]]} has ${sizes[0][1]}${ones ? `, and ${ones} ${states(ones)} ${ones === 1 ? 'has' : 'have'} one each` : ''}. Choose a state on the map to meet its representatives.`
          : 'Choose a state on the map to meet its representatives.'),
      h('div', { class: 'delegations' },
        h('div', { class: 'seg-bar', role: 'img', 'aria-label': `${dd} ${states(dd)} with only Democrats, ${both} with members from both parties, ${rr} with only Republicans` },
          h('span', { class: 'bg-D', style: { flexGrow: String(dd) } }),
          h('span', { class: 'bg-context', style: { flexGrow: String(both) } }),
          h('span', { class: 'bg-R', style: { flexGrow: String(rr) } })),
        h('div', { class: 'deleg-stats' },
          stat(dd, `${states(dd)} with only Democrats`, 'party-D'),
          stat(both, `${states(both)} with members from both parties`, 'bg-context'),
          stat(rr, `${states(rr)} with only Republicans`, 'party-R'))),
      h('div', { class: 'state-suggest' },
        h('span', { class: 'muted' }, 'The largest delegations:'),
        h('div', { class: 'chips' }, sizes.slice(0, 6).map(([abbr, n]) =>
          h('a', { class: 'chip', href: `${HOUSE.base}/state/${abbr}` }, STATE_NAMES[abbr], h('span', { class: 'count' }, num(n)))))),
      vacancies.length ? h('div', { class: 'state-suggest' },
        h('span', { class: 'muted' }, vacancies.length === 1 ? 'The vacant seat:' : 'The vacant seats:'),
        h('div', { class: 'chips' }, vacancies.map((v) => seatTag(v, { href: `${HOUSE.base}/state/${v.state}`, vacant: true })))) : null);
  }

  /** Whether DC's or a territory's seat is Puerto Rico's Resident Commissioner (the others are delegates). */
  function isCommissioner(code) {
    const m = (seatsByState.get(code) || []).find((x) => !x.vacant);
    return m ? m.role === 'Resident Commissioner' : code === 'PR';
  }

  /** The panel for DC or a territory: its one non-voting member and what they can and cannot vote on. */
  function placePanel(code) {
    const m = (seatsByState.get(code) || []).find((x) => !x.vacant);
    const rc = isCommissioner(code);
    return [
      h('div', { class: 'eyebrow' }, rc ? 'Resident Commissioner from' : 'Delegate from'),
      h('h2', null, PLACE_NAMES[code]),
      m ? h('div', { class: 'senator-cards' }, repCard(m)) : h('p', { class: 'empty' }, 'This seat is vacant.'),
      h('p', { class: 'nv-note' }, `${rc ? 'The Resident Commissioner' : 'The delegate'} serves on committees and can vote on amendments in the Committee of the Whole, but cannot vote on the final passage of bills.`),
    ];
  }

  let mapApi = null;
  let selected = null;
  function showState(code, { scroll = false } = {}) {
    const fromSelect = viaSelect;
    viaSelect = false;
    const follow = pickFollow(mapCol, panel, { scroll, fromSelect }); // before the panel is redrawn
    selected = code && PLACE_NAMES[code] && seatsByState.has(code) ? code : null;
    syncPick(select, selected || '');
    mapApi?.select(selected);
    for (const chip of placeChips) {
      if (chip.dataset.place === selected) chip.setAttribute('aria-current', 'true'); else chip.removeAttribute('aria-current');
    }
    if (!selected) {
      panel.replaceChildren(summaryPanel());
      document.title = 'U.S. House · Voting Tracker';
      setStatus(status, '');
      if (follow.lost) focusPanelHeading(panel);
      return;
    }
    const name = PLACE_NAMES[selected];
    const seats = seatsByState.get(selected);
    const isState = Boolean(STATE_NAMES[selected]);
    if (isState) {
      const former = formerByState.get(selected) || [];
      panel.replaceChildren(...[
        h('div', { class: 'eyebrow' }, seats.length === 1 ? 'Representative from' : 'Representatives from'),
        h('h2', null, name),
        splitLine(seats),
        seats.length > CARD_MAX
          ? seatRows(seats, name)
          : h('div', { class: 'senator-cards' }, seats.map((x) => (x.vacant ? vacantCard(x) : repCard(x)))),
        former.length ? h('p', { class: 'former' }, 'Also served this Congress: ',
          former.flatMap((x, k) => [k ? ', ' : '', h('a', { href: memberHref(x.id, 'house') }, x.name),
            ` (${x.party}, `, h('span', { class: 'nowrap' }, x.seat), `, until ${keepDate(x.left)})`])) : null, // never "TX-" / "23"
        h('p', { class: 'panel-link' }, h('a', { href: `${CHAMBERS.senate.base}/state/${selected}` }, `${name}’s senators →`)),
      ].filter(Boolean));
      document.title = `${name} ${seats.length === 1 ? 'representative' : 'representatives'} · Voting Tracker`;
    } else { // named for its member, so the tab differs from the Senate's page for the same place
      panel.replaceChildren(...placePanel(selected));
      document.title = `${name} ${isCommissioner(selected) ? 'Resident Commissioner' : 'delegate'} · Voting Tracker`;
    }
    setStatus(status, `${name}: ${seats.length} ${isState ? (seats.length === 1 ? 'seat' : 'seats') : 'non-voting seat'}`);
    if (follow.heading) focusPanelHeading(panel);
    // Bring the panel's top into view if it is off screen (below the map on narrow screens), when
    // pickFollow (home.js) says so.
    if (follow.scroll) {
      const box = panel.getBoundingClientRect();
      if (box.top < 70 || box.top > window.innerHeight * 0.75) panel.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    }
  }
  showState(stateCode);
  // Arrow keys and type-ahead step through the closed select one state at a time: it opens the state
  // once the reader pauses, presses Enter or moves on (ui.js commitOnPick); a pick from its list opens
  // at once. Wired after the first showState, which is the pick it starts from.
  commitOnPick(select, (code, { how }) => {
    if (code === (selected || '')) return; // already shown
    viaSelect = how;
    go(code);
  });
  if (stateCode) requestAnimationFrame(() => scrollToCard(mapCard));

  drawHouseMap(mapBox, { seatsByState, onSelect: go })
    .then((api) => { mapApi = api; api.select(selected); })
    .catch((err) => {
      console.warn(err);
      mapBox.replaceChildren(h('p', { class: 'note' }, 'The map could not be loaded (it needs an internet connection). Use the state list above or the table below.'));
    });

  // ---- activity
  const keyCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, '★ Key votes'), h('p', null, reasonPhrase(keyVotesAll, 5))),
      h('a', { class: 'more-link', href: `${HOUSE.base}/votes?key=1` }, 'All key votes →')),
    h('div', { class: 'rows compact' }, keyVotesAll.slice(-5).reverse().map((v) => voteRow(v, votesData.bills))));
  const votesCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Latest floor votes'), h('p', null, `Most recent: ${fmtDate(meta.latestVote)}`)),
      h('a', { class: 'more-link', href: `${HOUSE.base}/votes` }, 'All votes →')),
    h('div', { class: 'rows compact' }, votesData.votes.slice(-5).reverse().map((v) => voteRow(v, votesData.bills))));
  const billsCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Newly introduced'), h('p', null, 'The latest House bills and resolutions')),
      h('a', { class: 'more-link', href: `${HOUSE.base}/legislation` }, 'All legislation →')),
    h('div', { class: 'rows compact' }, recent.introduced.slice(0, 6).map((b) => billRow(b, byId, { chamber: 'house' }))));
  const topicsCard = h('section', { class: 'card topic-strip' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Browse by topic'), h('p', null, 'Every bill and roll-call vote is tagged with one topic.')),
      h('a', { class: 'more-link', href: `${HOUSE.base}/topics` }, 'All topics →')),
    h('div', { class: 'tag-list' }, topicList('house').filter((t) => t.id !== 'other').map((t) => topicTag(t.id, { chamber: 'house' }))));

  const root = h('div', { class: 'home home-house' },
    heroStage(meta, reps, kpis, votesData),
    sectionHead('Your representatives,', 'state by state.', `One dot for each of the ${num(totalSeats)} seats, grouped by state. Pick a state to see who represents it, how they vote and what they write.`, null),
    mapCard,
    sectionHead('The votes', 'that mattered.', 'Budget fights, war powers and the closest calls, everything else on the floor, and the bills that became law.', ['All floor votes →', `${HOUSE.base}/votes`]),
    h('div', { class: 'grid-2-even' }, keyCard, votesCard),
    lawsCard(recent.laws, byId, 'house'),
    sectionHead('What’s', 'moving.', 'The newest bills and resolutions, and every topic the House is working on.', ['All legislation →', `${HOUSE.base}/legislation`]),
    h('div', { class: 'grid-2-even' }, billsCard, topicsCard));
  mounted = { root, select: showState };
  requestAnimationFrame(() => animateCounts(kpis)); // runs once the page is on screen
  return root;
}
