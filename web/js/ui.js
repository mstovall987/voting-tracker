// Shared DOM + formatting helpers. Data is always inserted as text (h() appends text nodes,
// never innerHTML), so nothing in the data files can inject markup into the page.

import { KEY_REASON, explainVote, positionMeaning } from './voteguide.js';
import { CHAMBERS, chamberOfBill, chamberOfVote, seatLabel, seatName } from './chambers.js';

export { STATE_NAMES, PLACE_NAMES } from './chambers.js';

/** Settings for a chamber key ('senate' | 'house'); anything else means the Senate. */
const chamberOf = (key) => CHAMBERS[key] || CHAMBERS.senate;

const SVG_NS = 'http://www.w3.org/2000/svg';

function setAttrs(el, attrs) {
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') {
      el.setAttribute('class', Array.isArray(value) ? value.filter(Boolean).join(' ') : value);
    } else if (key === 'style' && typeof value === 'object') {
      for (const [prop, v] of Object.entries(value)) {
        if (prop.startsWith('--')) el.style.setProperty(prop, v);
        else el.style[prop] = v;
      }
    } else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2), value);
    } else {
      el.setAttribute(key, value === true ? '' : value);
    }
  }
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === '') continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** Create an HTML element: h('a', {href: '#'}, 'text', childNode, ...) */
export function h(tag, attrs = null, ...children) {
  const el = document.createElement(tag);
  if (attrs) setAttrs(el, attrs);
  append(el, children);
  return el;
}

/** Create an SVG element. */
export function s(tag, attrs = null, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) setAttrs(el, attrs);
  append(el, children);
  return el;
}

// ------------------------------------------------------------------ formatting

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-09-30' -> 'Sep 30, 2026' (parsed as a calendar date, so no time-zone shift). */
export function fmtDate(iso, { short = false } = {}) {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return iso;
  return short ? `${MONTHS[m - 1]} ${d}` : `${MONTHS[m - 1]} ${d}, ${y}`;
}

export function fmtMonth(ym, { short = false } = {}) {
  const [y, m] = ym.split('-').map(Number);
  return short ? MONTHS[m - 1] : `${MONTHS[m - 1]} ${y}`;
}

export const num = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('en-US'));
export const pctText = (p, digits = 1) => (p === null || p === undefined ? '—' : `${Number(p).toFixed(digits)}%`);
export const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

/** Text for matching a search: lower case, accents removed, so "sanchez" finds "Sánchez". */
export const foldText = (text) => String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function timeAgo(isoDateTime) {
  if (!isoDateTime) return 'never';
  const seconds = (Date.now() - new Date(isoDateTime).getTime()) / 1000;
  if (seconds < 90) return 'just now';
  const minutes = seconds / 60;
  if (minutes < 60) return `${Math.round(minutes)} minutes ago`;
  const hours = minutes / 60;
  if (hours < 36) return `${Math.round(hours)} hour${Math.round(hours) === 1 ? '' : 's'} ago`;
  return `${Math.round(hours / 24)} days ago`;
}

export const year = (iso) => (iso ? iso.slice(0, 4) : '');

// ------------------------------------------------------------------ vocabulary

export const PARTY_NAME = { D: 'Democrat', R: 'Republican', I: 'Independent' };
export const PARTY_PLURAL = { D: 'Democrats', R: 'Republicans', I: 'Independents' };
export const PARTY_ORDER = ['D', 'R', 'I'];

export const STATUS = {
  introduced: { label: 'Introduced', step: 0 },
  reported: { label: 'Out of committee', step: 1 },
  passed_senate: { label: 'Passed Senate', step: 2 },
  passed_house: { label: 'Passed House', step: 2 },
  passed_both: { label: 'Passed both chambers', step: 3 },
  to_president: { label: 'Sent to President', step: 4 },
  law: { label: 'Became law', step: 5 },
  vetoed: { label: 'Vetoed', step: 4 },
  agreed_to: { label: 'Agreed to', step: 5 },
  failed: { label: 'Failed', step: 2 },
};

export const CATEGORY = {
  passage: 'Final passage',
  nomination: 'Nomination',
  amendment: 'Amendment',
  cloture: 'Cloture',
  procedural: 'Procedural',
  impeachment: 'Impeachment',
  // House categories (chips only show for categories present in the list)
  suspension: 'Suspension',
  rule: 'Rule',
  speaker: 'Speaker election',
};

