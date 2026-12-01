// Legislation: what was just introduced, what is moving, what became law, and a full search,
// for one chamber's bills and resolutions.

import { chamberData, membersById } from '../data.js';
import { CHAMBERS, chamberOfBill } from '../chambers.js';
import {
  h, billRow, pagedList, chipGroup, debounce, loading, num, plural, STATUS, PARTY_PLURAL,
  topicSelect, topicList, countBy, foldText, keepFocus, setStatus, revealInBar, revealItem,
} from '../ui.js';
import { fitPlaceholder } from '../search.js';
import { typedNumber, exactFirst } from './bill.js';

// The four views are pages of their own (#/<chamber>/legislation/<view>), so they are links in a nav,
// the current one marked aria-current="page" (styled like selected tabs, app.css .tab), and each one's
// name leads its tab title.
const TABS = [
  ['introduced', 'Newly introduced'],
  ['moving', 'Recent action'],
  ['laws', 'Became law'],
  ['search', 'Search all'],
];

// placeholders: what the search box may say, longest first; it shows the longest that fits its width
// (search.js fitPlaceholder), and its accessible name is always the first. other: how the search count
// names the other chamber's measures in this chamber's index (the ones this chamber acted on).
const COPY = {
  senate: {
    eyebrow: 'U.S. Senate',
    title: 'Legislation',
    introduced: 'The newest Senate bills and resolutions, by date introduced. Most are referred to a committee and go no further; the status shows how far each has gotten.',
    moving: 'Measures that have advanced past introduction, ordered by their latest action. Includes House bills the Senate voted on.',
    measures: 'Senate bills and resolutions',
    placeholders: ['Search by title, number (e.g. S. 5) or sponsor', 'Title, number (e.g. S. 5) or sponsor', 'Title, number (S. 5) or sponsor', 'Title, number or sponsor'],
    other: { one: 'a House measure', many: 'House measures', actedOn: 'the Senate acted on' },
  },
  house: {
    eyebrow: 'U.S. House',
    title: 'House legislation',
    introduced: 'The newest House bills and resolutions, by date introduced. Most are referred to a committee and go no further; the status shows how far each has gotten.',
    moving: 'Measures that have advanced past introduction, ordered by their latest action. Includes Senate bills that the House voted on or that became law.',
    measures: 'House bills and resolutions',
    placeholders: ['Search by title, number (e.g. H.R. 1) or sponsor', 'Title, number (e.g. H.R. 1) or sponsor', 'Title, number (H.R. 1) or sponsor', 'Title, number or sponsor'],
    other: { one: 'a Senate measure', many: 'Senate measures', actedOn: 'the House acted on' },
  },
};

/**
 * One bill in a list: billRow. House lists (class bill-list-clamp, votes.css) stop titles at three
 * lines; a long title keeps its whole text in the link's tooltip (ui.js rowTitle).
 */
function rowFor(bill, byId, key) {
  return billRow(bill, byId, { chamber: key });
}
const listClass = (key) => (key === 'house' ? 'rows bill-list-clamp' : 'rows');

// The search tab's filters, remembered per chamber between visits.
const searches = new Map();
function searchFor(key) {
  if (!searches.has(key)) searches.set(key, { q: '', topic: '', area: '', status: '', party: 'all' });
  return searches.get(key);
}

/** "All 140 bills that became law this Congress …": the list holds every law, from both chambers. */
function lawsNote(n) {
  if (!n) return 'No bills have become law yet this Congress.';
  if (n === 1) return 'The one bill that has become law this Congress.';
  return `All ${num(n)} bills that became law this Congress, from both chambers, newest first.`;
}

/**
 * The four views as links in a nav: class "tabs" on the nav and "tab" on each link, the current one
 * aria-current="page". Following the current view's link (a plain click or Enter) does nothing, as
 * pressing the selected tab did; with a modifier key it still opens in a new tab or window. On a phone
 * the nav scrolls sideways: it opens on the current view's link, and a link that takes keyboard focus
 * is scrolled whole into it (ui.js revealInBar).
 */
