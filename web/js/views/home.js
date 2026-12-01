// Overview pages. The Senate's lives here: a dark "stage" (headline, search, seat chart, headline
// numbers, live ticker), then the state explorer, the votes that mattered, and what's moving. The
// House's lives in house-home.js, which reuses the shared parts exported below (ticker, section
// titles, the laws card, the state-picker helpers). The router calls render / isMounted / selectState
// with the chamber key.

import { senate, senatorsById } from '../data.js';
import {
  h, s, avatar, partyTag, PARTY_NAME, STATE_NAMES, PLACE_NAMES, fmtDate, num, pctText, statTile, billRow, voteRow,
  senatorHref, billHref, voteHref, timeAgo, topicTag, topicList, animateCounts, voteTitle, sponsorLine, plural,
  commitOnPick, rowTitle,
} from '../ui.js';
import { CHAMBERS, TERRITORY_NAMES } from '../chambers.js';
import { drawSenateMap } from '../map.js';
import { legend, hemicycle, sparkline } from '../charts.js';
import { searchBox } from '../search.js';

let mounted = null; // the Senate overview on screen: { root, select(code, opts) }
let houseView = null; // views/house-home.js, loaded the first time a House overview opens

/** Whether the chamber's overview is on screen (the router then only moves the map selection). */
export function isMounted(key = 'senate') {
  if (key === 'house') return Boolean(houseView?.isMounted());
  return Boolean(mounted && mounted.root.isConnected);
}

export function selectState(code, key = 'senate') {
  if (key === 'house') {
    houseView?.selectState(code);
    return;
  }
  mounted?.select(code, { scroll: true });
}

/** The overview for a chamber, optionally opened on a state ("CA") or another place ("DC"). */
export async function render(stateCode, key = 'senate') {
  if (key === 'house') {
    // Loaded on demand: Senate pages never download it, and it can import the shared parts
    // below without a static import cycle.
    houseView = houseView || await import('./house-home.js');
    return houseView.render(stateCode);
  }
  return renderSenate(stateCode);
}

const today = new Date().toISOString().slice(0, 10);
const IDEO_FALLBACK = { D: -0.35, I: -0.3, R: 0.5 }; // only if a senator has no score yet
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Shows a state picked elsewhere (on the map, a chip, the address) in an overview's "Choose a state"
 * select. Once commitOnPick (ui.js) is wired, its setPicked also records the state as the select's
 * last pick, so choosing any other state there commits as usual.
 */
export function syncPick(select, value) {
  if (select.setPicked) select.setPicked(value);
  else select.value = value; // the first state shown, before commitOnPick is wired
}

/**
 * Whether a pick in an overview's state select brings the state's panel into view: only a pick from
 * the open list on a touch screen, where the panel opens below the map, out of sight. Otherwise the
 * select keeps focus and stays where it is, since a keyboard user is still in it.
 */
export const touchPick = (how) => how === 'pointer' && matchMedia('(pointer: coarse)').matches;

/**
 * How an overview (either chamber) follows a pick that redraws its state panel. Called before the redraw,
 * which takes a focused chip in the panel away with it. Returns:
 * - keyed: the pick came from the keyboard: the focused element matches :focus-visible (a click or a tap
 *   does not set it). A focused text box always matches, so a pick from the search box's list counts as
 *   keyed however it was made: focus goes on to the panel's heading, which also closes a phone's keyboard;
 * - lost: focus is in the panel (a chip there; a link, then Back), so the redraw would drop it to the page;
 * - heading: move focus to the new panel's heading (focusPanelHeading): when it was lost, or for a keyboard
 *   pick made away from the map column (a vacant seat in the House's seat chart), whose panel is brought
 *   into view: focus goes with it, so the next Tab carries on in the panel;
 * - scroll: bring the panel into view if it is off screen (below the map on narrow screens), as for a pick
 *   with the mouse or touch. Not for a keyboard pick in the map column (the map, the chips and table under
 *   it), which keeps its focus and the view, like the select: the next Tab goes on from the pick. The
 *   select keeps focus and stays where it is too, except for a touch-screen pick from its list (touchPick).
 * The first draw (`scroll` false) does neither.
 */