export const POSITION_LABEL = { Y: 'Yea', N: 'Nay', P: 'Present', '-': 'Not voting' };

const ROMAN = { 1: 'I', 2: 'II', 3: 'III' };
export const senateClass = (c) => (c ? `Class ${ROMAN[c] || c}` : '');

// ------------------------------------------------------------------ topics
// The topic lists come from the pipeline (each chamber's meta.json), so Python stays the single
// source of truth. Labels use one global list: the Senate's topics plus any House-only ids, in
// Senate order. Pickers and topic pages use the chamber's own list (the House has no nominations).

let TOPICS = [];
let TOPIC_BY_ID = new Map();
const CHAMBER_TOPICS = new Map(); // chamber key -> that chamber's list

function rebuildTopics() {
  const merged = [...(CHAMBER_TOPICS.get('senate') || [])];
  const seen = new Set(merged.map((t) => t.id));
  for (const [key, list] of CHAMBER_TOPICS) {
    if (key === 'senate') continue;
    for (const t of list) if (!seen.has(t.id)) { seen.add(t.id); merged.push(t); }
  }
  TOPICS = merged;
  TOPIC_BY_ID = new Map(TOPICS.map((t) => [t.id, t]));
}

/** The Senate's topic list (senate/meta.json topics). */
export function setTopics(list) {
  CHAMBER_TOPICS.set('senate', list || []);
  rebuildTopics();
}

/** One chamber's topic list (from its meta.json); setChamberTopics('senate', x) is setTopics(x). */
export function setChamberTopics(key, list) {
  if (key === 'senate') { setTopics(list); return; }
  CHAMBER_TOPICS.set(key, list || []);
  rebuildTopics();
}

/** A chamber's topics, in order. Until the House list loads, it is the Senate's without nominations. */
export function topicList(key = 'senate') {
  const own = CHAMBER_TOPICS.get(key);
  if (own) return own;
  const senateList = CHAMBER_TOPICS.get('senate') || [];
  return key === 'senate' || chamberOf(key).nominations ? senateList : senateList.filter((t) => t.id !== 'nominations');
}
export const topicLabel = (id) => TOPIC_BY_ID.get(id)?.label || 'Other';
export const topicHref = (id, key = 'senate') => `${chamberOf(key).base}/topic/${id}`;

export function topicTag(id, { link = true, title = null, chamber = 'senate' } = {}) {
  if (!id) return null;
  const attrs = { class: 'topic-tag', title };
  return link ? h('a', { ...attrs, href: topicHref(id, chamber) }, topicLabel(id)) : h('span', attrs, topicLabel(id));
}