function viewLinks(c, active) {
  const nav = revealInBar(h('nav', { class: 'tabs', 'aria-label': 'Legislation views' },
    TABS.map(([k, label]) => h('a', { class: 'tab', href: `${c.base}/legislation/${k}`, 'aria-current': k === active ? 'page' : null }, label))));
  nav.addEventListener('click', (e) => {
    if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.target.closest('a[aria-current="page"]')) e.preventDefault();
  });
  // When the page first shows the nav, and again when its width or (once the web font arrives) the
  // links' widths change, the nav opens on the current view's link: scrolled from the start just far
  // enough to show it whole, so a layout in the fallback font leaves no extra scroll behind. A link
  // the user has focused keeps the view revealInBar gave it.
  const current = nav.querySelector('[aria-current="page"]');
  let placed = false; // a report from before the nav is on the page is not its leaving
  const sized = new ResizeObserver(() => {
    if (!nav.isConnected) { if (placed) sized.disconnect(); return; }
    placed = true;
    if (nav.contains(document.activeElement)) return;
    nav.scrollLeft = 0;
    revealItem(nav, current);
  });
  sized.observe(nav);
  sized.observe(current);
  return nav;
}

export async function renderLegislation(tab, query = {}, key = 'senate') {
  const c = CHAMBERS[key] || CHAMBERS.senate;
  const copy = COPY[c.key];
  const search = searchFor(c.key);
  const data = chamberData(c.key);
  const active = TABS.some(([k]) => k === tab) ? tab : 'introduced';
  if (query.topic !== undefined) {
    const topics = topicList(c.key);
    search.topic = !topics.length || topics.some((t) => t.id === query.topic) ? query.topic : ''; // e.g. nominations in the House
    search.area = '';
  }
  if (query.q !== undefined) search.q = query.q; // from the home page search box
  const [recent, byId, meta] = await Promise.all([data.recent(), membersById(c.key), data.meta()]);
  const [, viewName] = TABS.find(([k]) => k === active);
  document.title = `${viewName} · ${copy.title} · Voting Tracker`;
  const row = (b) => rowFor(b, byId, c.key);
  const className = listClass(c.key);

  const body = h('section', { class: 'card' });
  const views = viewLinks(c, active);

  if (active === 'introduced') {
    body.append(
      h('p', { class: 'note', style: { marginBottom: '8px' } }, copy.introduced),
      pagedList(recent.introduced, row, { pageSize: 30, className }));
  } else if (active === 'moving') {
    body.append(
      h('p', { class: 'note', style: { marginBottom: '8px' } }, copy.moving),
      pagedList(recent.moving, row, { pageSize: 30, className }));
  } else if (active === 'laws') {
    body.append(
      h('p', { class: 'note', style: { marginBottom: '8px' } }, lawsNote(recent.laws.length)),
      pagedList(recent.laws, row, { pageSize: 30, className }));
  } else {
    body.append(loading('Loading every bill…'));
    data.billIndex().then((index) => body.replaceChildren(searchPanel(index, byId, c.key, search, copy))).catch((err) => {
      body.replaceChildren(h('p', { class: 'empty' }, `Could not load the bill index: ${err.message}`));
    });
  }

  return h('div', null,
    h('div', { class: 'page-head' },
      h('div', null,
        h('div', { class: 'eyebrow' }, `${copy.eyebrow} · ${meta.congressLabel}`),
        h('h1', null, 'Bills & ', h('em', null, 'resolutions')),
        h('p', { class: 'lede' }, `${num(meta.counts.measures)} ${copy.measures} introduced so far this Congress. Data comes from Congress.gov's bill-status records, refreshed several times a day.`))),
    views, body);
}

const foldedTexts = new WeakMap(); // a bill index -> each row's [title, sponsor], folded (foldText) for matching

/** Each row's title and sponsor name in lower case without accents ("Velázquez" -> "velazquez"), worked out once per index. */
function foldedFor(index) {
  let texts = foldedTexts.get(index);
  if (!texts) {
    texts = index.map((b) => [foldText(b.title), foldText(b.spn)]);
    foldedTexts.set(index, texts);
  }
  return texts;
}

/**
 * "1,194 measures found · 12 are Senate measures the House acted on": a chamber's index also holds the
 * other chamber's measures that this one acted on, which its own counts (the lede, the topic pages)
 * leave out, so the line says how many of the results those are.
 */
