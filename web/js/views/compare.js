// Compare two members of one chamber: how often they vote together (overall and by topic), their key
// votes side by side, every vote where they split, and the bills they worked on together.

import { chamberData, membersById, votePositionIndex } from '../data.js';
import { CHAMBERS, seatName } from '../chambers.js';
import {
  h, avatar, partyTag, PARTY_NAME, STATE_NAMES, PLACE_NAMES, num, pctText, plural, fmtDate, year, billRow, voteTitle,
  resultBadge, positionBadge, pagedList, topicLabel, topicSelect, topicHref, countBy, memberHref, voteHref, toggle,
  commitOnPick, foldText, rowTitle,
} from '../ui.js';
import { KEY_REASON, explainVote, positionMeaning } from '../voteguide.js';

const isVote = (p) => p === 'Y' || p === 'N';
const MIN_SHARED = 25; // fewer shared Yea/Nay votes than this says little about how often two members agree
const baselines = new Map(); // chamber key -> typical same-party / cross-party agreement, when computed here

// The pickers keep keyboard focus across the re-render that a pick causes (app.js focuses <main>
// after every route): the control to focus again, by its aria-label ('swap' for the swap button).
let refocus = null;

/**
 * Opens a picker's choice, for every chamber's pickers, through ui.js commitOnPick: a keyboard pick
 * opens after a pause, on Enter or on leaving the picker; a pick from the open list opens at once.
 * The page that opens puts focus back on the control just used (restoreFocus); tabbing away opens
 * the pending pick and focus then goes where the reader was heading.
 */
function openOnPick(sel, value, label, onChange) {
  return commitOnPick(sel, (picked, { how, to }) => {
    refocus = how !== 'blur' ? label
      : to?.closest?.('.compare-pickers') ? (to.getAttribute('aria-label') || 'swap') : null;
    onChange(picked);
  });
}

/**
 * Senate picker: current senators, then those who left, by last name ("Name (D-NY)"). Typing on the
 * closed picker finds a first or last name or a state code (typeAhead).
 */
function picker(list, value, other, onChange, label) {
  const byLast = (x, y) => x.last.localeCompare(y.last) || x.name.localeCompare(y.name);
  const option = (s) => h('option', { value: s.id, disabled: s.id === other ? true : null }, `${s.name} (${s.party}-${s.state})`);
  const sel = h('select', { class: 'select', 'aria-label': label },
    h('option', { value: '' }, 'Choose a senator…'),
    h('optgroup', { label: 'Current senators' }, list.filter((s) => s.current).sort(byLast).map(option)),
    h('optgroup', { label: 'Left during this Congress' }, list.filter((s) => !s.current).sort(byLast).map(option)));
  sel.value = value || '';
  const byId = new Map(list.map((s) => [s.id, s]));
  return typeAhead(openOnPick(sel, value, label, onChange), (id) => [...typeAheadKeys(byId.get(id)), byId.get(id).state.toLowerCase()]);
}

const TYPE_AHEAD_RESET = 1000; // ms without a key press that starts a new type-ahead search, as in browsers

/** Text for type-ahead matching: folded (no accents, lower case), punctuation as spaces ("ca-11" -> "ca 11"). */
const typeAheadText = (text) => foldText(text).replace(/[^a-z0-9]+/g, ' ');

/**
 * What a member's option answers to in type-ahead: the name from each of its words on
 * ("nancy pelosi", "pelosi"), and a House seat ("ca 11", "ca11").
 */
function typeAheadKeys(x) {
  const words = typeAheadText(x.name).trim().split(' ');
  const seat = typeAheadText(x.seat || '').trim();
  return [...words.map((_, i) => words.slice(i).join(' ')), seat, seat.replace(' ', '')];
}