/** <select> of a chamber's topics; counts (Map id -> n) limits the list to topics that have items. */
export function topicSelect(value, onChange, { counts = null, label = 'Topic', chamber = 'senate' } = {}) {
  const sel = h('select', { class: 'select', 'aria-label': label },
    h('option', { value: '' }, 'All topics'),
    topicList(chamber).filter((t) => !counts || counts.get(t.id))
      .map((t) => h('option', { value: t.id }, counts ? `${t.label} (${counts.get(t.id).toLocaleString('en-US')})` : t.label)));
  sel.value = value || '';
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

export function countBy(items, key) {
  const m = new Map();
  for (const item of items) {
    const k = typeof key === 'function' ? key(item) : item[key];
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}

// ------------------------------------------------------------------ small components

export function partyDot(party) {
  return h('span', { class: `dot party-${party || 'I'}`, 'aria-hidden': 'true' });
}

/** "D-NY" style tag; the letter always accompanies party color. */
export function partyTag(party, state) {
  return h('span', { class: 'party-tag', title: PARTY_NAME[party] || '' }, state ? `${party}-${state}` : party);
}

function initials(name) {
  const parts = (name || '').replace(/,.*$/, '').split(/\s+/).filter((p) => /^[A-Za-z]/.test(p));
  return ((parts[0]?.[0] || '') + (parts.at(-1)?.[0] || '')).toUpperCase();
}

const THUMB_SIZES = new Set(['xs', 'sm', 'md']);

/** Round photo with a party ring. Small sizes use m.thumb (the House's Clerk photo) when there is one,
 *  then m.photo; large sizes use m.photo, then m.thumb (some Bioguide originals are missing); then
 *  initials. Each takes over if the one before fails to load. */
export function avatar(senator, size = 'sm') {
  const wrap = h('span', { class: `avatar avatar-${size} ring-${senator.party}`, 'aria-hidden': 'true' });
  const sources = (THUMB_SIZES.has(size) ? [senator.thumb, senator.photo] : [senator.photo, senator.thumb]).filter(Boolean);
  if (sources.length) {
    const img = h('img', { src: sources[0], alt: '', loading: 'lazy', decoding: 'async' });
    let tried = 1;
    img.addEventListener('error', () => {
      if (tried < sources.length) { img.src = sources[tried++]; return; }
      img.remove();
      wrap.textContent = initials(senator.name);
    });
    wrap.append(img);
  } else {
    wrap.textContent = initials(senator.name);
  }
  return wrap;
}

/** Profile link for a member of either chamber: #/senate/senator/<id> or #/house/representative/<id>. */
export function memberHref(id, key = 'senate') {
  const c = chamberOf(key);
  return `${c.base}/${c.memberPath}/${id}`;
}

export function senatorHref(id) {
  return `#/senate/senator/${id}`;
}

/** Bill pages are chamber-neutral; key picks which chamber's section the page opens in. */
export const billHref = (id, key = 'senate') => `${chamberOf(key).base}/bill/${id}`;

/** A roll call opens in its own chamber, read from the id prefix ("s119-…" or "h119-…"). */
export const voteHref = (id) => `${chamberOf(chamberOfVote(id)).base}/vote/${id}`;

/** Avatar, name and "D-NY" / "D-CA-12" tag, linking to the member's profile. */
export function memberChip(m, key = 'senate') {
  return h('a', { class: 'chip-senator', href: memberHref(m.id, key) },
    avatar(m, 'xs'), h('span', null, m.name), partyTag(m.party, m.seat || m.state));
}

export function senatorChip(senator) {
  return memberChip(senator, 'senate');
}

/**
 * District badge for a House seat ("CA-12", "AK-AL", "DC") with a light party wash; the title
 * spells the seat out ("California’s 12th District"). Works on member rows and on meta.vacancies
 * entries (pass { vacant: true }, or any object without a party, for the dashed vacant style).
 * Pass { href } to make it a link. The letters carry the meaning; the wash is decoration.
 */
export function seatTag(m, { href = null, vacant = false } = {}) {
  const isVacant = vacant || !m?.party;
  const name = seatName(m);
  return h(href ? 'a' : 'span', {
    class: `seat-tag tint-${isVacant ? 'V' : m.party}`,
    href,
    title: isVacant ? `${name} (vacant)` : name,
  }, seatLabel(m));
}

export function statusPill(status, law) {
  const info = STATUS[status] || { label: status || 'Unknown' };
  return h('span', { class: `pill status-${status}`, title: law ? `Public law ${law}` : null },
    status === 'law' && law ? `${info.label} · ${law}` : info.label);
}

/** A headline number. Optional: spark (a sparkline node), count (a number to count up to on arrival). */
export function statTile(label, value, sub = null, { spark = null, count = null } = {}) {
  return h('div', { class: 'kpi' },
    h('div', { class: 'label' }, label),
    h('div', { class: 'value', 'data-count': count === null ? null : String(count) }, value),
    sub ? h('div', { class: 'sub' }, sub) : null,
    spark ? h('div', { class: 'kpi-spark' }, spark) : null);
}

/** Count [data-count] numbers up from zero (quickly), unless the reader prefers reduced motion. */
export function animateCounts(root, duration = 900) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const el of root.querySelectorAll('[data-count]')) {
    const target = Number(el.dataset.count);
    if (!Number.isFinite(target) || target < 10) continue;
    const start = performance.now();
    const tick = (t) => {
      const p = Math.min(1, (t - start) / duration);
      el.textContent = Math.round(target * (1 - (1 - p) ** 3)).toLocaleString('en-US');
      if (p < 1) requestAnimationFrame(tick);
    };
    el.textContent = '0';
    requestAnimationFrame(tick);
  }
}

/**
 * A slim Yea/Nay bar for a roll call: Yeas fill from the left and Nays from the right, each split by
 * party color, with a notch at the share needed to win. The breakdown is also in its label.
 * minSeats: the bar spans at least this many seats (the Senate's 100); the House passes 0, so its
 * bar spans the members voting and the notch sits at the share of them needed to win.
 */
