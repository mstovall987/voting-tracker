// Every member of a chamber: a sortable comparison table. The Senate lists senators by state; the
// House lists representatives by seat ("CA-12"), with a state filter, the House medians as a pinned
// reference row, the non-voting members labeled and a note on vacant seats.

import { chamberData } from '../data.js';
import { CHAMBERS } from '../chambers.js';
import {
  h, avatar, partyTag, STATE_NAMES, PLACE_NAMES, num, pctText, year, fmtDate, plural, chipGroup, toggle,
  senatorHref, memberHref, seatTag, PARTY_PLURAL, foldText, debounce, setStatus,
} from '../ui.js';

/** Text columns sort as words, letter case and accents aside ("Sánchez" with the S's, "DeLauro" after "Dean"). */
const byText = new Intl.Collator('en', { sensitivity: 'base' });
const LONG_LIST = 200; // rows: a list longer than this redraws once typing pauses, and a sort places its rows in two goes
const FIRST_ROWS = 60; // a long list's sort places this many rows at once (more than a window shows), the rest after that frame unless they show too

/** Sort, filters and search per chamber, kept for the session (switching chambers never mixes them). */
const views = new Map();
function viewFor(key) {
  if (!views.has(key)) views.set(key, { q: '', party: 'all', place: '', former: false, sort: key === 'house' ? 'seat' : 'state', dir: 1 });
  return views.get(key);
}

const pctCol = (key, label) => ({ key, label, get: (x) => x.stats[key], num: true, fmt: (x) => pctText(x.stats[key]), med: (md) => pctText(md[key]), dir: -1 });
const numCol = (key, label) => ({ key, label, get: (x) => x.stats[key], num: true, fmt: (x) => num(x.stats[key]), med: (md) => num(md[key]), dir: -1 });

const STAT_COLUMNS = [
  pctCol('missedPct', 'Missed votes'),
  pctCol('unity', 'Party unity'),
  numCol('sponsored', 'Sponsored'),
  numCol('cosponsored', 'Cosponsored'),
  numCol('enacted', 'Became law'),
  pctCol('bipartisanPct', 'Bipartisan bills'),
];
const SINCE = { key: 'since', label: 'Since', get: (x) => x.since, num: true, fmt: (x) => year(x.since) };

const COLUMNS = {
  senate: [
    { key: 'name', label: 'Senator', get: (x) => `${x.last} ${x.name}` },
    { key: 'state', label: 'State', get: (x) => `${STATE_NAMES[x.state] || x.state} ${x.rank === 'senior' ? 0 : 1}` },
    SINCE,
    ...STAT_COLUMNS,
  ],
  house: [
    { key: 'name', label: 'Representative', get: (x) => `${x.last} ${x.name}` },
    // by state (or territory) name, then district number; a seat's former member follows its current one
    { key: 'seat', label: 'District', get: (x) => `${PLACE_NAMES[x.state] || x.state} ${String(x.district || 0).padStart(2, '0')} ${x.current ? 0 : 1}` },
    SINCE,
    ...STAT_COLUMNS,
  ],
};

/**
 * Text a House row is searched in, folded (ui.js foldText: "sanchez" finds "Sánchez"): name, state,
 * seat ("ca-12", "ca12", "ca 12"; an at-large seat also "ak-1", "ak1", "ak 1" and "at large") and, for
 * the non-voting members, their role and "non-voting". A voting member's role is left out: the word
 * "Representative" would match every row ("rep", "pres").
 */
function houseHaystack(x) {
  const seat = (x.seat || '').toLowerCase();
  const atLarge = seat.endsWith('-al') ? seat.slice(0, -3) : '';
  return foldText([x.name, x.state, PLACE_NAMES[x.state], seat, seat.replace('-', ''), seat.replace('-', ' '),
    atLarge ? `${atLarge}-1 ${atLarge}1 ${atLarge} 1 at large at-large` : '',
    x.voting === false ? `${x.role} non-voting nonvoting` : ''].join(' '));
}