/**
 * Type-ahead on a closed picker, in both chambers. The browser's own matches only the start of an
 * option's text, so "pelosi" could not find "Nancy Pelosi (D) · CA-11" (nor "schumer" "Chuck Schumer
 * (D-NY)"); here the letters typed so far (accents ignored) select the next member whose first name,
 * last name or any later word, or seat ("ca-11") or state ("ny"), starts with them. Typing one letter again steps to the next member it matches, and Space opens the
 * list unless a search is under way, as in the browser's own. The pick fires 'change' like any
 * keyboard pick, so commitOnPick opens it after the pause, on Enter or on leaving the picker. Keys
 * typed in the open list are left to the browser. keysOf(id) gives an option's keys (typeAheadKeys).
 */
function typeAhead(sel, keysOf) {
  const options = [...sel.options];
  const keys = options.map((o) => (o.value ? keysOf(o.value) : null));
  let typed = '';
  let typedAt = -Infinity;
  sel.addEventListener('keydown', (e) => {
    if (e.key.length !== 1 || e.ctrlKey || e.altKey || e.metaKey) return;
    const now = performance.now();
    if (now - typedAt > TYPE_AHEAD_RESET) typed = '';
    typedAt = now;
    if (e.key === ' ' && !typed) return;
    e.preventDefault();
    typed += e.key;
    const q = typeAheadText(typed);
    const again = q.length > 1 && [...q].every((c) => c === q[0]); // "ppp": step through the p's
    const find = again ? q[0] : q;
    const from = Math.max(0, sel.selectedIndex) + (find.length === 1 ? 1 : 0);
    for (let k = 0; k < options.length; k++) {
      const i = (from + k) % options.length;
      if (!keys[i] || options[i].disabled || !keys[i].some((w) => w.startsWith(find))) continue;
      if (i !== sel.selectedIndex) {
        sel.selectedIndex = i;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return;
    }
  });
  return sel;
}

/**
 * House picker: one group per state or territory, members in district order, each option led by the
 * name ("Nancy Pelosi (D) · CA-11", "Eleanor Holmes Norton (D) · DC · non-voting"). Typing on the
 * closed picker finds a first or last name or a seat code (typeAhead).
 */
function housePicker(list, value, other, onChange, label) {
  const placeName = (x) => PLACE_NAMES[x.state] || x.state;
  const ordered = [...list].sort((x, y) => placeName(x).localeCompare(placeName(y))
    || (x.district || 0) - (y.district || 0) || Number(y.current) - Number(x.current) || x.last.localeCompare(y.last));
  const groups = new Map();
  for (const x of ordered) {
    if (!groups.has(x.state)) groups.set(x.state, []);
    groups.get(x.state).push(x);
  }
  const text = (x) => `${x.name} (${x.party}) · ${x.seat}${x.voting === false ? ' · non-voting' : ''}${x.current ? '' : ` · left ${year(x.left)}`}`;
  const sel = h('select', { class: 'select', 'aria-label': label },
    h('option', { value: '' }, 'Choose a representative…'),
    [...groups].map(([code, xs]) => h('optgroup', { label: PLACE_NAMES[code] || code },
      xs.map((x) => h('option', { value: x.id, disabled: x.id === other ? true : null }, text(x))))));
  sel.value = value || '';
  const byId = new Map(list.map((x) => [x.id, x]));
  // after openOnPick, so commitOnPick sees each key press before the pick it makes
  return typeAhead(openOnPick(sel, value, label, onChange), (id) => typeAheadKeys(byId.get(id)));
}

/**
 * Short names for the two members in column heads and rows: the last name, with the seat (House) or
 * state (Senate) when both have the same one ("Johnson (LA-4)", "Scott (FL)"), or the full name when
 * those match too ("Raúl M. Grijalva" and "Adelita S. Grijalva", both AZ-7).
 */
function shortNames(A, B, house) {
  if (foldText(A.last) !== foldText(B.last)) return [A.last, B.last];
  const place = (x) => (house ? x.seat : x.state);
  return place(A) !== place(B) ? [A, B].map((x) => `${x.last} (${place(x)})`) : [A.name, B.name];
}

/**
 * A short name as a column head. Table heads do not wrap, so a longer one ("Johnson (LA-4)", "Raúl M.
 * Grijalva") takes two lines, its last word on the second, and the table still fits a phone.
 */
function headName(name, member) {
  const cut = name === member.last ? -1 : name.lastIndexOf(' ');
  return cut > 0 ? [name.slice(0, cut), h('br'), name.slice(cut + 1)] : name;
}

/** Once the page is in place (app.js has focused <main>), puts focus back on the control just used. */
function restoreFocus(pickers, focusLabel) {
  if (!focusLabel) return;
  setTimeout(() => {
    if (!pickers.isConnected) return; // a newer page won
    const target = focusLabel === 'swap' ? pickers.querySelector('button')
      : [...pickers.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === focusLabel);
    target?.focus({ preventScroll: true });
  });
}

/**
 * Typical agreement between two current members of the same party, and of different parties (by
 * caucus, voting members only), as unrounded percentages. The pipeline writes it to meta
 * (agreementBaseline); computing it here is the fallback, once per chamber.
 */
function typicalAgreement(key, meta, votesData, members, posIndex) {
  const known = meta.agreementBaseline;
  if (known && Number.isFinite(known.same) && Number.isFinite(known.cross)) return known;
  if (baselines.has(key)) return baselines.get(key);
  const cur = members.filter((s) => s.current && s.voting !== false && (s.caucus === 'D' || s.caucus === 'R'));
  const codes = cur.map((s) => {
    const i = posIndex.get(s.id);
    return Uint8Array.from(votesData.votes, (v) => (v.pos[i] === 'Y' ? 1 : v.pos[i] === 'N' ? 2 : 0));
  });
  const same = [];
  const cross = [];
  for (let x = 0; x < cur.length; x++) {
    for (let y = x + 1; y < cur.length; y++) {
      let both = 0;
      let agree = 0;
      const cx = codes[x];
      const cy = codes[y];
      for (let k = 0; k < cx.length; k++) {
        if (cx[k] && cy[k]) {
          both++;
          if (cx[k] === cy[k]) agree++;
        }
      }
      if (both >= MIN_SHARED) (cur[x].caucus === cur[y].caucus ? same : cross).push((100 * agree) / both);
    }
  }
  const median = (arr) => (arr.length ? arr.sort((p, q) => p - q)[Math.floor(arr.length / 2)] : null);
  const result = { same: median(same), cross: median(cross) };
  baselines.set(key, result);
  return result;
}

function personCard(s, key) {
  const house = key === 'house';
  return h('a', { class: 'compare-person', href: memberHref(s.id, key) },
    avatar(s, 'md'),
    h('div', null,
      h('div', { class: 'name' }, s.name, ' ', partyTag(s.party, house ? s.seat : s.state)),
      h('div', { class: 'meta' }, `${PARTY_NAME[s.party]} · ${house ? seatName(s) : STATE_NAMES[s.state] || s.state}${s.current ? '' : ` · left ${fmtDate(s.left)}`}`)));
}

function meter(pct) {
  return h('div', { class: 'meter-row' },
    h('div', { class: 'agree-meter', 'aria-hidden': 'true' }, h('span', { style: { width: `${pct}%` } })),
    h('span', { class: 'pct' }, pctText(pct, 0)));
}

/**
 * Roll calls with both members' positions; names are the two column labels (shortNames). A title over
 * 240 characters (a rule naming every measure, an en-bloc vote naming every nominee) stops at three
 * lines, its whole text in the tooltip (rowTitle).
 */
function sideBySide(rows, [nameA, nameB], bills, { emptyText }) {
  return pagedList(rows, ({ v, pa, pb }) => {
    const bill = v.bill ? bills[v.bill] : null;
    const split = isVote(pa) && isVote(pb) && pa !== pb;
    const cell = (p) => h('div', { class: 'cmp-cell' }, positionBadge(p), h('span', { class: 'meaning' }, positionMeaning(v, p, bill)));
    return h('article', { class: `row cmp-row${split ? ' split' : ''}` },
      h('div', { class: 'row-main' },
        rowTitle(voteHref(v.id), voteTitle(v, bills)),
        h('div', { class: 'row-meta' }, `${fmtDate(v.d)} · ${explainVote(v, bill).title} · `, resultBadge(v),
          v.key ? ` · ★ ${v.key.map((k) => KEY_REASON[k] || k).join(', ')}` : '')),
      h('div', { class: 'cmp-sides' },
        h('div', null, h('div', { class: 'cmp-who' }, nameA), cell(pa)),
        h('div', null, h('div', { class: 'cmp-who' }, nameB), cell(pb))));
  }, { pageSize: 15, empty: emptyText });
}

async function suggestions(aId, byId, go, key) {
  const house = key === 'house';
  const m = await chamberData(key).member(aId);
  const A = byId.get(aId);
  const picks = [];
  if (house) {
    // One home-state colleague (a delegation can have 52): from the other party when there is one,
    // the nearest district number first.
    const mates = [...byId.values()].filter((s) => s.current && s.state === A.state && s.id !== aId);
    const otherSide = mates.filter((s) => s.caucus !== A.caucus);
    const pool = otherSide.length ? otherSide : mates;
    const gap = (s) => Math.abs((s.district || 0) - (A.district || 0));
    const near = pool.sort((x, y) => gap(x) - gap(y) || (x.district || 0) - (y.district || 0))[0];
    if (near) picks.push([near, otherSide.length ? 'Home-state colleague from the other party' : 'Home-state colleague']);
  } else {
    for (const s of byId.values()) {
      if (s.current && s.state === A.state && s.id !== aId) picks.push([s, `Home-state colleague`]);
    }
  }
  const add = (s, why) => { if (s && !(house && picks.some(([p]) => p.id === s.id))) picks.push([s, why]); };
  const ally = m.agreement.cross[0] && byId.get(m.agreement.cross[0].id);
  if (ally) add(ally, `Agrees with most often across the aisle (${pctText(m.agreement.cross[0].pct, 0)})`);
  const rival = m.agreement.ownLow[0] && byId.get(m.agreement.ownLow[0].id);
  if (rival) add(rival, `Least in step within their own side (${pctText(m.agreement.ownLow[0].pct, 0)})`);
  if (!picks.length) return null;
  const place = (s) => (house ? s.seat : s.state);
  return h('div', { class: 'stack', style: { marginTop: '14px' } },
    h('div', { class: 'chart-title' }, `Suggestions for ${A.name}`),
    h('div', { class: house ? 'rank-list cmp-suggest' : 'rank-list' }, picks.map(([s, why]) => h('div', { class: 'item' },
      h('button', { class: 'chip', type: 'button', onclick: () => go(aId, s.id) }, `Compare with ${s.name} (${s.party}-${place(s)})`),
      h('span', { class: 'muted' }, why)))));
}

/** House only: why a pair shares few votes (non-voting members) or too few to judge. names: shortNames. */
function houseCaveat(A, B, both, names) {
  const parts = [];
  const nonvoting = names.filter((_, i) => [A, B][i].voting === false);
  if (nonvoting.length) {
    parts.push(`${nonvoting.join(' and ')} ${nonvoting.length === 1 ? 'is a non-voting member who' : 'are non-voting members who'} can vote only on amendments in the Committee of the Whole, so only those votes can be shared.`);
  }
  if (both > 0 && both < MIN_SHARED) parts.push(`They share only ${plural(both, 'vote')} where both voted Yea or Nay, too few for a reliable comparison.`);
  return parts.length ? h('p', { class: 'note cmp-caveat' }, parts.join(' ')) : null;
}

export async function renderCompare(query = {}, key = 'senate') {
  const chamber = CHAMBERS[key] || CHAMBERS.senate;
  const house = chamber.key === 'house';
  const focusLabel = refocus; // the picker or button this page was opened from, if any
  refocus = null;
  const data = chamberData(chamber.key);
  const [members, votesData, byId, posIndex, meta] = await Promise.all([
    data.members(), data.votes(), membersById(chamber.key), votePositionIndex(chamber.key), data.meta(),
  ]);
  const a = byId.has(query.a) ? query.a : '';
  const b = byId.has(query.b) && query.b !== a ? query.b : '';
  const go = (na, nb) => {
    const params = new URLSearchParams();
    if (na) params.set('a', na);
    if (nb) params.set('b', nb);
    location.hash = `${chamber.base}/compare?${params}`;
  };
  const makePicker = house ? housePicker : picker;
  const pickers = h('div', { class: 'compare-pickers' },
    makePicker(members, a, b, (id) => go(id, b), `First ${chamber.noun}`),
    h('span', { class: 'vs' }, 'vs.'),
    makePicker(members, b, a, (id) => go(a, id), `Second ${chamber.noun}`),
    a && b ? h('button', { class: 'btn', type: 'button', onclick: () => { refocus = 'swap'; go(b, a); } }, '⇄ Swap') : null);
  const head = h('div', { class: 'page-head' },
    h('div', null,
      h('div', { class: 'eyebrow' }, `${house ? 'U.S. House' : 'U.S. Senate'} · ${meta.congressLabel}`),
      h('h1', null, 'Compare ', h('em', null, chamber.nouns)),
      h('p', { class: 'lede' }, `Pick any two ${chamber.nouns} to see how often they vote together, where they split, and the bills they have worked on together.`)));

  if (!a || !b) {
    document.title = `Compare ${chamber.nouns} · Voting Tracker`;
    // an ID in the link that is not on this chamber's list (mistyped, or from another Congress or chamber)
    const unknown = [...new Set([query.a, query.b].filter((x) => x && !byId.has(x)))];
    const card = h('section', { class: 'card' }, pickers,
      unknown.length ? h('p', { class: 'ink-2', style: { marginTop: '12px' } },
        `No ${chamber.noun} with the ID ${unknown.join(' or ')} has served in the ${meta.congressLabel}.`) : null,
      h('p', { class: 'muted', style: { marginTop: '12px' } }, a ? `Now choose a second ${chamber.noun}.` : `Choose two ${chamber.nouns} to compare.`));
    if (a) suggestions(a, byId, go, chamber.key).then((node) => node && card.append(node));
    restoreFocus(pickers, focusLabel);
    return h('div', null, head, card);
  }

  const A = byId.get(a);
  const B = byId.get(b);
  const [ma, mb] = await Promise.all([data.member(a), data.member(b)]);
  document.title = `${A.name} vs. ${B.name} · Voting Tracker`; // after the last wait, so app.js keeps it
  const ia = posIndex.get(a);
  const ib = posIndex.get(b);

  let both = 0;
  let same = 0;
  const topicTally = new Map();
  const splits = [];
  const keyRows = [];
  for (let k = votesData.votes.length - 1; k >= 0; k--) {
    const v = votesData.votes[k];
    const pa = v.pos[ia];
    const pb = v.pos[ib];
    if (v.key && pa && pa !== '.' && pb && pb !== '.') keyRows.push({ v, pa, pb });
    if (!isVote(pa) || !isVote(pb)) continue;
    both++;
    const t = topicTally.get(v.tp) || { n: 0, same: 0 };
    t.n++;
    if (pa === pb) {
      same++;
      t.same++;
    } else {
      splits.push({ v, pa, pb });
    }
    topicTally.set(v.tp, t);
  }
  const agree = both ? (100 * same) / both : null;
  const base = typicalAgreement(chamber.key, meta, votesData, members, posIndex);
  const names = shortNames(A, B, house);
  const [nameA, nameB] = names;
  // Two members who never served at the same time (one left before the other took office) share no
  // roll call: one sentence says so, in place of the agreement, key-vote and split cards.
  const leftFirst = both ? -1 : A.left && A.left < B.since ? 0 : B.left && B.left < A.since ? 1 : -1;
  const apart = leftFirst < 0 ? null
    : `${names[leftFirst]} left the ${chamber.label} on ${fmtDate([A, B][leftFirst].left)}, before ${names[1 - leftFirst]} took office, so they never voted on the same roll call.`;

  // ---- headline
  const hero = h('section', { class: 'card compare-hero' },
    personCard(A, chamber.key),
    h('div', { class: 'hero-center' },
      h('div', { class: 'hero-figure' }, agree === null ? '—' : pctText(agree, 0)),
      h('div', { class: 'hero-caption' }, both ? `voted the same way on ${num(same)} of ${num(both)} shared votes` : 'no votes in common')),
    personCard(B, chamber.key));
  const note = (text) => h('p', { class: 'note', style: house ? null : { marginTop: '-4px' } }, text);
  const context = apart ? note(apart) : both ? note(`For context, two ${chamber.nouns} of the same party typically agree ${pctText(base.same, 0)} of the time, and a Democrat and a Republican ${pctText(base.cross, 0)}. Counted on roll calls where both voted Yea or Nay.`) : null;
  const caveat = house && !apart ? houseCaveat(A, B, both, names) : null;
  const notes = house && (context || caveat) ? h('div', { class: 'cmp-notes' }, context, caveat) : context;

  // ---- numbers side by side
  const stat = (label, fa, fb) => h('tr', null, h('td', null, label), h('td', { class: 'num' }, fa), h('td', { class: 'num' }, fb));
  const statsCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', null, 'Side by side')),
    h('div', { class: 'table-wrap' }, h('table', { class: 'data static' },
      h('thead', null, h('tr', null, h('th', null, ''), h('th', { class: 'num' }, headName(nameA, A)), h('th', { class: 'num' }, headName(nameB, B)))),
      h('tbody', null,
        house ? stat('Roll calls on their record', num(A.stats.eligible), num(B.stats.eligible)) : null,
        stat('Votes missed', pctText(A.stats.missedPct), pctText(B.stats.missedPct)),
        stat('Party unity', pctText(A.stats.unity), pctText(B.stats.unity)),
        stat('Ideology score (−1 liberal, +1 conservative)', A.ideo?.toFixed(2) ?? '—', B.ideo?.toFixed(2) ?? '—'),
        stat('Bills & resolutions sponsored', num(A.stats.sponsored), num(B.stats.sponsored)),
        stat('Cosponsored', num(A.stats.cosponsored), num(B.stats.cosponsored)),
        stat('Became law', num(A.stats.enacted), num(B.stats.enacted)),
        stat('Their bills with a cosponsor from the other party', pctText(A.stats.bipartisanPct, 0), pctText(B.stats.bipartisanPct, 0))))));

  // ---- bills they worked on together
  const roleA = new Map();
  ma.sponsored.forEach((x) => roleA.set(x.id, 'sponsor'));
  ma.cosponsored.forEach((x) => { if (!roleA.has(x.id)) roleA.set(x.id, 'cosponsor'); });
  const together = [];
  const seen = new Set();
  for (const [x, role] of [...mb.sponsored.map((x) => [x, 'sponsor']), ...mb.cosponsored.map((x) => [x, 'cosponsor'])]) {
    if (!roleA.has(x.id) || seen.has(x.id)) continue;
    seen.add(x.id);
    together.push({ bill: x, ra: roleA.get(x.id), rb: role });
  }
  together.sort((p, q) => (q.bill.intro || '').localeCompare(p.bill.intro || ''));
  const wrote = together.filter((t) => t.ra === 'sponsor' || t.rb === 'sponsor').length;
  const billsCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Bills they worked on together'),
        h('p', null, together.length ? `${plural(together.length, 'bill or resolution', 'bills and resolutions')} both signed, ${num(wrote)} of them written by one of the two` : 'None so far this Congress.'))),
    together.length ? pagedList(together, (t) => billRow(t.bill, byId, { chamber: chamber.key, extraMeta: `${nameA}: ${t.ra} · ${nameB}: ${t.rb}` }), { pageSize: 10 }) : null);

  restoreFocus(pickers, focusLabel);
  if (apart) return h('div', { class: 'stack' }, head, h('section', { class: 'card' }, pickers), hero, notes, statsCard, billsCard);

  // ---- agreement by topic
  const topicRows = [...topicTally.entries()].filter(([, t]) => t.n >= 3).sort((x, y) => y[1].n - x[1].n);
  const topicsCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Agreement by topic'), h('p', null, 'Share of shared votes on each topic where they voted the same way'))),
    topicRows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'data static' },
      h('thead', null, h('tr', null, h('th', null, 'Topic'), h('th', { class: 'num' }, 'Shared votes'), h('th', null, 'Agreed'))),
      h('tbody', null, topicRows.map(([tp, t]) => h('tr', null,
        h('td', null, h('a', { href: topicHref(tp, chamber.key) }, topicLabel(tp))),
        h('td', { class: 'num' }, num(t.n)),
        h('td', null, meter((100 * t.same) / t.n)))))))
      : h('p', { class: 'empty' }, 'Not enough shared votes yet.'));

  // ---- key votes side by side. In the House a key vote is on a member's record only when they could
  // vote on it ('.' also marks votes a non-voting member could not cast), so the House counts say so.
  const keySplitRows = keyRows.filter((r) => isVote(r.pa) && isVote(r.pb) && r.pa !== r.pb);
  const noKeyText = house && (A.voting === false || B.voting === false)
    ? 'Non-voting members can’t vote on key votes (final House votes), so there are none to compare.'
    : 'No key votes while both served.';
  const keyBox = h('div');
  const keyState = { splitOnly: false };
  const drawKey = () => keyBox.replaceChildren(sideBySide(keyState.splitOnly ? keySplitRows : keyRows, names, votesData.bills,
    { emptyText: keyState.splitOnly ? 'They voted the same way on every key vote.' : noKeyText }));
  drawKey();
  const keyCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, '★ Key votes, side by side'),
        h('p', null, `${plural(keyRows.length, 'key vote')} ${house ? 'on both their records' : 'while both served'}; they split on ${num(keySplitRows.length)}.`)),
      // a House pair with no key votes on both records (any pair with a non-voting member) has nothing to filter
      house && !keyRows.length ? null : toggle('Only where they split', false, (on) => { keyState.splitOnly = on; drawKey(); })),
    keyBox);

  // ---- every split
  const splitBox = h('div');
  const splitState = { topic: '' };
  const drawSplits = () => splitBox.replaceChildren(sideBySide(
    splits.filter((r) => !splitState.topic || r.v.tp === splitState.topic), names, votesData.bills,
    { emptyText: 'They never split on a vote with this filter.' }));
  drawSplits();
  const splitsCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Every vote where they split'), h('p', null, `${plural(splits.length, 'roll call')}, newest first`)),
      topicSelect('', (tp) => { splitState.topic = tp; drawSplits(); }, { counts: countBy(splits, (r) => r.v.tp), chamber: chamber.key })),
    splitBox);

  return h('div', { class: 'stack' },
    head,
    h('section', { class: 'card' }, pickers),
    hero,
    notes,
    h('div', { class: 'grid-2-even' }, statsCard, topicsCard),
    keyCard,
    splitsCard,
    billsCard);
}