export function tallyBar(v, { minSeats = 100 } = {}) {
  const parts = (k) => PARTY_ORDER.map((p) => [p, v.p?.[p]?.[k] || 0]).filter(([, c]) => c > 0);
  const yea = parts(0);
  const nay = parts(1);
  const sum = (xs) => xs.reduce((a, [, c]) => a + c, 0);
  const seats = Math.max(minSeats, sum(yea) + sum(nay), 1);
  const text = (xs) => xs.map(([p, c]) => `${c} ${c === 1 ? PARTY_NAME[p] : PARTY_PLURAL[p]}`).join(', ') || 'none';
  const mark = { '3/5': '60%', '2/3': '66.67%' }[v.req] || '50%';
  const side = (xs, cls) => h('span', { class: `tally-side ${cls}`, style: { width: `${(100 * sum(xs)) / seats}%` } },
    xs.map(([p, c]) => h('span', { class: `bg-${p}`, style: { flexGrow: String(c) } })));
  return h('span', {
    class: 'tally-bar', role: 'img', style: { '--mark': mark },
    'aria-label': `Yea ${sum(yea)}: ${text(yea)}. Nay ${sum(nay)}: ${text(nay)}.`,
    title: `Yea ${sum(yea)} (${text(yea)}) · Nay ${sum(nay)} (${text(nay)})`,
  }, side(yea, 'yea'), side(nay, 'nay'));
}

/** Thin segmented bar for a party split, e.g. cosponsors [D, R, I]. Text beside it carries numbers. */
export function partySegBar(counts, { thin = false } = {}) {
  const total = counts.reduce((a, b) => a + b, 0);
  const bar = h('div', { class: `seg-bar${thin ? ' thin' : ''}`, 'aria-hidden': 'true' });
  if (!total) return bar;
  counts.forEach((c, i) => {
    if (c > 0) bar.append(h('span', { class: `bg-${PARTY_ORDER[i]}`, style: { width: `${(100 * c) / total}%` } }));
  });
  return bar;
}

export function partyCountsText(counts) {
  return PARTY_ORDER.map((p, i) => (counts[i] ? `${counts[i]} ${p}` : null)).filter(Boolean).join(' · ');
}

export function loading(text = 'Loading…') {
  return h('div', { class: 'loading', role: 'status' }, text);
}

/** The page's own heading (an h1 styled as a card title, app.css .error-box h1) and what went wrong. */
export function errorBox(err) {
  return h('div', { class: 'error-box' },
    h('h1', null, 'Could not load this page'),
    h('p', { class: 'ink-2', style: { marginTop: '8px' } }, String(err?.message || err)),
    h('p', { class: 'ink-2', style: { marginTop: '8px' } },
      'If the data has not been built yet, run ', h('code', null, 'python -m pipeline update'),
      ' in the project folder, then reload.'));
}

/**
 * A list that renders `pageSize` items at a time with a "Show more" button. The press that shows the
 * last items hides the button; if it had focus, focus moves to the first new row's link first.
 */
export function pagedList(items, render, { pageSize = 40, empty = 'Nothing to show.', className = 'rows' } = {}) {
  const box = h('div', { class: 'paged' });
  if (!items.length) {
    box.append(h('p', { class: 'empty' }, empty));
    return box;
  }
  const list = h('div', { class: className });
  const more = h('button', { class: 'btn more', type: 'button' });
  let shown = 0;
  const next = () => {
    const first = list.children.length; // where this press's rows start
    const slice = items.slice(shown, shown + pageSize);
    list.append(...slice.map(render));
    shown += slice.length;
    more.textContent = `Show more (${num(items.length - shown)} remaining)`;
    if (shown >= items.length && document.activeElement === more) {
      const row = list.children[first];
      const link = row?.matches('a[href], button') ? row : row?.querySelector('a[href], button');
      if (!link) list.tabIndex = -1;
      (link || list).focus(); // scrolled into view as a Tab would
    }
    more.hidden = shown >= items.length;
  };
  more.addEventListener('click', next);
  box.append(list, more);
  next();
  return box;
}

