// Quick search: members, House districts ("CA-12"), states, topics, a bill by number (e.g. "S. 5"),
// or full-text bill search. Arrow keys move through results, Enter opens one, Escape closes. "/"
// focuses it from anywhere. Matching ignores case and accents ("lujan" finds Luján).

import { h, avatar, memberHref, billHref, topicHref, topicList, foldText } from './ui.js';
import { CHAMBERS, STATE_NAMES, PLACE_NAMES, TERRITORY_NAMES, seatLabel, seatName } from './chambers.js';

const BILL_RE = /^(sconres|sjres|sres|s|hconres|hjres|hres|hr)(\d+)$/;
const BILL_LABEL = { s: 'S.', sres: 'S.Res.', sjres: 'S.J.Res.', sconres: 'S.Con.Res.', hr: 'H.R.', hres: 'H.Res.', hjres: 'H.J.Res.', hconres: 'H.Con.Res.' };

// House seats: "CA-12", "CA 12", "ca12", "AK-AL", "AK at large"; a bare "DC" (or PR, GU, VI, AS, MP);
// and a state name with a number: "California 12", "California's 12th district", "Alaska at large".
const DISTRICT_RE = /^([a-z]{2})[\s-]?(\d{1,2}|al|at[\s-]?large)$/i;
const NAMED_DISTRICT_RE = /^([a-z][a-z .]*?)(?:['’]s)?,?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+district)?$/i;
const NAMED_AT_LARGE_RE = /^([a-z][a-z .]*?),?\s+at[\s-]?large$/i;
const CODE_BY_NAME = Object.fromEntries(Object.entries(PLACE_NAMES).map(([code, name]) => [name.toLowerCase(), code]));

// What each chamber's box says, longest first. The box shows the longest one that fits its width
// (phones get a shorter one); its accessible name is always the first.
const PLACEHOLDERS = {
  senate: ['Search a senator, state, topic or bill', 'Search a senator, state or bill'],
  house: [
    'Search a representative, district (CA-12), state, topic or bill',
    'Search a name, district (CA-12) or bill',
    'Search a name or district (CA-12)',
    'Search a name, district or bill',
  ],
};

let textCtx = null; // one canvas context measures the placeholders of every box

/** Measures text in the input's own font (CSS pixels); null where canvas text is unavailable. */
function measurerFor(input) {
  textCtx ||= document.createElement('canvas').getContext('2d');
  if (!textCtx) return null;
  const cs = getComputedStyle(input);
  textCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  if ('letterSpacing' in textCtx) textCtx.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
  return (text) => textCtx.measureText(text).width;
}

/**
 * Shows, as the input's placeholder, the longest of texts (longest first) that fits its width, or
 * the last one when none does. It measures again whenever the input resizes and once the web font
 * has loaded, and stops once the input has left the page. The accessible name is left alone, so
 * give the input an aria-label (searchBox's is the full text). Fewer than two texts: no change.
 * Returns the input.
 */
export function fitPlaceholder(input, texts) {
  if (!texts || texts.length < 2 || typeof ResizeObserver !== 'function') return input;
  const fit = () => {
    if (!input.isConnected) return;
    const cs = getComputedStyle(input);
    // offsetWidth, not clientWidth: Edge reports an input's clientWidth without its padding. An empty
    // search box gives its placeholder all of this room (app.css hides the clear button until typing).
    const room = input.offsetWidth - ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth']
      .reduce((a, k) => a + (parseFloat(cs[k]) || 0), 0);
    const width = measurerFor(input);
    if (room <= 0 || !width) return; // not laid out yet, or no canvas text
    const text = texts.find((t) => width(t) <= room - 4) || texts[texts.length - 1];
    if (input.getAttribute('placeholder') !== text) input.setAttribute('placeholder', text);
    if (document.fonts?.status === 'loading') document.fonts.ready.then(fit); // again with the web font
  };
  let placed = false; // the observer also reports once before the box is on the page
  const observer = new ResizeObserver(() => {
    if (input.isConnected) { placed = true; fit(); } else if (placed) observer.disconnect();
  });
  observer.observe(input);
  document.fonts?.ready.then(fit);
  return input;
}

const ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';

/** What the House member list says about seats: who holds each one now, and which seats exist. */
function seatIndex(members) {
  const current = new Map(); // seat code -> current member
  const known = new Set(); // every seat code anyone held this Congress
  const maxDistrict = new Map(); // state -> highest district number seen
  const atLarge = new Set(); // states whose only seat is at large
  const count = new Map(); // place -> current members
  for (const m of members) {
    const code = seatLabel(m);
    known.add(code);
    if (m.current) {
      if (!current.has(code)) current.set(code, m);
      count.set(m.state, (count.get(m.state) || 0) + 1);
    }
    if (code.endsWith('-AL')) atLarge.add(m.state);
    const d = /-(\d+)$/.exec(code);
    if (d) maxDistrict.set(m.state, Math.max(maxDistrict.get(m.state) || 0, Number(d[1])));
  }
  return { current, known, maxDistrict, atLarge, count };
}

/** Seat code for what was typed ("ca 12" -> "CA-12", "ak1" -> "AK-AL", "dc" -> "DC"), or null. */
function parseSeat(raw, seats) {
  const text = raw.trim();
  let code = null;
  let n = null;
  const bare = /^[a-z]{2}$/i.test(text) ? text.toUpperCase() : null;
  if (bare && TERRITORY_NAMES[bare]) return { place: bare, code: bare };
  let m = DISTRICT_RE.exec(text);
  if (m) {
    code = m[1].toUpperCase();
    n = /^\d+$/.test(m[2]) ? Number(m[2]) : 0;
  } else if ((m = NAMED_AT_LARGE_RE.exec(text))) {
    code = CODE_BY_NAME[m[1].trim().toLowerCase()] || null;
    n = 0;
  } else if ((m = NAMED_DISTRICT_RE.exec(text))) {
    code = CODE_BY_NAME[m[1].trim().toLowerCase()] || null;
    n = Number(m[2]);
  }
  if (!code || !PLACE_NAMES[code]) return null;
  if (TERRITORY_NAMES[code]) return n <= 1 ? { place: code, code } : null;
  if (seats.atLarge.has(code)) return n <= 1 ? { place: code, code: `${code}-AL`, district: 0 } : null;
  if (n < 1 || n > (seats.maxDistrict.get(code) || 0)) return null;
  return { place: code, code: `${code}-${n}`, district: n };
}

let boxCount = 0; // each box names its options search-opt-<box>-<n>, so ids never repeat on a page
const COUNT_DELAY = 500; // ms: the spoken result count waits for a pause in typing

/**
 * The search box for a chamber's pages. members: that chamber's list file; congress: e.g. 119;
 * key: 'senate' | 'house'. Results link to pages in the same chamber.
 * placeholders: what the box may say, longest first (default: the chamber's own texts). It shows
 * the longest that fits (fitPlaceholder); its accessible name is always the first.
 * The input is an ARIA combobox: aria-activedescendant names the highlighted option, and a polite
 * status line (visually hidden) says how many results there are.
 */
export function searchBox(senators, congress, key = 'senate', { placeholders = null } = {}) {
  const chamber = CHAMBERS[key] || CHAMBERS.senate;
  const house = chamber.key === 'house';
  const texts = placeholders?.length ? placeholders : PLACEHOLDERS[chamber.key];
  const placeholder = texts[0];
  const input = h('input', {
    class: 'search-input', type: 'search', placeholder, autocomplete: 'off', spellcheck: 'false',
    role: 'combobox', 'aria-label': placeholder, 'aria-expanded': 'false', 'aria-controls': 'search-results', 'aria-autocomplete': 'list',
  });
  fitPlaceholder(input, texts);
  const icon = h('span', { class: 'search-icon', 'aria-hidden': 'true' });
  icon.innerHTML = ICON; // static markup, no data
  const results = h('div', { class: 'search-results', id: 'search-results', role: 'listbox', hidden: true });
  const status = h('div', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });
  const wrap = h('div', { class: 'search' }, icon, input, results, status);
  const optionId = `search-opt-${++boxCount}-`;
  const ordered = [...senators].sort((a, b) => Number(b.current) - Number(a.current) || a.last.localeCompare(b.last));
  const places = house ? PLACE_NAMES : STATE_NAMES;
  const seats = house ? seatIndex(senators) : null;
  // What a name search looks through, accents removed: name, last name, state code and place name.
  const haystack = new Map(ordered.map((s) => [s, foldText(`${s.name} ${s.last} ${s.state} ${places[s.state] || ''}`)]));
  let items = [];
  let active = -1;
  let countTimer = 0;

  function close() {
    results.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
    clearTimeout(countTimer);
    status.textContent = '';
  }

  function setActive(i) {
    items.forEach((el, k) => {
      el.classList.toggle('active', k === i);
      el.setAttribute('aria-selected', k === i ? 'true' : 'false');
    });
    active = i;
    if (i >= 0 && items[i]) {
      input.setAttribute('aria-activedescendant', items[i].id);
      items[i].scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  /** Says how many results there are, once typing pauses (only when the number changes). */
  function sayCount(n) {
    clearTimeout(countTimer);
    const text = `${n} ${n === 1 ? 'result' : 'results'}`;
    countTimer = setTimeout(() => { if (status.textContent !== text) status.textContent = text; }, COUNT_DELAY);
  }

  /** The member holding a typed seat, or the state page when that seat is vacant. */
  function seatResult(raw) {
    const seat = parseSeat(raw, seats);
    if (!seat) return null;
    const holder = seats.current.get(seat.code);
    if (holder) return { href: memberHref(holder.id, 'house'), person: holder, label: `${seat.code} · ${holder.name}`, sub: seatName(holder) };
    return {
      href: `${chamber.base}/state/${seat.place}`, glyph: seat.place, label: `${seat.code} · Vacant`,
      sub: seatName({ state: seat.place, seat: seat.code, district: seat.district ?? 0 }),
    };
  }

  function stateSub(abbr) {
    if (!house) return 'Both senators';
    if (TERRITORY_NAMES[abbr]) return abbr === 'PR' ? 'Resident Commissioner' : 'Delegate';
    const n = seats.count.get(abbr) || 0;
    return `${n} ${n === 1 ? chamber.noun : chamber.nouns}`;
  }

  function render() {
    const raw = input.value.trim();
    const q = raw.toLowerCase();
    const folded = foldText(raw); // "Velázquez" and "velazquez" match the same names
    if (!q) { close(); return; }
    const groups = [];
    const bill = BILL_RE.exec(q.replace(/[.\s]/g, ''));
    if (bill) {
      const label = `${BILL_LABEL[bill[1]]} ${Number(bill[2])}`;
      groups.push(['Bill', [{ href: billHref(`${bill[1]}${Number(bill[2])}-${congress}`, chamber.key), glyph: '§', label: `Open ${label}`, sub: `${congress}th Congress` }]]);
    }
    const seat = house ? seatResult(raw) : null;
    if (seat) groups.push(['District', [seat]]);
    const people = ordered.filter((s) => haystack.get(s).includes(folded)).slice(0, 6);
    if (people.length) {
      groups.push([chamber.Nouns, people.map((s) => ({ href: memberHref(s.id, chamber.key), person: s, label: s.name, sub: `${s.party}-${seatLabel(s)}${s.current ? '' : ' · former'}` }))]);
    }
    const states = Object.entries(places).filter(([abbr, name]) => foldText(name).startsWith(folded) || abbr.toLowerCase() === folded).slice(0, 3);
    if (states.length) {
      groups.push(['States', states.map(([abbr, name]) => ({ href: `${chamber.base}/state/${abbr}`, glyph: abbr, label: name, sub: stateSub(abbr) }))]);
    }
    const topics = topicList(chamber.key).filter((t) => foldText(t.label).includes(folded)).slice(0, 3);
    if (topics.length) groups.push(['Topics', topics.map((t) => ({ href: topicHref(t.id, chamber.key), glyph: '#', label: t.label, sub: 'Topic' }))]);
    groups.push(['Legislation', [{ href: `${chamber.base}/legislation/search?q=${encodeURIComponent(raw)}`, glyph: '¶', label: `Search every bill for “${raw}”`, sub: '' }]]);

    let n = 0;
    results.replaceChildren(...groups.flatMap(([title, list]) => [
      h('div', { class: 'search-group', role: 'presentation' }, title),
      ...list.map((it) => h('a', { class: 'search-item', role: 'option', id: `${optionId}${n++}`, href: it.href, onmousedown: (e) => e.preventDefault() },
        it.person ? avatar(it.person, 'xs') : h('span', { class: 'search-glyph', 'aria-hidden': 'true' }, it.glyph),
        h('span', null, it.label),
        it.sub ? h('span', { class: 'sub' }, it.sub) : null)),
    ]));
    items = [...results.querySelectorAll('.search-item')];
    items.forEach((el) => el.addEventListener('click', close));
    results.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    setActive(0);
    sayCount(items.length);
  }

  input.addEventListener('input', render);
  input.addEventListener('focus', () => { if (input.value.trim()) render(); });
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('keydown', (e) => {
    if (results.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(items.length - 1, active + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(0, active - 1)); }
    else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      const href = items[active].getAttribute('href');
      close();
      // Focus stays in the box until the page that opens takes it (app.js focuses a new page; a state
      // picked on the open overview focuses its panel's heading). Already there, nothing opens: focus
      // stays in the box with its list closed, as after a click on that result, except on a touch
      // screen, where letting go of the box closes the phone's keyboard.
      if (location.hash !== href) location.hash = href;
      else if (matchMedia('(pointer: coarse)').matches) input.blur();
    }
    else if (e.key === 'Escape') { close(); }
  });
  return wrap;
}