/** Text a Senate row is searched in, folded: name, state code and state name. */
const senateHaystack = (x) => foldText(`${x.name} ${x.state} ${STATE_NAMES[x.state]}`);

function senateCells(x) {
  return [
    h('td', null, h('div', { class: 'cell-senator' }, avatar(x, 'sm'),
      h('div', null,
        h('a', { href: senatorHref(x.id) }, x.name),
        h('div', { class: 'muted', style: { fontSize: '12.5px' } }, partyTag(x.party, x.state),
          x.current ? null : h('span', { class: 'former-tag' }, `left ${year(x.left)}`))))),
    h('td', null, STATE_NAMES[x.state] || x.state),
  ];
}

function houseCells(x) {
  return [
    h('td', null, h('div', { class: 'cell-senator' }, avatar(x, 'sm'),
      h('div', null,
        h('a', { href: memberHref(x.id, 'house') }, x.name),
        h('div', { class: 'muted member-sub', style: { fontSize: '12.5px' } }, partyTag(x.party, x.seat),
          x.voting === false ? h('span', { class: 'nonvoting', title: `${x.role}: votes only in the Committee of the Whole` }, 'Non-voting') : null,
          x.current ? null : h('span', { class: 'former-tag' }, `left ${year(x.left)}`))))),
    h('td', null, h('div', { class: 'seat-cell' }, seatTag(x), h('span', { class: 'place' }, PLACE_NAMES[x.state] || x.state))),
  ];
}

/** "FL-20 vacant since Apr 21, 2026 · previously Sheila Cherfilus-McCormick", one per vacant seat. */
function vacancyNote(vacancies) {
  if (!vacancies.length) return null;
  return h('div', { class: 'vacancy-note' },
    h('span', { class: 'vacancy-head' }, `${vacancies.length === 1 ? 'Vacant seat' : `${vacancies.length} vacant seats`}:`),
    vacancies.map((v) => h('span', { class: 'vacancy' },
      seatTag(v, { vacant: true }),
      h('span', null, v.since ? `since ${fmtDate(v.since)}` : 'vacant',
        v.previous ? [', previously ', v.previousId ? h('a', { href: memberHref(v.previousId, 'house') }, v.previous) : v.previous] : null))));
}