/**
 * Tabs, following the ARIA tabs pattern: items = [[key, label, count?]]. The bar keeps its own
 * selection: a click, or Left/Right/Home/End (which also move focus), selects a tab in place and then
 * calls onSelect(key). Build the bar once and redraw only the panel; replacing the bar would drop the
 * focus it holds. Only the selected tab is in the Tab order. With panelId, each tab is linked to the
 * panel (aria-controls) and gets the id `${panelId}-tab-${key}`; the caller gives the panel
 * role="tabpanel", id panelId and aria-labelledby the selected tab's id. To switch tabs from code
 * (a "see all" link), call bar.selectTab(key): it marks the tab without calling onSelect. Views that
 * are pages of their own (a URL each) are not tabs: draw them as links with aria-current="page" on
 * class="tab".
 * On a narrow screen the bar scrolls sideways. A tab that takes keyboard focus, is clicked or is
 * selected from code is scrolled wholly into the bar, and so is the selected tab when the bar first
 * shows or changes width; only the bar moves, never the page (revealItem).
 */
export function tabBar(items, active, onSelect, label = 'Sections', { panelId = null } = {}) {
  const tabs = items.map(([key, text, count]) => h('button', {
    class: 'tab', role: 'tab', type: 'button', id: panelId ? `${panelId}-tab-${key}` : null, 'aria-controls': panelId,
  }, text, count !== undefined && count !== null ? h('span', { class: 'count' }, num(count)) : null));
  const bar = revealInBar(h('div', { class: 'tabs', role: 'tablist', 'aria-label': label }, tabs));
  let current = items.findIndex(([key]) => key === active);
  const mark = () => tabs.forEach((t, i) => {
    t.setAttribute('aria-selected', i === current ? 'true' : 'false');
    t.tabIndex = i === current || (current < 0 && i === 0) ? 0 : -1;
  });
  const choose = (i, focus) => {
    if (focus) tabs[i].focus();
    revealItem(bar, tabs[i]); // a clicked tab can be cut by the bar's edge (keyboard focus: revealInBar)
    if (i === current) return;
    current = i;
    mark();
    onSelect(items[i][0]);
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => choose(i, false));
    t.addEventListener('keydown', (e) => {
      const n = tabs.length;
      const to = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
      if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      choose(to, true);
    });
  });
  mark();
  bar.selectTab = (key) => {
    const i = items.findIndex(([k]) => k === key);
    if (i < 0) return;
    if (i !== current) {
      current = i;
      mark();
    }
    revealItem(bar, tabs[i]); // also when it was selected already but scrolled out of the bar
  };
  // The selected tab is scrolled whole into the bar when it first shows, and when its width changes.
  // Each time from the bar's start: revealing from where a passing narrower layout left it (a window
  // being resized) would keep the bar scrolled further than the tab needs.
  let placed = false; // the observer also reports once before the bar is on the page
  const sized = new ResizeObserver(() => {
    if (bar.isConnected) {
      placed = true;
      bar.scrollLeft = 0;
      revealItem(bar, tabs[current]);
    } else if (placed) sized.disconnect();
  });
  sized.observe(bar);
  return bar;
}

/** Filter chips (single select): options = [[value, label, count?]]. */
export function chipGroup(options, value, onChange, label) {
  const group = h('div', { class: 'chips', role: 'group', 'aria-label': label });
  for (const [val, text, count] of options) {
    group.append(h('button', {
      class: 'chip', type: 'button', 'aria-pressed': val === value ? 'true' : 'false',
      onclick: () => onChange(val),
    }, text, count !== undefined ? h('span', { class: 'count' }, num(count)) : null));
  }
  return group;
}

export function toggle(labelText, checked, onChange) {
  const input = h('input', { type: 'checkbox' });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'toggle' }, input, labelText);
}

export function debounce(fn, ms = 150) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/**
 * Runs render(), which rebuilds a filter's chips and selects, and then puts keyboard focus back on the
 * control that had it (the chip with the same label in the same group, or the select with that label).
 */
export function keepFocus(box, render) {
  const el = document.activeElement;
  if (!el || el === document.body || !box.contains(el)) { render(); return; }
  const group = el.closest('[role="group"]')?.getAttribute('aria-label');
  const label = el.tagName === 'BUTTON' ? el.firstChild?.textContent : el.getAttribute('aria-label');
  render();
  if (!box.contains(el)) {
    const match = group
      ? [...box.querySelectorAll(`[role="group"] button`)].find((b) => b.closest('[role="group"]').getAttribute('aria-label') === group && b.firstChild?.textContent === label)
      : [...box.querySelectorAll(el.tagName)].find((x) => x.getAttribute('aria-label') === label);
    match?.focus();
  }
}

/**
 * Sets a status line's text (role="status": a result count) only when it changes. Writing the same
 * text again replaces its text node, and a screen reader would announce the unchanged count again.
 */