function countText(list, key, copy) {
  const found = `${plural(list.length, 'measure')} found`;
  const other = list.reduce((n, b) => n + (chamberOfBill(b.id) !== key ? 1 : 0), 0);
  if (!other) return found;
  const { one, many, actedOn } = copy.other;
  let which;
  if (other === list.length) which = other === 1 ? one : `all are ${many}`;
  else which = other === 1 ? `1 is ${one}` : `${num(other)} are ${many}`;
  return `${found} · ${which} ${actedOn}`;
}

function searchPanel(index, byId, key, search, copy) {
  const [fullText] = copy.placeholders;
  const input = h('input', { class: 'input', type: 'search', placeholder: fullText, 'aria-label': fullText, value: search.q });
  fitPlaceholder(input, copy.placeholders); // a phone-width box shows a shorter text; its name stays whole
  const topicPick = topicSelect(search.topic, (t) => { search.topic = t; search.area = ''; fillAreas(); draw(); },
    { counts: countBy(index, 'tp'), chamber: key });
  // Policy areas are the finer-grained official categories inside each topic.
  const areaSel = h('select', { class: 'select', 'aria-label': 'Policy area' });
  function fillAreas() {
    const allowed = search.topic ? new Set(topicList(key).find((t) => t.id === search.topic)?.areas || []) : null;
    const areas = [...new Set(index.map((b) => b.pa).filter((a) => a && (!allowed || allowed.has(a))))].sort();
    areaSel.replaceChildren(h('option', { value: '' }, search.topic ? 'All policy areas in this topic' : 'All policy areas'),
      ...areas.map((a) => h('option', { value: a }, a)));
    areaSel.value = search.area;
    areaSel.hidden = search.topic && areas.length < 2;
  }
  fillAreas();
  const statusSel = h('select', { class: 'select', 'aria-label': 'Status' },
    h('option', { value: '' }, 'Any status'), Object.entries(STATUS).map(([k, v]) => h('option', { value: k }, v.label)));
  statusSel.value = search.status;
  const partyBox = h('div');
  const count = h('p', { class: 'result-count', role: 'status' }); // read out politely when the count changes
  const results = h('div');

  function draw() {
    // A pressed chip is rebuilt: keepFocus puts focus back on it.
    keepFocus(partyBox, () => partyBox.replaceChildren(chipGroup([['all', 'Any sponsor'], ['D', PARTY_PLURAL.D], ['R', PARTY_PLURAL.R], ['I', PARTY_PLURAL.I]],
      search.party, (p) => { search.party = p; draw(); }, 'Sponsor party')));
    const q = foldText(search.q.trim()); // "velazquez" finds Velázquez, "lujan" Luján
    const texts = q ? foldedFor(index) : null;
    const isNumber = typedNumber(q); // "S. 5", "s5", "H.R. 1": the bill with that number, in any spacing
    const exact = (b) => isNumber(b.label);
    let list = index.filter((b, i) => (!search.topic || b.tp === search.topic)
      && (!search.area || b.pa === search.area)
      && (!search.status || b.st === search.status)
      && (search.party === 'all' || b.spp === search.party)
      && (!q || texts[i][0].includes(q) || texts[i][1].includes(q) || exact(b)));
    // The bill whose number was typed comes first: titles mention other bills' numbers (House rules
    // name every bill they cover, so "H.R. 1" also matches dozens of rules).
    list = exactFirst(list, exact);
    setStatus(count, countText(list, key, copy));
    results.replaceChildren(pagedList(list, (b) => rowFor(b, byId, key), { pageSize: 30, empty: 'No bills match. Try fewer words.', className: listClass(key) }));
  }
  input.addEventListener('input', debounce(() => { search.q = input.value; draw(); }, 200));
  areaSel.addEventListener('change', () => { search.area = areaSel.value; draw(); });
  statusSel.addEventListener('change', () => { search.status = statusSel.value; draw(); });
  draw();
  return h('div', null,
    h('div', { class: 'toolbar' }, h('div', { class: 'grow' }, input), topicPick, areaSel, statusSel),
    h('div', { class: 'toolbar' }, partyBox),
    count, results);
}