export async function renderSenators(key = 'senate') {
  const chamber = CHAMBERS[key] || CHAMBERS.senate;
  const house = chamber.key === 'house';
  const view = viewFor(chamber.key);
  const data = chamberData(chamber.key);
  const [members, meta] = await Promise.all([data.members(), data.meta()]);
  document.title = `All ${chamber.nouns} · Voting Tracker`;
  const columns = COLUMNS[chamber.key];
  const root = h('div');
  const tableBox = h('div', { class: 'table-wrap member-table' }); // views.css: full-size sort buttons
  // a polite live region: screen readers hear the new count after each filter or search
  const countLine = h('p', { class: 'result-count', role: 'status' });
  const vacancyBox = h('div');
  const med = meta.medians;
  const hrefOf = (id) => (house ? memberHref(id, 'house') : senatorHref(id));

  // Each row is built the first time it shows and reused after that (see draw).
  const rowCache = new Map();
  const rowFor = (x) => {
    if (!rowCache.has(x.id)) {
      rowCache.set(x.id, h('tr', { onclick: (e) => { if (!e.target.closest('a')) location.hash = hrefOf(x.id); } },
        house ? houseCells(x) : senateCells(x),
        columns.slice(2).map((c) => h('td', { class: 'num' }, c.fmt(x)))));
    }
    return rowCache.get(x.id);
  };
  const haystack = new Map(members.map((x) => [x.id, house ? houseHaystack(x) : senateHaystack(x)]));
  // The House medians come from meta (voting members only); this row never moves when sorting.
  const medianRow = house && med ? h('tr', { class: 'median-row' },
    h('td', null, h('div', { class: 'median-label' }, 'House median', h('span', null, 'voting members'))),
    h('td', null),
    columns.slice(2).map((c) => h('td', { class: 'num' }, c.med ? c.med(med) : ''))) : null;

  /** Every member in the current sort order; filtering keeps this order. */
  function sorted() {
    const col = columns.find((c) => c.key === view.sort) || columns[1];
    return [...members].sort((a, b) => {
      const va = col.get(a);
      const vb = col.get(b);
      if (va === vb) return a.last.localeCompare(b.last);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      if (!col.num) return byText.compare(va, vb) * view.dir || a.last.localeCompare(b.last);
      return (va < vb ? -1 : 1) * view.dir;
    });
  }

  const shows = (x, q) => (view.former || x.current)
    && (view.party === 'all' || x.party === view.party)
    && (!house || !view.place || x.state === view.place)
    && (!q || haystack.get(x.id).includes(q));

  function countText(list) {
    if (!house) return `${list.length} senator${list.length === 1 ? '' : 's'}`;
    const nonvoting = list.filter((x) => x.voting === false).length;
    const left = list.filter((x) => !x.current).length;
    if (nonvoting && nonvoting === list.length) return plural(nonvoting, 'non-voting member');
    return [plural(list.length, 'representative'), nonvoting ? `${num(nonvoting)} non-voting` : null, left ? `${num(left)} who left` : null]
      .filter(Boolean).join(' · ');
  }

  // One table for the life of the page. Filtering takes rows out or puts them back, so rows that stay
  // keep their layout: laying out 451 rows again on every keystroke was slow on phones. Sorting moves
  // the cached rows, nearly all of them, so a long list places its first rows at once and the rest
  // after that frame (draw). The header buttons stay too, and so keep focus.
  const arrowText = (active) => (active ? (view.dir > 0 ? '▲' : '▼') : '');
  const heads = columns.map((c) => {
    const active = c.key === view.sort;
    return h('th', { class: c.num ? 'num' : null, 'aria-sort': active ? (view.dir > 0 ? 'ascending' : 'descending') : 'none' },
      h('button', {
        type: 'button',
        onclick: () => {
          if (view.sort === c.key) view.dir *= -1;
          else { view.sort = c.key; view.dir = c.dir || 1; }
          draw();
        },
      }, c.label, h('span', { class: 'arrow', 'aria-hidden': 'true' }, arrowText(active))));
  });
  const tbody = h('tbody');
  tableBox.append(h('table', { class: 'data' }, h('thead', null, h('tr', null, heads)), tbody));

  /**
   * Makes the body hold exactly these rows in this order, touching only rows that change place. Given
   * `from` and `to`, it places only want[from] to want[to - 1], and the rows before `from` must be in
   * place already (a long list's sort goes in two parts: see draw).
   */
  function placeRows(want, from = 0, to = want.length) {
    if (!from) {
      const keep = new Set(want);
      for (const tr of [...tbody.children]) if (!keep.has(tr)) tr.remove();
    }
    let at = tbody.children[from] || null;
    for (let k = from; k < to; k++) {
      const tr = want[k];
      if (tr === at) at = at.nextElementSibling;
      else tbody.insertBefore(tr, at);
    }
  }

  let restFrame = 0; // the rest of a long list's sort, placed after the first frame; a newer draw cancels it
  let restTimer = 0;
  let order = null; // every member, in the sort drawn last
  let orderKey = '';
  let vacancyPlace = null;
  function draw() {
    cancelAnimationFrame(restFrame);
    clearTimeout(restTimer);
    const sortKey = `${view.sort} ${view.dir}`;
    if (sortKey !== orderKey) {
      order = sorted();
      orderKey = sortKey;
      heads.forEach((th, i) => {
        const active = columns[i].key === view.sort;
        th.setAttribute('aria-sort', active ? (view.dir > 0 ? 'ascending' : 'descending') : 'none');
        th.querySelector('.arrow').textContent = arrowText(active);
      });
    }
    const q = foldText(view.q.trim());
    const list = order.filter((x) => shows(x, q));
    setStatus(countLine, countText(list)); // the same count is not announced again
    const want = list.length ? [medianRow, ...list.map(rowFor)].filter(Boolean) : [];
    // Moving all 440 House rows (a sort) took over half a second on a phone before the new order showed.
    // When only the order changes, the first rows go in place at once and the rest just after the frame
    // that shows them, unless the rows after the first ones are on screen (the page scrolled down the
    // list, or a very tall window): then every row goes in place at once, so no unsorted rows show. A
    // filter adds or takes out rows, which can change the columns' widths, so it places every row at once.
    const sameRows = want.length === tbody.children.length && want.every((tr) => tr.parentNode === tbody);
    if (sameRows && members.length > LONG_LIST && want.length > FIRST_ROWS) {
      placeRows(want, 0, FIRST_ROWS);
      // This lays out the rows just placed, which the next frame needs anyway.
      if (tbody.children[FIRST_ROWS].getBoundingClientRect().top < innerHeight) placeRows(want, FIRST_ROWS);
      else {
        restFrame = requestAnimationFrame(() => {
          restTimer = setTimeout(() => { if (tbody.isConnected) placeRows(want, FIRST_ROWS); }); // unless the page was left
        });
      }
    } else {
      placeRows(want);
    }
    if (house && vacancyPlace !== view.place) {
      vacancyPlace = view.place;
      vacancyBox.replaceChildren(...[vacancyNote((meta.vacancies || []).filter((v) => !view.place || v.state === view.place))].filter(Boolean));
    }
  }

  const search = h('input', {
    class: 'input', type: 'search', placeholder: house ? 'Name, state or district (CA-12)' : 'Search by name or state',
    'aria-label': `Search ${chamber.nouns}`, value: view.q,
  });
  // A long list (the House's 451 rows) draws once typing pauses; a short one (the Senate's) at every key.
  const drawSoon = members.length > LONG_LIST ? debounce(draw, 150) : draw;
  search.addEventListener('input', () => { view.q = search.value; drawSoon(); });
  const partyChips = () => chipGroup(
    [['all', 'All'], ['D', PARTY_PLURAL.D], ['R', PARTY_PLURAL.R], ['I', PARTY_PLURAL.I]],
    view.party, (p) => {
      view.party = p;
      chipsBox.replaceChildren(partyChips());
      draw();
      chipsBox.querySelector('[aria-pressed="true"]')?.focus(); // the chips are rebuilt: keep focus on the one picked
    }, 'Party');
  const chipsBox = h('div', null, partyChips());

  let placeSelect = null;
  if (house) {
    const counts = new Map();
    for (const x of members) if (x.current) counts.set(x.state, (counts.get(x.state) || 0) + 1);
    const places = Object.keys(PLACE_NAMES).filter((code) => members.some((x) => x.state === code))
      .sort((a, b) => PLACE_NAMES[a].localeCompare(PLACE_NAMES[b]));
    placeSelect = h('select', { class: 'select place-filter', 'aria-label': 'State or territory' },
      h('option', { value: '' }, 'All states'),
      places.map((code) => h('option', { value: code }, `${PLACE_NAMES[code]} (${num(counts.get(code) || 0)})`)));
    placeSelect.value = view.place;
    placeSelect.addEventListener('change', () => { view.place = placeSelect.value; draw(); });
  }

  root.append(
    h('div', { class: 'page-head' },
      h('div', null,
        h('div', { class: 'eyebrow' }, `${house ? 'U.S. House' : 'U.S. Senate'} · ${meta.congressLabel}`),
        h('h1', null, 'All ', h('em', null, chamber.nouns)),
        h('p', { class: 'lede' }, house
          ? `Compare attendance, party loyalty and lawmaking. House medians (voting members): ${pctText(med.missedPct)} of votes missed, ${pctText(med.unity)} party unity, ${num(med.sponsored)} bills and resolutions sponsored.`
          : `Compare attendance, party loyalty and lawmaking. Senate medians: ${pctText(med.missedPct)} of votes missed, ${pctText(med.unity)} party unity, ${num(med.sponsored)} bills and resolutions sponsored.`))),
    h('section', { class: 'card' },
      h('div', { class: 'toolbar' },
        h('div', { class: 'grow' }, search),
        placeSelect,
        chipsBox,
        toggle(`Include ${chamber.nouns} who left this Congress`, view.former, (on) => { view.former = on; draw(); })),
      countLine,
      house ? vacancyBox : null,
      tableBox),
    house ? houseNotes(members) : senateNotes());
  draw();
  return root;
}