export function setStatus(el, text) {
  const value = String(text); // compared as the text it shows: a number would never equal it
  if (el.textContent !== value) el.textContent = value;
}

const RING_ROOM = 4; // px: the focus outline (2px wide, 2px out) must not be cut by a bar's edge

/**
 * Scrolls a bar that scrolls sideways (overflow-x: auto) so that `item` and its focus ring show
 * whole. Only the bar moves, never the page. An item wider than the bar shows its start. A target
 * within the ring's room of either end goes to that end, so the first item leaves the bar at its very
 * start and the last at its very end, not a pixel or two short, unless the item's other side would then
 * lose its ring room (an item that only just fits the bar). It measures in the bar's own CSS pixels, so
 * an item in a card that is still settling into place (app.js's scroll reveal scales it) gets the same room.
 */
export function revealItem(bar, item) {
  const end = bar.scrollWidth - bar.clientWidth;
  if (!item || item === bar || end <= 1) return;
  const box = bar.getBoundingClientRect();
  const r = item.getBoundingClientRect();
  // Rects include an ancestor's transform (a card's scroll reveal: scale 0.985 for about a second) and
  // scrollLeft does not: k turns rect pixels into the bar's own (box-sizing is border-box). At rest the
  // two widths differ only by rounding (the computed one keeps 6 significant digits, and a rect at a
  // fractional zoom is single precision), by under 1e-5, so k is then exactly 1.
  const ratio = parseFloat(getComputedStyle(bar).width) / box.width || 1;
  const k = Math.abs(ratio - 1) < 1e-5 ? 1 : ratio;
  const start = (r.left - box.left) * k - bar.clientLeft; // the item's sides, from the bar's visible start
  const stop = (r.right - box.left) * k - bar.clientLeft;
  const left = RING_ROOM;
  const right = bar.clientWidth - RING_ROOM;
  const at = bar.scrollLeft;
  const wide = stop - start > right - left; // wider than the bar: its far side has no ring room anywhere
  // The browser rounds scrollLeft (to whole pixels at 1x): round each target towards more room, not less.
  if (start < left) {
    const to = Math.floor(at - (left - start));
    // Not `wide`: under a transform the sides carry float noise (about 1e-4 px), which can make an item that exactly
    // fits look wider, and snapping that one to 0 would cut its far ring. (In the right branch the same mistake is
    // harmless: an exact fit shown from its start keeps the same room on both sides.)
    bar.scrollLeft = to <= RING_ROOM && (stop - start > right - left + 1e-3 || stop + at <= right) ? 0 : to; // at 0 the item sits `at` px further right
  } else if (stop > right) {
    if (wide) bar.scrollLeft = Math.floor(at + (start - left)); // its start
    else {
      const to = Math.ceil(at + (stop - right));
      bar.scrollLeft = to >= end - RING_ROOM && start - (end - at) >= left ? end : to; // at the end, `end - at` px left
    }
  }
}

/**
 * Keeps keyboard focus visible in a bar that scrolls sideways (record tabs, legislation views, "On
 * this page"). Browsers scroll a focused element into view only when it is wholly hidden, so one cut
 * by the bar's edge stays cut; this reveals each item as it takes keyboard focus (:focus-visible).
 * Focus from a mouse press is left alone: scrolled between press and release, the item could leave
 * the pointer and the click be lost. What a click selects is the caller's to reveal. Returns the bar.
 */
export function revealInBar(bar) {
  bar.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) revealItem(bar, e.target); });
  return bar;
}

const PICK_KEY_WINDOW = 250; // ms: a 'change' this soon after a key press on the select came from the keyboard
const PICK_PAUSE = 900; // ms: a keyboard pick waits this long for the next key press before it commits

/**
 * Calls onCommit(value, via) once per pick on a <select> that acts at once (opens a page, a panel).
 * Arrow keys and type-ahead on a closed select fire 'change' at every step (Chromium on Windows), so a
 * keyboard pick commits after a pause (counted from the last key press, so typing a name finishes
 * first), on Enter, or when focus leaves the select; a pick from the open list (mouse, touch) commits
 * at once. The Enter that commits is consumed, so the browser does not also open the list (Enter with
 * no pick waiting opens it as usual). via = { how: 'pointer' | 'enter' | 'pause' | 'blur', to } where
 * `to` is the element focus moved to (blur only). Returns the select, which gains setPicked(value): it
 * shows a pick made elsewhere (on a map, from the address) and counts it as the last pick, without
 * reporting it.
 */