export function pickFollow(mapCol, panel, { scroll, fromSelect }) {
  const el = document.activeElement;
  const keyed = Boolean(el) && el !== document.body && el.matches(':focus-visible');
  const onMap = mapCol.contains(el);
  const lost = panel.contains(el);
  return {
    keyed,
    lost,
    heading: lost || (scroll && !fromSelect && keyed && !onMap),
    scroll: scroll && (fromSelect ? touchPick(fromSelect) : !(onMap && (keyed || el.tagName === 'SELECT'))),
  };
}

/**
 * Moves focus to an overview's state panel heading (the summary has none: its first line instead). It
 * takes focus from script only (tabindex -1), so it shows no ring (chambers.css), as a profile's section
 * headings do. The view stays put: the caller brings the panel into view when pickFollow says so.
 */
export function focusPanelHeading(panel) {
  const heading = panel.querySelector('h2, .state-empty-title');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/**
 * Scrolls an overview opened on a state ("#/senate/state/CA") to its map card. The card is shown at
 * once first: app.js's scroll reveal would otherwise still be sliding it up into place, and it would
 * come to rest under the header.
 */
export function scrollToCard(card) {
  card.style.transition = 'none';
  card.classList.add('in');
  card.scrollIntoView({ block: 'start' }); // lays the card out without its reveal offset first
  card.style.removeProperty('transition');
  if (!card.style.length) card.removeAttribute('style');
}

/**
 * "term ends Jan 3, 2029". For a term already over: every regular term ends on Jan 3 with a Congress,
 * so one of those means the page shows the final roster of a Congress that has ended; any other (an
 * appointee's term that ran to a special election) means the member serves until the winner is sworn in.
 */
export function termText(x) {
  if (!x.current) return `left office ${fmtDate(x.left)}`;
  if (x.termEnd && x.termEnd <= today) {
    return x.termEnd.endsWith('-01-03') ? `term ended ${fmtDate(x.termEnd)}` : 'serving until a successor is sworn in';
  }
  return `term ends ${fmtDate(x.termEnd)}`;
}

/** One of the small figures on a member card: value over label. */
export function mini(label, value) {
  return h('span', { class: 'mini-stat' }, h('span', { class: 'v' }, value), h('span', { class: 'l' }, label));
}

export function senatorCard(x) {
  const role = [
    PARTY_NAME[x.party] + (x.party === 'I' && x.caucus === 'D' ? ' (caucuses with Democrats)' : ''),
    x.rank ? `${x.rank[0].toUpperCase()}${x.rank.slice(1)} senator` : null,
  ].filter(Boolean).join(' · ');
  return h('a', { class: 'senator-card', href: senatorHref(x.id) },
    avatar(x, 'md'),
    h('div', null,
      h('div', { class: 'name' }, x.name, ' ', partyTag(x.party, x.state)),
      h('div', { class: 'meta' }, role),
      h('div', { class: 'meta' }, `${x.how === 'appointment' ? 'Appointed' : 'Serving since'} ${fmtDate(x.since)} · ${termText(x)}`),
      h('div', { class: 'mini-stats' },
        mini('Missed votes', pctText(x.stats.missedPct)),
        mini('Party unity', pctText(x.stats.unity)),
        mini('Bills & resolutions', num(x.stats.sponsored)), // sponsored, resolutions included (as on the profile)
        mini('Became law', num(x.stats.enacted)))));
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, '')}…` : text;
}

/** The floating card shown over a hovered seat. */
function seatCard(x) {
  return h('div', { class: 'seat-card' },
    avatar(x, 'sm'),
    h('div', null,
      h('div', { class: 'seat-name' }, x.name),
      h('div', { class: 'seat-meta' }, `${PARTY_NAME[x.party]} · ${STATE_NAMES[x.state]}`),
      h('div', { class: 'seat-stats' },
        h('span', null, h('b', null, pctText(x.stats.unity, 0)), ' party unity'),
        h('span', null, h('b', null, pctText(x.stats.missedPct, 1)), ' missed'))));
}

const TICKER_PAUSED = 'vt-ticker-paused'; // localStorage: "1" while the reader keeps the ticker paused

/**
 * A slow, endless crawl of a chamber's latest roll calls, each linking to its own vote page. The
 * button beside the label pauses it, and this device remembers that; it also stops under the pointer.
 * While one of its links has keyboard focus the strip stands at its start (app.css), so the browser
 * can scroll each focused link into view. With reduced motion it is a still strip, without the button.
 */
export function ticker(votesData) {
  const items = () => votesData.votes.slice(-14).reverse().map((v) => h('a', { class: 'tick-item', href: voteHref(v.id) },
    h('span', { class: 'tick-res', 'aria-hidden': 'true' }, v.ok === 1 ? '✓' : v.ok === 0 ? '✕' : '•'),
    h('span', { class: 'visually-hidden' }, v.ok === 1 ? 'Passed: ' : v.ok === 0 ? 'Failed: ' : ''),
    h('span', null, clip(voteTitle(v, votesData.bills), 72)),
    h('span', { class: 'tick-tally' }, `${v.t[0]}–${v.t[1]}`)));
  const copy = h('div', { class: 'ticker-group', 'aria-hidden': 'true' }, items());
  copy.querySelectorAll('a').forEach((a) => a.setAttribute('tabindex', '-1'));
  const viewport = h('div', { class: 'ticker-viewport' },
    h('div', { class: 'ticker-track' }, h('div', { class: 'ticker-group' }, items()), copy));
  let paused = false;
  try { paused = localStorage.getItem(TICKER_PAUSED) === '1'; } catch { /* storage unavailable: it runs */ }
  // A toggle: its name stays "Pause latest votes" and aria-pressed says whether it is paused; the icon
  // shows what a press does (pause, or play again).
  const toggle = h('button', { class: 'ticker-toggle', type: 'button', 'aria-label': 'Pause latest votes', 'aria-pressed': String(paused) },
    s('svg', { viewBox: '0 0 10 10', 'aria-hidden': 'true' },
      s('path', { class: 'i-pause', d: 'M2.3 1.5h1.9v7H2.3zM5.8 1.5h1.9v7H5.8z' }),
      s('path', { class: 'i-play', d: 'M2.8 1.4v7.2L8.6 5z' })));
  const box = h('div', { class: paused ? 'ticker paused' : 'ticker' },
    h('span', { class: 'ticker-label' }, 'Latest votes'), toggle, viewport);
  toggle.addEventListener('click', () => {
    paused = !paused;
    toggle.setAttribute('aria-pressed', String(paused));
    box.classList.toggle('paused', paused);
    try {
      if (paused) localStorage.setItem(TICKER_PAUSED, '1'); else localStorage.removeItem(TICKER_PAUSED);
    } catch { /* not remembered: it still pauses on this page */ }
  });
  // A link that takes focus is brought wholly into view (or, wider than the strip on a phone, from its
  // start): the browser only scrolls to one that is out of view altogether, and would leave a
  // half-shown one cut off at the edge. Once focus leaves the strip, it runs from its start again.
  viewport.addEventListener('focusin', (e) => {
    const wide = e.target.offsetWidth > viewport.clientWidth;
    e.target.scrollIntoView({ block: 'nearest', inline: wide ? 'start' : 'nearest' });
  });
  viewport.addEventListener('focusout', (e) => { if (!viewport.contains(e.relatedTarget)) viewport.scrollLeft = 0; });
  return box;
}

/** Editorial section title: "Title, *accent.*", an optional lede and an optional [label, href] link. */
export function sectionHead(title, accent, lede, link) {
  return h('div', { class: 'section-head' },
    h('div', null,
      h('h2', { class: 'display' }, title, ' ', h('em', null, accent)),
      lede ? h('p', null, lede) : null),
    link ? h('a', { class: 'more-link', href: link[1] }, link[0]) : null);
}

/**
 * "Signed into law": the newest laws, by the date they were signed, and how many there are. Every
 * law passed both chambers, so both overviews list all of them (recent.laws); key is the chamber
 * whose pages the rows link to.
 */
export function lawsCard(laws, byId, key = 'senate') {
  const lawRow = (b) => h('article', { class: 'row law-row' },
    h('div', { class: 'row-main' },
      // .compact stops every title here at three lines; rowTitle gives a long one its whole text as a tooltip
      rowTitle(billHref(b.id, key), h('span', { class: 'bill-label' }, b.label), ' ', b.title),
      h('div', { class: 'row-meta' }, [
        `Signed ${fmtDate(b.sd)}`,
        sponsorLine(b, byId, key),
        b.cc ? plural(b.cc, 'cosponsor') : null,
        b.tp ? topicTag(b.tp, { chamber: key }) : null,
      ].filter(Boolean).flatMap((m, i) => (i ? [' · ', m] : [m])))),
    b.law ? h('div', { class: 'row-side' }, h('span', { class: 'pill status-law', title: `Public law ${b.law}` }, b.law)) : null);
  const lede = laws.length > 1
    ? `The newest of the ${num(laws.length)} bills that became law this Congress, by the date they were signed.`
    : laws.length === 1 ? 'The one bill that has become law this Congress.' : 'The newest laws, by the date they were signed.';
  return h('section', { class: 'card laws-card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Signed into law'), h('p', null, lede)),
      h('a', { class: 'more-link', href: `${(CHAMBERS[key] || CHAMBERS.senate).base}/legislation/laws` }, 'All laws →')),
    laws.length
      ? h('div', { class: 'rows compact laws-grid' }, laws.slice(0, 6).map(lawRow))
      : h('p', { class: 'empty' }, 'No bills have become law yet this Congress.'));
}

/** The Senate panel for DC or a territory: a note that it has no senators, pointing to its House member. */
function noSenatorsNote(code) {
  const name = PLACE_NAMES[code];
  const many = /Islands$/.test(name); // "The U.S. Virgin Islands have …"
  const the = code === 'DC' || many ? 'The ' : '';
  const member = code === 'PR' ? 'Resident Commissioner' : 'delegate';
  return h('div', { class: 'state-empty no-senators-note' },
    h('div', { class: 'eyebrow' }, 'No senators'),
    h('h2', null, name),
    h('p', { class: 'state-empty-title' },
      `${the}${name} ${many ? 'have' : 'has'} no senators. ${many ? 'Their' : 'Its'} non-voting ${member} serves in the House.`),
    h('a', { class: 'btn', href: `${CHAMBERS.house.base}/state/${code}` }, `Meet the ${member} →`));
}

function heroStage(meta, senators, current, kpis, votesData) {
  const count = (p) => current.filter((x) => x.party === p).length;
  const [d, r, i] = [count('D'), count('R'), count('I')];
  const dSide = d + current.filter((x) => x.party === 'I' && x.caucus === 'D').length;
  const rSide = r + current.filter((x) => x.party === 'I' && x.caucus === 'R').length;
  const majority = rSide > dSide ? 'Republican majority' : dSide > rSide ? 'Democratic majority' : 'Evenly split';
  const seats = [...current].sort((a, b) => (a.ideo ?? IDEO_FALLBACK[a.party]) - (b.ideo ?? IDEO_FALLBACK[b.party]));
  // The dot only glows green when the data was rebuilt in the last two days.
  const fresh = Date.now() - Date.parse(meta.generatedAt) < 2 * 86400000;
  return h('section', { class: 'stage hero-stage' },
    h('div', { class: 'hero-copy-c' },
      h('div', { class: `live-pill${fresh ? ' fresh' : ''}`, title: fresh ? 'Data rebuilt in the last two days' : 'Data not rebuilt in the last two days' },
        h('span', { class: 'live-dot', 'aria-hidden': 'true' }), `U.S. Senate · ${meta.congressLabel}`),
      h('h1', { class: 'hero-title' },
        h('span', { class: 'line' }, h('span', null, 'The Senate,')),
        h('span', { class: 'line' }, h('span', null, h('em', null, 'vote by vote.')))),
      h('p', { class: 'hero-lede' }, 'What every senator writes, signs on to and votes for, rebuilt from official congressional records and refreshed as the Senate acts.'),
      searchBox(senators, meta.congress),
      h('div', { class: 'hero-meta' }, `Latest roll call ${fmtDate(meta.latestVote)} · updated ${timeAgo(meta.generatedAt)}`)),
    h('div', { class: 'hero-chart' },
      hemicycle(seats, {
        center: { small: majority, big: `${Math.max(rSide, dSide)}–${Math.min(rSide, dSide)}` },
        card: seatCard,
        onPick: (id) => { location.hash = senatorHref(id); },
        keyboard: true, // invisible until a seat is focused
        seatLabel: (x) => `${x.name}, ${PARTY_NAME[x.party]}, ${STATE_NAMES[x.state]}`,
      }),
      // Phones show the chart's small centre line here instead (chambers.css): inside the arc it would
      // be too small to read. Screen readers still read it in the chart, before the seats.
      h('p', { class: 'hemi-sub-note', 'aria-hidden': 'true' }, h('span', null, majority)),
      h('div', { class: 'hero-legend' },
        h('span', null, h('span', { class: 'dot party-D', 'aria-hidden': 'true' }), h('b', null, String(d)), 'Democrats'),
        i ? h('span', null, h('span', { class: 'dot party-I', 'aria-hidden': 'true' }), h('b', null, String(i)), i === 1 ? 'Independent' : 'Independents') : null,
        h('span', null, h('span', { class: 'dot party-R', 'aria-hidden': 'true' }), h('b', null, String(r)), 'Republicans')),
      h('p', { class: 'hero-caption-note' }, 'Seats run from most liberal (left) to most conservative (right) by voting record. ',
        h('span', { class: 'hint-hover' }, 'Hover a seat to meet its senator.'),
        h('span', { class: 'hint-touch' }, 'Tap a seat to meet its senator; tap again to open their page.'))),
    kpis,
    ticker(votesData));
}

async function renderSenate(stateCode) {
  const [meta, senators, votesData, recent, byId] = await Promise.all([
    senate.meta(), senate.senators(), senate.votes(), senate.recent(), senatorsById(),
  ]);
  document.title = 'U.S. Senate · Voting Tracker';
  const current = senators.filter((x) => x.current);
  const seatsByState = new Map();
  for (const x of current) {
    if (!seatsByState.has(x.state)) seatsByState.set(x.state, []);
    seatsByState.get(x.state).push(x);
  }
  for (const seats of seatsByState.values()) {
    seats.sort((a, b) => (a.rank === 'senior' ? -1 : b.rank === 'senior' ? 1 : a.since.localeCompare(b.since)));
  }
  const formerByState = new Map();
  for (const x of senators.filter((y) => !y.current)) {
    if (!formerByState.has(x.state)) formerByState.set(x.state, []);
    formerByState.get(x.state).push(x);
  }

  const sessions = votesData.votes.reduce((acc, v) => { acc[v.s] = (acc[v.s] || 0) + 1; return acc; }, {});
  const sessionYear = (sNum) => Number(meta.congressStart.slice(0, 4)) + Number(sNum) - 1;
  const senateLaws = recent.laws.filter((b) => /^s/.test(b.id)).length;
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
    statTile('Key votes', num(keyVotesAll.length), 'Laws, budget fights, cabinet picks, close calls',
      { count: keyVotesAll.length, spark: sparkline(perMonth(keyVotesAll), meta.months) }),
    statTile('Bills & resolutions', num(meta.counts.measures), 'Introduced by senators this Congress',
      { count: meta.counts.measures, spark: sparkline(meta.monthly?.introduced || [], meta.months) }),
    statTile('Signed into law', num(senateLaws), 'Senate bills enacted this Congress',
      { count: senateLaws, spark: sparkline(meta.monthly?.laws || [], meta.months) }));

  // ---- state explorer: the map beside the selected state's senators
  const mapBox = h('div', { class: 'map-wrap' }, h('div', { class: 'loading' }, 'Loading map'));
  const select = h('select', { class: 'select', 'aria-label': 'Choose a state' },
    h('option', { value: '' }, 'Choose a state…'),
    Object.entries(STATE_NAMES).map(([abbr, name]) => h('option', { value: abbr }, name)));
  const go = (code) => { location.hash = code ? `#/senate/state/${code}` : '#/senate'; };
  let viaSelect = false; // how the next state shown was picked in the select (commitOnPick, below), or false
  const panel = h('div', { class: 'state-panel', 'aria-live': 'polite' });
  const mapCol = h('div', { class: 'map-col' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'The map'), h('p', null, 'Each state is split into its two seats, colored by party.')),
      select),
    mapBox,
    h('div', { class: 'map-foot' },
      legend([['bg-D', 'Democrat'], ['bg-R', 'Republican'], ['bg-I', 'Independent']]),
      h('a', { class: 'more-link', href: '#/senate/senators' }, `All ${current.length} senators →`)));
  const mapCard = h('section', { class: 'card map-card', id: 'states' }, mapCol, panel);

  let mapApi = null;
  let selected = null;
  function showState(code, { scroll = false } = {}) {
    const fromSelect = viaSelect;
    viaSelect = false;
    const follow = pickFollow(mapCol, panel, { scroll, fromSelect }); // before the panel is redrawn
    selected = code && seatsByState.has(code) ? code : null;
    syncPick(select, selected || '');
    mapApi?.select(selected);
    if (!selected && TERRITORY_NAMES[code]) { // DC and the territories have no senators
      panel.replaceChildren(noSenatorsNote(code));
      document.title = `${PLACE_NAMES[code]} · Voting Tracker`;
      if (follow.lost) focusPanelHeading(panel);
      return;
    }
    if (!selected) {
      const delegations = [...seatsByState.entries()];
      const split = delegations.filter(([, seats]) => new Set(seats.map((x) => x.party)).size > 1).map(([abbr]) => abbr).sort();
      const both = (p) => delegations.filter(([, seats]) => seats.length === 2 && seats.every((x) => x.party === p)).length;
      const [dd, rr] = [both('D'), both('R')];
      const stat = (n, label, cls) => h('div', { class: 'deleg-stat' },
        h('span', { class: `dot ${cls}`, 'aria-hidden': 'true' }), h('b', null, String(n)), h('span', null, label));
      panel.replaceChildren(h('div', { class: 'state-empty' },
        h('div', { class: 'eyebrow' }, 'Pick a state'),
        h('p', { class: 'state-empty-title' }, 'Every state sends two senators. Choose one on the map to meet them.'),
        h('div', { class: 'delegations' },
          h('div', { class: 'seg-bar', role: 'img', 'aria-label': `${dd} states with two Democrats, ${split.length} with senators from two parties, ${rr} with two Republicans` },
            h('span', { class: 'bg-D', style: { flexGrow: String(dd) } }),
            h('span', { class: 'bg-context', style: { flexGrow: String(split.length) } }),
            h('span', { class: 'bg-R', style: { flexGrow: String(rr) } })),
          h('div', { class: 'deleg-stats' },
            stat(dd, `${dd === 1 ? 'state' : 'states'} with two Democrats`, 'party-D'),
            stat(split.length, `${split.length === 1 ? 'state' : 'states'} with senators from two parties`, 'bg-context'),
            stat(rr, `${rr === 1 ? 'state' : 'states'} with two Republicans`, 'party-R'))),
        split.length ? h('div', { class: 'state-suggest' },
          h('span', { class: 'muted' }, 'States with one senator from each party:'),
          h('div', { class: 'chips' }, split.map((abbr) => h('a', { class: 'chip', href: `#/senate/state/${abbr}` }, STATE_NAMES[abbr])))) : null));
      document.title = 'U.S. Senate · Voting Tracker';
      if (follow.lost) focusPanelHeading(panel);
      return;
    }
    document.title = `${STATE_NAMES[selected]} senators · Voting Tracker`;
    const former = formerByState.get(selected) || [];
    panel.replaceChildren(...[
      h('div', { class: 'eyebrow' }, 'Senators from'),
      h('h2', null, STATE_NAMES[selected]),
      h('div', { class: 'senator-cards' }, seatsByState.get(selected).map(senatorCard)),
      former.length ? h('p', { class: 'former' }, 'Also served this Congress: ',
        former.flatMap((x, k) => [k ? ', ' : '', h('a', { href: senatorHref(x.id) }, x.name), ` (${x.party}, until ${fmtDate(x.left)})`])) : null,
    ].filter(Boolean));
    if (follow.heading) focusPanelHeading(panel);
    if (follow.scroll) { // pickFollow says when
      const box = panel.getBoundingClientRect();
      // The least scroll that shows the panel. A keyboard user's focus on its heading must show too, which
      // 'nearest' would leave above the screen for a panel taller than the screen whose top is above it.
      const top = follow.heading && follow.keyed && box.top < 70;
      if (box.top < 70 || box.bottom > window.innerHeight) {
        panel.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: top ? 'start' : 'nearest' });
      }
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

  drawSenateMap(mapBox, { seatsByState, onSelect: go })
    .then((api) => { mapApi = api; api.select(selected); })
    .catch((err) => {
      console.warn(err);
      mapBox.replaceChildren(h('p', { class: 'note' }, 'The map could not be loaded (it needs an internet connection). Use the state list above.'));
    });

  // ---- activity
  const keyCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, '★ Key votes'), h('p', null, 'Laws, budget fights, cabinet confirmations, close calls, war powers')),
      h('a', { class: 'more-link', href: '#/senate/votes?key=1' }, 'All key votes →')),
    h('div', { class: 'rows compact' }, keyVotesAll.slice(-5).reverse().map((v) => voteRow(v, votesData.bills))));
  const votesCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Latest floor votes'), h('p', null, `Most recent: ${fmtDate(meta.latestVote)}`)),
      h('a', { class: 'more-link', href: '#/senate/votes' }, 'All votes →')),
    h('div', { class: 'rows compact' }, votesData.votes.slice(-5).reverse().map((v) => voteRow(v, votesData.bills))));
  const billsCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Newly introduced'), h('p', null, 'The latest Senate bills and resolutions')),
      h('a', { class: 'more-link', href: '#/senate/legislation' }, 'All legislation →')),
    h('div', { class: 'rows compact' }, recent.introduced.slice(0, 6).map((b) => billRow(b, byId))));
  const topicsCard = h('section', { class: 'card topic-strip' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Browse by topic'), h('p', null, 'Every bill and roll-call vote is tagged with one topic.')),
      h('a', { class: 'more-link', href: '#/senate/topics' }, 'All topics →')),
    h('div', { class: 'tag-list' }, topicList().filter((t) => t.id !== 'other').map((t) => topicTag(t.id))));

  const root = h('div', { class: 'home' },
    heroStage(meta, senators, current, kpis, votesData),
    sectionHead('Your senators,', 'state by state.', 'Every state is split into its two seats. Pick one to see who represents it, how they vote and what they write.', null),
    mapCard,
    sectionHead('The votes', 'that mattered.', 'Budget fights, cabinet confirmations and the closest calls, everything else on the floor, and the bills that became law.', ['All floor votes →', '#/senate/votes']),
    h('div', { class: 'grid-2-even' }, keyCard, votesCard),
    lawsCard(recent.laws, byId, 'senate'), // newest first; every law passed the Senate, wherever it started
    sectionHead('What’s', 'moving.', 'The newest bills and resolutions, and every topic the Senate is working on.', ['All legislation →', '#/senate/legislation']),
    h('div', { class: 'grid-2-even' }, billsCard, topicsCard));
  mounted = { root, select: showState };
  requestAnimationFrame(() => animateCounts(kpis)); // runs once the page is on screen
  return root;
}