function senateNotes() {
  return h('section', { class: 'card' },
    h('h2', null, 'What these numbers mean'),
    h('div', { class: 'grid-2-even', style: { marginTop: '12px' } },
      h('div', { class: 'stack note' },
        h('p', null, h('strong', null, 'Missed votes: '), 'share of roll-call votes held while the senator was in office that they did not vote on.'),
        h('p', null, h('strong', null, 'Party unity: '), 'on party-line votes (most Democrats and most Republicans on opposite sides), how often the senator sided with their own party. Independents are compared with the party they caucus with.')),
      h('div', { class: 'stack note' },
        h('p', null, h('strong', null, 'Sponsored / cosponsored: '), 'Senate bills and resolutions the senator introduced, or formally signed on to, this Congress.'),
        h('p', null, h('strong', null, 'Bipartisan bills: '), 'share of the senator’s sponsored measures with at least one cosponsor from the other party.'))));
}

function houseNotes(members) {
  const nonvoting = members.filter((x) => x.current && x.voting === false);
  const codes = (role) => nonvoting.filter((x) => x.role === role).map((x) => x.state);
  const delegates = codes('Delegate');
  const commissioners = codes('Resident Commissioner');
  const who = [
    delegates.length ? `the ${delegates.length === 1 ? 'delegate' : `${delegates.length} delegates`} (${delegates.join(', ')})` : null,
    commissioners.length ? `the Resident Commissioner (${commissioners.join(', ')})` : null,
  ].filter(Boolean).join(' and ');
  return h('section', { class: 'card' },
    h('h2', null, 'What these numbers mean'),
    h('div', { class: 'grid-2-even', style: { marginTop: '12px' } },
      h('div', { class: 'stack note' },
        h('p', null, h('strong', null, 'Missed votes: '), 'share of roll-call votes held while the representative was in office that they did not vote on. Under House rules the Speaker is not required to vote, so a vote the Speaker skips is not counted as missed.'),
        h('p', null, h('strong', null, 'Party unity: '), 'on party-line votes (most Democrats and most Republicans on opposite sides), how often the representative sided with their own party. Independents are compared with the party they caucus with.'),
        h('p', null, h('strong', null, 'House median: '), 'the middle value among the voting members serving now; the non-voting members are left out.')),
      h('div', { class: 'stack note' },
        h('p', null, h('strong', null, 'Sponsored / cosponsored: '), 'House bills and resolutions the representative introduced, or formally signed on to, this Congress.'),
        h('p', null, h('strong', null, 'Bipartisan bills: '), 'share of the representative’s sponsored measures with at least one cosponsor from the other party.'),
        who ? h('p', null, h('strong', null, 'Non-voting members: '), `${who[0].toUpperCase()}${who.slice(1)} sponsor bills and serve on committees, but can vote only on amendments in the Committee of the Whole. Their missed votes and party unity count only those votes.`) : null)));
}