export function commitOnPick(sel, onCommit, { pause = PICK_PAUSE } = {}) {
  let keyAt = -Infinity;
  let timer = 0;
  let committed = sel.value;
  const commit = (how, to = null) => {
    clearTimeout(timer);
    timer = 0;
    if (!sel.isConnected || sel.value === committed) return;
    committed = sel.value;
    onCommit(sel.value, { how, to });
  };
  sel.addEventListener('keydown', (e) => {
    keyAt = performance.now();
    if (!timer) return;
    if (e.key === 'Enter') { // consumed: the browser would also open the select's list on it
      e.preventDefault();
      commit('enter');
      return;
    }
    clearTimeout(timer); // still typing or stepping: wait for the next pause
    timer = setTimeout(() => commit('pause'), pause);
  });
  sel.addEventListener('change', () => {
    if (performance.now() - keyAt > PICK_KEY_WINDOW) { commit('pointer'); return; }
    clearTimeout(timer);
    timer = setTimeout(() => commit('pause'), pause);
  });
  sel.addEventListener('blur', (e) => { if (timer) commit('blur', e.relatedTarget); });
  sel.setPicked = (value) => {
    clearTimeout(timer); // a keyboard pick still waiting for its pause gives way to this one
    timer = 0;
    sel.value = value;
    committed = sel.value;
  };
  return sel;
}

// ------------------------------------------------------------------ tooltip

const tip = () => document.getElementById('tooltip');

/** Shows the tooltip at the pointer. content: nodes or text, in lists nested to any depth (as h() takes). */
export function showTip(clientX, clientY, ...content) {
  const el = tip();
  el.replaceChildren(...content.flat(Infinity).filter(Boolean));
  el.hidden = false;
  moveTip(clientX, clientY);
}

export function moveTip(clientX, clientY) {
  const el = tip();
  if (el.hidden) return;
  const pad = 14;
  const { width, height } = el.getBoundingClientRect();
  let x = clientX + pad;
  let y = clientY + pad;
  if (x + width > window.innerWidth - 8) x = clientX - width - pad;
  if (y + height > window.innerHeight - 8) y = clientY - height - pad;
  el.style.left = `${Math.max(8, x)}px`;
  el.style.top = `${Math.max(8, y)}px`;
}

export function hideTip() {
  tip().hidden = true;
}

// ------------------------------------------------------------------ bills & votes

/**
 * "Sponsor: <name> R-TX". members is the page chamber's id -> member map; a sponsor found there links
 * to their profile in that chamber. A sponsor from the other chamber (a House bill on a Senate page,
 * or the reverse) links to their profile in the bill's own chamber.
 */
export function sponsorLine(bill, members, key = 'senate') {
  if (!bill.spn) return null;
  const s = bill.sp && members?.get(bill.sp);
  const origin = chamberOfBill(bill.id);
  let name = bill.spn;
  if (s) name = h('a', { href: memberHref(s.id, key) }, s.name);
  else if (bill.sp && origin !== key) name = h('a', { href: memberHref(bill.sp, origin) }, bill.spn);
  return h('span', null, 'Sponsor: ', name, ' ', partyTag(bill.spp, bill.sps));
}

const LONG_TITLE = 240; // characters

/**
 * A row's title link, for every list that shows vote or bill titles (rows, compare, key votes). One
 * this long (a House rule names every measure it covers, up to 1,955 characters; a Senate en-bloc vote
 * names every nominee, up to 11,000) stops at three lines (votes.css .long-title) and keeps the whole
 * text in its tooltip; the vote or bill page shows all of it.
 */
export function rowTitle(href, ...content) {
  const link = h('a', { class: 'row-title', href }, ...content);
  if (link.textContent.length > LONG_TITLE) {
    link.classList.add('long-title');
    link.title = link.textContent;
  }
  return link;
}

export function billRow(bill, members, { chamber = 'senate', showSponsor = true, extraMeta = null } = {}) {
  const meta = [];
  if (showSponsor && bill.spn) meta.push(sponsorLine(bill, members, chamber));
  meta.push(`Introduced ${fmtDate(bill.intro)}`);
  if (bill.cc) meta.push(`${plural(bill.cc, 'cosponsor')} (${partyCountsText(bill.cp)})`);
  if (extraMeta) meta.push(extraMeta);
  if (bill.tp) meta.push(topicTag(bill.tp, { title: bill.pa ? `Policy area: ${bill.pa}` : null, chamber }));
  return h('article', { class: 'row bill-row' },
    h('div', { class: 'row-main' },
      rowTitle(billHref(bill.id, chamber), h('span', { class: 'bill-label' }, bill.label), ' ', bill.title),
      h('div', { class: 'row-meta' }, meta.flatMap((m, i) => (i ? [' · ', m] : [m]))),
      bill.lt ? h('div', { class: 'row-action' }, h('span', { class: 'muted' }, `Latest action ${fmtDate(bill.la)}: `), bill.lt) : null),
    h('div', { class: 'row-side' }, statusPill(bill.st, bill.law)));
}

const OUTCOME_RE = /(Not Agreed to|Agreed to|Rejected|Passed|Confirmed|Defeated|Not Sustained|Sustained|Not Well Taken|Well Taken|Failed|Not Invoked|Invoked|Overridden)\s*$/i;

export function shortResult(result) {
  const m = OUTCOME_RE.exec(result || '');
  return m ? m[1][0].toUpperCase() + m[1].slice(1) : result || '';
}

/**
 * Headline for a roll call: the nominee, the amendment, or the bill it concerns. A House vote taken
 * before the Senate rewrote the bill carries the title the House voted on (v.vt); it names the bill.
 */
export function voteTitle(v, bills) {
  const bill = v.bill ? bills?.[v.bill] : null;
  const billName = bill ? `${bill.label} — ${v.vt || bill.title}` : null;
  if (v.cat === 'nomination') return v.desc || v.doc;
  if (v.cat === 'amendment') {
    const target = bill ? bill.label : v.doc;
    // House amendment votes can lack a description: "Amendment to H.R. 1048", with no trailing colon.
    if (!target) return v.desc ? `Amendment: ${v.desc}` : 'Amendment';
    return v.desc ? `Amendment to ${target}: ${v.desc}` : `Amendment to ${target}`;
  }
  if (billName) return billName;
  return v.desc || v.doc || v.q;
}

export function resultBadge(v) {
  const icon = v.ok === 1 ? '✓ ' : v.ok === 0 ? '✕ ' : '';
  return h('span', { class: 'result' }, icon, shortResult(v.r), h('span', { class: 'tally' }, `${v.t[0]}–${v.t[1]}`));
}

export function positionBadge(code) {
  return h('span', { class: `pos pos-${code}` }, POSITION_LABEL[code] || code);
}

export function partySplit(v) {
  return h('span', { class: 'party-split', 'aria-label': 'Yea–Nay by party' },
    PARTY_ORDER.filter((p) => v.p[p] && v.p[p][0] + v.p[p][1] + v.p[p][2] + v.p[p][3] > 0)
      .map((p) => h('span', null, partyDot(p), `${p} ${v.p[p][0]}–${v.p[p][1]}`)));
}

export function keyFlag(v) {
  if (!v.key) return null;
  return h('span', { class: 'flag key-flag', title: `Key vote: ${v.key.map((k) => KEY_REASON[k] || k).join(', ')}` },
    `★ ${KEY_REASON[v.key[0]] || 'Key vote'}`);
}

/** One roll call in a list; it links to (and is drawn for) its own chamber, read from the id. */
export function voteRow(v, bills, { position = null, flags = [] } = {}) {
  const bill = v.bill ? bills?.[v.bill] : null;
  const guide = explainVote(v, bill);
  const chamber = chamberOf(chamberOfVote(v.id));
  return h('article', { class: 'row vote-row' },
    h('div', { class: 'row-main' },
      rowTitle(voteHref(v.id), voteTitle(v, bills)),
      h('div', { class: 'row-meta' }, `${fmtDate(v.d)} · Roll call ${v.n} · `,
        h('span', { title: `Official question: ${v.q}` }, guide.title)),
      h('div', { class: 'row-viz' }, tallyBar(v, { minSeats: chamber.tallyMinSeats }),
        v.tp && v.tp !== 'nominations' ? topicTag(v.tp, { chamber: chamber.key }) : null)),
    h('div', { class: 'row-side' },
      resultBadge(v),
      position ? positionBadge(position) : null,
      position ? h('span', { class: 'meaning' }, positionMeaning(v, position, bill)) : null,
      keyFlag(v),
      flags.map((f) => h('span', { class: 'flag' }, f))));
}
