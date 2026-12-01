// One member of either chamber: who they are, how they vote (and how that changes over time), what
// they propose. Senators and representatives share every card; the House adds its seat ("CA-12"),
// non-voting members (delegates and the Resident Commissioner) and the Speaker's voting custom.

import { chamberData, membersById, votePositionIndex } from '../data.js';
import { CHAMBERS, seatLabel, seatName } from '../chambers.js';
import {
  h, avatar, partyTag, PARTY_NAME, PARTY_PLURAL, STATE_NAMES, PLACE_NAMES, CATEGORY, fmtDate, fmtMonth, num,
  pctText, plural, statTile, billRow, voteRow, pagedList, tabBar, chipGroup, debounce, memberHref, voteHref,
  senateClass, partyDot, partySegBar, topicSelect, topicLabel, countBy, voteTitle, resultBadge,
  positionBadge, seatTag, year, keepFocus, foldText, rowTitle, setStatus, revealInBar,
} from '../ui.js';
import { lineChart, columnChart, ideologyStrip, rankedBars, legend, tableView, sparkline } from '../charts.js';
import { KEY_REASON, explainVote, positionMeaning } from '../voteguide.js';
import { fitPlaceholder } from '../search.js';
import { termText } from './home.js';
import { typedNumber, exactFirst } from './bill.js';

const MIN_PARTY_LINE_VOTES = 3; // months with fewer party-line votes are left as gaps

function pct(a, b) {
  return b ? Math.round((1000 * a) / b) / 10 : null;
}

const capitalize = (text) => text[0].toUpperCase() + text.slice(1);

/** A topic's name inside a sentence: "health care", "Native American affairs", "other topics". */
function topicInSentence(id) {
  if (id === 'other') return 'other topics';
  const label = topicLabel(id);
  return /^Native American/.test(label) ? label : label.toLowerCase();
}

/** "Independent · caucuses with Democrats" (or Republicans); just the party name otherwise. */
function partyLine(m) {
  return PARTY_NAME[m.party] + (m.party === 'I' && (m.caucus === 'D' || m.caucus === 'R') ? ` · caucuses with ${PARTY_PLURAL[m.caucus]}` : '');
}

// A former member's office has closed: its phone, address, website and contact form no longer
// reach anyone (the data keeps the last ones on record; Waltz's points to the Clerk's home page).
const officeFacts = (m) => (m.current ? [m.phone ? `Phone ${m.phone}` : null, m.office] : []);
const officeLinks = (m) => (m.current ? [
  external('Official website', m.url, 'btn btn-primary'),
  external('Contact their office', m.contact),
] : []);

/** The address when it is a web address (http or https); anything else in the data (a typo such as
 *  "hhttps://", or another scheme) never becomes a link. */
const webUrl = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url.trim()) ? url : null);

/** Links to the member's other pages (Congress.gov, Wikipedia, social accounts), web addresses only. */
const profileLinks = (m) => h('div', { class: 'profile-links' }, Object.entries(m.links || {}).map(([label, url]) =>
  (webUrl(url) ? h('a', { href: url, target: '_blank', rel: 'noopener' }, label) : null)));

function senateHeader(m, meta) {
  const facts = [
    `${m.how === 'appointment' ? 'Appointed' : 'In the Senate since'} ${fmtDate(m.since)}`,
    m.current ? capitalize(termText(m)) : `Left office ${fmtDate(m.left)}`,
    ...officeFacts(m),
  ].filter(Boolean);
  const earlier = m.career.filter((c) => !(c.chamber === 'senate' && c.start <= m.since && (!c.end || c.end > m.since)));
  const rank = m.rank ? `${m.rank[0].toUpperCase()}${m.rank.slice(1)} senator` : null;
  return h('section', { class: `stage profile-stage tint-${m.party}` },
    m.current ? null : h('div', { class: 'banner' }, `${m.name} left the Senate on ${fmtDate(m.left)}. Their record below covers the time they served in this Congress.`),
    h('div', { class: 'profile-head' },
      avatar(m, 'xl'),
      h('div', null,
        h('div', { class: 'eyebrow' }, `U.S. Senator · ${STATE_NAMES[m.state]}`),
        h('h1', null, m.name),
        h('div', { class: 'profile-tags' },
          h('span', { class: 'party-chip' }, partyDot(m.party), partyLine(m)),
          rank ? h('span', { class: 'meta-chip' }, rank) : null,
          m.cls ? h('span', { class: 'meta-chip' }, senateClass(m.cls)) : null),
        h('div', { class: 'facts' }, facts.map((f) => h('span', null, f))),
        earlier.length ? h('div', { class: 'facts' }, h('span', null, 'Earlier: ',
          earlier.map((c, i) => `${i ? '; ' : ''}${c.chamber === 'house' ? `U.S. House (${c.state} ${c.district ? `district ${c.district}` : 'at-large'})` : `U.S. Senate (${c.state})`} ${c.start.slice(0, 4)}–${c.end ? c.end.slice(0, 4) : 'now'}`).join(''))) : null,
        h('div', { class: 'profile-actions' },
          ...officeLinks(m),
          h('a', { class: 'btn', href: `#/senate/compare?a=${m.id}` }, 'Compare with another senator →')),
        profileLinks(m))),
    kpiRow(m, meta));
}

/** A button-style link that opens in a new tab; null when url is missing or not a web address. */
function external(label, url, cls = 'btn') {
  return webUrl(url) ? h('a', { class: cls, href: url, target: '_blank', rel: 'noopener' }, label, ' ↗') : null;
}

// ------------------------------------------------------------------ House header

const DAY_MS = 864e5;
const gapDays = (end, start) => (Date.parse(start) - Date.parse(end)) / DAY_MS;
const sameSeat = (a, b) => a.chamber === b.chamber && a.state === b.state && Number(a.district || 0) === Number(b.district || 0);

/**
 * A representative's career, split into the current run (spans of the current seat that follow one
 * another without a break, e.g. Kiley's Republican and then independent spans) and everything earlier
 * (back-to-back spans of one seat merged). change: the run's last party change, if any.
 */
function houseCareer(m) {
  const seat = { chamber: 'house', state: m.state, district: m.district };
  const spans = [...(m.career || [])].sort((a, b) => a.start.localeCompare(b.start));
  let i = spans.length - 1;
  while (i >= 0 && !sameSeat(spans[i], seat)) i--;
  const run = [];
  for (; i >= 0 && sameSeat(spans[i], seat) && (!run.length || gapDays(spans[i].end, run[0].start) <= 45); i--) run.unshift(spans[i]);
  const earlier = [];
  for (const c of spans) {
    if (run.includes(c)) continue;
    const last = earlier.at(-1);
    if (last && sameSeat(last, c) && last.end && gapDays(last.end, c.start) <= 45) earlier[earlier.length - 1] = { ...last, end: c.end };
    else earlier.push({ ...c });
  }
  let change = null;
  for (let k = 1; k < run.length; k++) if (run[k].party !== run[k - 1].party) change = run[k - 1];
  return { earlier, change };
}

const spanText = (c) => `${c.chamber === 'house' ? seatLabel({ state: c.state, district: c.district || 0 }) : `U.S. Senate (${c.state})`} ${c.start.slice(0, 4)}–${c.end ? c.end.slice(0, 4) : 'now'}`;

/** Who the roll calls a non-voting member can take part in are open to. */
const openToText = (m) => (m.role === 'Resident Commissioner' ? 'the Resident Commissioner' : 'delegates');

/**
 * What the House record needs to know beyond the member file: whether this is the Speaker (the
 * winner of the latest Speaker election, "Johnson (LA)"), how many roll calls were held while they
 * served this Congress (Voteview has no row for a vote the Speaker skips), and who holds a former
 * member's seat now.
 */
function houseContext(m, meta, votesData, members) {
  let speakerId = null;
  for (let k = votesData.votes.length - 1; k >= 0; k--) {
    const v = votesData.votes[k];
    if (v.cat !== 'speaker' && v.k !== 'speaker') continue;
    const won = /^(.+?)\s*\(([A-Z]{2})\)\s*$/.exec(v.r || '');
    if (won) {
      const last = won[1].trim().toLowerCase();
      speakerId = members.find((x) => x.current && x.state === won[2]
        && (x.last.toLowerCase() === last || x.name.toLowerCase().endsWith(` ${last}`)))?.id || null;
    }
    break;
  }
  const from = m.since > meta.congressStart ? m.since : meta.congressStart;
  const inOffice = votesData.votes.filter((v) => v.d >= from && (!m.left || v.d <= m.left));
  const held = inOffice.length;
  // Roll calls held while in office with no position on record. A few can be votes taken on the day a
  // member arrived or left, before or after they took part, so small gaps are not reported.
  const gap = m.voting === false ? 0 : held - m.stats.eligible;
  const seat = seatLabel(m);
  return {
    isSpeaker: m.id === speakerId,
    held,
    keyHeld: inOffice.filter((v) => v.key).length,
    unrecorded: gap >= 10 ? gap : 0,
    successor: m.current ? null : members.find((x) => x.current && seatLabel(x) === seat) || null,
    vacancy: m.current ? null : (meta.vacancies || []).find((v) => v.seat === seat) || null,
  };
}

function houseHeader(m, meta, ctx) {
  const { earlier, change } = houseCareer(m);
  const joined = m.since > meta.congressStart; // took office during this Congress
  const facts = [ // in time order: took office, a party change, then the term's end (or the day they left)
    joined ? `Took office ${fmtDate(m.since)}${m.how === 'special-election' ? ' after a special election' : ''}` : null,
    change ? `${PARTY_NAME[change.party]} until ${fmtDate(change.end)}` : null,
    m.current ? capitalize(termText(m)) : `Left office ${fmtDate(m.left)}`,
    ...officeFacts(m),
  ].filter(Boolean);
  const nonvoting = m.voting === false;
  const place = PLACE_NAMES[m.state] || m.state;
  const left = m.current ? null : [
    `${m.name} left the House on ${fmtDate(m.left)}. Their record below covers the time they served in this Congress.`,
    ctx.successor ? [' ', h('a', { href: memberHref(ctx.successor.id, 'house') }, ctx.successor.name),
      ` (${ctx.successor.party}) has held the seat since ${fmtDate(ctx.successor.since)}.`]
      : ctx.vacancy ? ` The seat has been vacant since ${ctx.vacancy.since && ctx.vacancy.since !== m.left ? fmtDate(ctx.vacancy.since) : 'then'}.` : null,
  ];
  return h('section', { class: `stage profile-stage tint-${m.party}` },
    left ? h('div', { class: 'banner' }, left) : null,
    h('div', { class: 'profile-head' },
      avatar(m, 'xl'),
      h('div', null,
        h('div', { class: 'eyebrow' }, nonvoting ? `${m.role} · ${place}` : `U.S. Representative · ${seatName(m)}`),
        h('h1', null, m.name),
        h('div', { class: 'profile-tags' },
          h('span', { class: 'party-chip' }, partyDot(m.party), partyLine(m)),
          seatTag(m),
          ctx.isSpeaker ? h('span', { class: 'meta-chip' }, 'Speaker of the House') : null,
          h('span', { class: 'meta-chip' }, m.current ? `In the House since ${year(m.since)}` : `In the House ${year(m.since)}–${year(m.left)}`),
          nonvoting ? h('span', { class: 'nonvoting', title: `${m.role}: votes only in the Committee of the Whole` }, 'Non-voting') : null),
        h('div', { class: 'facts' }, facts.map((f) => h('span', null, f))),
        earlier.length ? h('div', { class: 'facts' }, h('span', null, 'Earlier: ', earlier.map(spanText).join(' · '))) : null,
        h('div', { class: 'profile-actions' },
          ...officeLinks(m),
          h('a', { class: 'btn', href: `${CHAMBERS.house.base}/compare?a=${m.id}` }, 'Compare with another representative →'),
          STATE_NAMES[m.state] ? h('a', { class: 'btn', href: `${CHAMBERS.senate.base}/state/${m.state}` }, `Senators from ${STATE_NAMES[m.state]} →`) : null),
        profileLinks(m))),
    houseKpiRow(m, meta, ctx),
    houseKpiNote(m, ctx));
}

function houseKpiRow(m, meta, ctx) {
  const st = m.stats;
  const med = meta.medians;
  const months = m.monthly.map((x) => x.m);
  const spark = (fn, opts) => sparkline(m.monthly.map(fn), months, opts);
  const nonvoting = m.voting === false;
  const openTo = openToText(m);
  // Non-voting members get no comparison with the voting members' median (they vote on far fewer roll calls).
  const castSub = nonvoting ? `of ${num(st.eligible)} roll calls open to ${openTo}`
    : `of ${num(ctx.unrecorded ? ctx.held : st.eligible)} roll calls while in office`;
  const missedSub = nonvoting ? `${num(st.missed)} missed of the ${num(st.eligible)} they could vote on`
    : `${num(st.missed)} missed · House median ${pctText(med.missedPct)}`;
  return h('div', { class: 'kpis' },
    statTile('Votes cast', num(st.eligible - st.missed), castSub, { spark: spark((x) => x.e - x.mv) }),
    statTile('Missed votes', pctText(st.missedPct), missedSub, { spark: spark((x) => x.mv) }),
    statTile('Party unity', pctText(st.unity), unitySub(st, med),
      { spark: spark((x) => (x.uv >= MIN_PARTY_LINE_VOTES ? pct(x.uw, x.uv) : null), { kind: 'line', format: (v) => pctText(v) }) }),
    statTile('Bills & resolutions sponsored', num(st.sponsored), sponsoredSub(st, med),
      { spark: spark((x) => x.sp) }),
    statTile('Cosponsored', num(st.cosponsored), st.crossCosponsorPct === null ? 'none yet' : `${pctText(st.crossCosponsorPct, 0)} written by the other party`,
      { spark: spark((x) => x.co) }),
    statTile('Became law', num(st.enacted), `${num(st.passedHouse)} of their bills passed the House`));
}

// The tile lines both chambers share ("on 1 party-line vote", "1 bill · 1 resolution").
const unitySub = (st, med) => `on ${plural(st.partyLineVotes, 'party-line vote')} · median ${pctText(med.unity)}`;
const sponsoredSub = (st, med) => `${plural(st.sponsoredBills, 'bill')} · ${plural(st.sponsoredRes, 'resolution')} · median ${num(med.sponsored)}`;

/** Why a House record covers fewer roll calls than the House held: non-voting members, the Speaker. */
function houseKpiNote(m, ctx) {
  const st = m.stats;
  let text = null;
  if (m.voting === false) {
    const as = m.role === 'Resident Commissioner' ? 'As the Resident Commissioner' : 'As a delegate';
    text = `${as}, ${m.last} can vote only on amendments in the Committee of the Whole, so this record covers the ${num(st.eligible)} roll calls open to ${openToText(m)}. House medians count voting members only.`;
  } else if (ctx.unrecorded && ctx.isSpeaker) {
    text = `Under House rules the Speaker is not required to vote, and a vote the Speaker skips is not counted as missed. ${m.last} voted on ${num(st.eligible - st.missed)} of the ${num(ctx.held)} roll calls held while in office this Congress.`;
  } else if (ctx.unrecorded) {
    text = `No position is on record for ${m.last} on ${num(ctx.unrecorded)} of the ${num(ctx.held)} roll calls held while in office; they are not counted as missed.`;
  }
  return text ? h('p', { class: 'kpi-note' }, text) : null;
}

/** Each member's position on the votes flagged as key, newest first. */
function keyVoteRows(m, votesData, idx) {
  const rows = [];
  for (let k = votesData.votes.length - 1; k >= 0; k--) {
    const v = votesData.votes[k];
    const p = v.pos[idx];
    if (!v.key || !p || p === '.') continue;
    const majority = m.caucus === 'D' ? v.dm : m.caucus === 'R' ? v.rm : null;
    rows.push({ v, p, broke: (p === 'Y' || p === 'N') && Boolean(majority) && p !== majority });
  }
  return rows;
}

const KEY_KINDS = {
  senate: 'laws, budget fights, cabinet confirmations, close calls and war powers',
  house: 'laws, budget fights, close calls, war powers, censure and disapproval votes, failed rules and discharge petitions',
};

function keyVotesCard(m, votesData, idx, onShowAll, ctx) {
  const rows = keyVoteRows(m, votesData, idx);
  if (!rows.length) return null;
  const broke = rows.filter((r) => r.broke).length;
  // A House record with many roll calls and no position (the Speaker, who by custom rarely votes):
  // the key votes held while in office, then how many of them they voted on.
  const summary = ctx.house && ctx.unrecorded
    ? `${plural(ctx.keyHeld, 'key vote')} while in office: ${KEY_KINDS.house}. Voted on ${num(rows.filter((r) => r.p !== '-').length)} of them, ${broke ? `against most of their party on ${num(broke)}` : 'each time with their party'}.`
    : `${plural(rows.length, 'key vote')} while in office: ${KEY_KINDS[ctx.key]}. ${broke ? `Voted against most of their party on ${broke}.` : 'Voted with their party on all of them.'}`;
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'How they voted on key votes'),
        h('p', null, summary)),
      rows.length > 8 ? h('button', { class: 'btn', type: 'button', onclick: onShowAll }, `See all ${rows.length} →`) : null),
    h('div', { class: 'rows' }, rows.slice(0, 8).map(({ v, p, broke: crossed }) => {
      const bill = v.bill ? votesData.bills[v.bill] : null;
      return h('article', { class: 'row key-row' },
        h('div', { class: 'row-main' },
          rowTitle(voteHref(v.id), voteTitle(v, votesData.bills)),
          h('div', { class: 'row-meta' }, `${fmtDate(v.d)} · ${explainVote(v, bill).title} · `, resultBadge(v),
            ` · ★ ${v.key.map((k) => KEY_REASON[k] || k).join(', ')}`)),
        h('div', { class: 'row-side' },
          h('span', { class: 'meaning strong' }, positionMeaning(v, p, bill)),
          positionBadge(p),
          crossed ? h('span', { class: 'flag' }, 'Broke with party') : null));
    })));
}

function kpiRow(m, meta) {
  const st = m.stats;
  const med = meta.medians;
  const months = m.monthly.map((x) => x.m);
  const series = (fn) => m.monthly.map(fn);
  const spark = (fn, opts) => sparkline(series(fn), months, opts);
  return h('div', { class: 'kpis' },
    statTile('Votes cast', num(st.eligible - st.missed), `of ${num(st.eligible)} roll calls while in office`,
      { spark: spark((x) => x.e - x.mv) }),
    statTile('Missed votes', pctText(st.missedPct), `${num(st.missed)} missed · Senate median ${pctText(med.missedPct)}`,
      { spark: spark((x) => x.mv) }),
    statTile('Party unity', pctText(st.unity), unitySub(st, med),
      { spark: spark((x) => (x.uv >= MIN_PARTY_LINE_VOTES ? pct(x.uw, x.uv) : null), { kind: 'line', format: (v) => pctText(v) }) }),
    statTile('Bills & resolutions sponsored', num(st.sponsored), sponsoredSub(st, med),
      { spark: spark((x) => x.sp) }),
    statTile('Cosponsored', num(st.cosponsored), st.crossCosponsorPct === null ? 'none yet' : `${pctText(st.crossCosponsorPct, 0)} written by the other party`,
      { spark: spark((x) => x.co) }),
    statTile('Became law', num(st.enacted), `${num(st.passedSenate)} of their bills passed the Senate`));
}

// ------------------------------------------------------------------ jumps within the page

/** Scrolled jumps animate, unless the reader asks for reduced motion (a script's smooth scroll ignores the CSS reset). */
const scrollMotion = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

/** A section's heading, made a focus target (tabindex -1; views.css drops the focus ring there, as on <main>). */
function sectionHeading(section) {
  const heading = section.querySelector('h2');
  if (heading) heading.tabIndex = -1;
  return heading;
}

/**
 * Scrolls a section to the top and moves keyboard focus to its heading as the scroll starts, so the
 * next Tab continues in that section and a screen reader announces where the reader landed.
 */
function jumpTo(section) {
  sectionHeading(section)?.focus({ preventScroll: true });
  section.scrollIntoView({ behavior: scrollMotion(), block: 'start' });
}

let spy = null; // highlights the on-this-page button for the section being read

/** The "On this page" bar. On a phone it scrolls sideways, and a button that takes focus is shown whole. */
function pageNav(sections) {
  const nav = revealInBar(h('nav', { class: 'page-nav', 'aria-label': 'On this page' }, sections.map(([id, label, el]) =>
    h('button', { type: 'button', 'data-target': id, onclick: () => jumpTo(el) }, label))));
  spy?.disconnect();
  spy = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const b of nav.querySelectorAll('button')) {
        const here = b.dataset.target === entry.target.id;
        b.classList.toggle('active', here);
        if (here) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
      }
    }
  }, { rootMargin: '-30% 0px -65% 0px' });
  for (const [id, , el] of sections) {
    el.id = id;
    el.classList.add('anchor-section');
    sectionHeading(el);
    spy.observe(el);
  }
  return nav;
}

function standByTopic(m, onPick, ctx) {
  const caucus = m.caucus === 'D' || m.caucus === 'R' ? m.caucus : null;
  const other = caucus === 'R' ? 'D' : 'R';
  const rows = m.topics.filter((t) => t.pl > 0 || t.sp > 0 || t.co > 0);
  const ownName = m.party === 'I' ? `the ${caucus === 'R' ? 'Republican' : 'Democratic'} caucus` : PARTY_PLURAL[caucus];
  const sideText = (t) => {
    if (!caucus) return `${t.withD} with Democrats, ${t.withR} with Republicans`;
    const cross = caucus === 'D' ? t.withR : t.withD;
    return cross ? `${cross} of ${t.pl} with ${PARTY_PLURAL[other]}` : `All ${t.pl} with ${ownName}`;
  };
  const table = h('div', { class: 'table-wrap' }, h('table', { class: 'data stance-table' },
    h('thead', null, h('tr', null,
      h('th', null, 'Topic'),
      h('th', null, 'Side taken on party-line votes'),
      h('th', { class: 'num' }, 'Their bills'))),
    h('tbody', null, rows.map((t) => h('tr', { onclick: () => onPick(t.id), title: `Show ${m.name}'s ${topicLabel(t.id)} votes below` },
      h('td', null,
        h('button', { type: 'button', class: 'topic-btn' }, topicLabel(t.id)),
        h('div', { class: 'cell-sub' }, t.pl ? plural(t.pl, 'party-line vote')
          : t.votes ? `${plural(t.votes, 'vote')}, none party-line` : 'No roll-call votes')),
      h('td', null, t.pl
        ? h('div', { class: 'side-cell' }, partySegBar([t.withD, t.withR, 0], { thin: true }), h('span', null, sideText(t)))
        : h('span', { class: 'muted' }, '—')),
      h('td', { class: 'num' },
        h('div', null, `${num(t.sp)} sponsored`),
        h('div', { class: 'cell-sub' }, `${num(t.co)} cosponsored`)))))));
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Where they stand, topic by topic'),
      h('p', null, 'A summary written from the numbers on this page, then the detail for each topic.'))),
    h('div', { class: 'summary-lines' }, m.summary.map((line) => h('p', null, line))),
    rows.length ? h('div', { style: { marginTop: '14px' } },
      h('div', { class: 'toolbar', style: { justifyContent: 'space-between', marginBottom: '6px' } },
        legend([['bg-D', 'Sided with most Democrats'], ['bg-R', 'Sided with most Republicans']]),
        h('span', { class: 'note' }, 'Click a topic to see those votes in the full record')),
      table) : null,
    h('p', { class: 'note', style: { marginTop: '12px' } },
      `Why not simply "for" or "against" each topic? Bills on the same topic often pull in opposite directions: one expands a program, the next cuts it. So a Yea vote is not support for a subject. Instead this shows which side the ${ctx.chamber.noun} took when the two parties split, and what they choose to write and sign on to.`));
}

/**
 * What the share of missed votes is a share of. The House says so for non-voting members (the
 * roll calls open to them), the Speaker (skipped votes are not missed) and partial terms.
 */
function missedShareText(m, ctx, total) {
  const st = m.stats;
  const share = pctText(st.missedPct);
  if (!ctx.house) return `${share} of all votes this Congress`;
  if (m.voting === false) return `${share} of the ${num(st.eligible)} roll calls open to ${openToText(m)}`;
  if (ctx.unrecorded) {
    return ctx.isSpeaker ? `${share}: a vote the Speaker skips is not counted as missed` : `${share} of the ${num(st.eligible)} roll calls on their record`;
  }
  return st.eligible < total ? `${share} of the ${num(st.eligible)} roll calls while in office` : `${share} of all votes this Congress`;
}

function votingOverTime(m, meta, ctx, total) {
  const months = m.monthly.map((x) => x.m);
  const unity = m.monthly.map((x) => (x.uv >= MIN_PARTY_LINE_VOTES ? pct(x.uw, x.uv) : null));
  const caucus = m.caucus === 'R' ? 'R' : 'D';
  const caucusLine = meta.months.map((mo, i) => ({ mo, v: meta.caucusUnity[caucus][i] }));
  const caucusValues = months.map((mo) => caucusLine.find((c) => c.mo === mo)?.v ?? null);
  const shown = [...unity, ...caucusValues].filter((v) => v !== null);
  const yMin = shown.length ? Math.max(0, Math.min(80, Math.floor(Math.min(...shown) / 10) * 10)) : 50;
  const partyName = PARTY_PLURAL[caucus];

  const unityChart = lineChart({
    labels: months,
    series: [
      { name: `All ${partyName}`, values: caucusValues, stroke: 'stroke-context', fill: 'fill-context', cssVar: 'context' },
      { name: m.name, values: unity, stroke: `stroke-${m.party}`, fill: `fill-${m.party}`, cssVar: `party-${m.party}`, emphasis: true },
    ],
    yMin, yMax: 100,
    ariaLabel: `${m.name}'s party unity by month compared with all ${partyName}`,
    noteFor: (i) => `${plural(m.monthly[i].uv, 'party-line vote')} this month`,
  });

  const missed = m.monthly.map((x) => x.mv);
  const missedChart = columnChart({
    labels: months, values: missed, fill: `fill-${m.party}`,
    ariaLabel: `Votes missed per month by ${m.name}`,
    tipFor: (i) => [
      h('div', { class: 'tt-title' }, fmtMonth(months[i])),
      h('div', { class: 'tt-row' }, h('span', { class: 'v' }, num(missed[i])), h('span', { class: 'n' }, `missed of ${num(m.monthly[i].e)} votes`))],
  });

  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'How they vote, over time'),
        h('p', null, 'Party-line votes are roll calls where most Democrats and most Republicans took opposite sides.'))),
    h('div', { class: 'grid-2' },
      h('div', null,
        h('div', { class: 'chart-title' }, 'Party unity by month'),
        h('div', { class: 'chart-sub' }, `Share of party-line votes where ${m.name} sided with ${m.party === 'I' ? `the ${partyName}` : 'their party'}`),
        legend([[`bg-${m.party}`, m.name, 'line-key'], ['bg-context', `All ${partyName}`, 'line-key']]),
        unityChart,
        tableView(['Month', m.name, `All ${partyName}`, 'Party-line votes'],
          months.map((mo, i) => [fmtMonth(mo), pctText(unity[i]), pctText(caucusValues[i]), num(m.monthly[i].uv)]))),
      h('div', null,
        h('div', { class: 'chart-title' }, 'Votes missed per month'),
        h('div', { class: 'chart-sub' }, missedShareText(m, ctx, total)),
        missedChart,
        tableView(['Month', 'Missed', 'Roll calls'], months.map((mo, i) => [fmtMonth(mo), num(missed[i]), num(m.monthly[i].e)])))));
}

/**
 * The ideology strip's accessible name: what it shows, then this member's score and where it falls,
 * e.g. "…; Lateefah Simon: -0.60, more liberal than 98% of the other voting representatives". The
 * share is of the other members on the strip, rounded down so it never overstates; members with the
 * same score count on neither side. A former or non-voting member, added to the strip for reference,
 * is compared with the members it shows ("…than 52% of current senators").
 */
function stripLabel(m, points, house) {
  const base = `${house ? 'Every voting representative' : 'Every senator'} placed on a liberal-to-conservative scale based on their voting record`;
  if (m.ideo === null || m.ideo === undefined) return base;
  const score = `${m.name}: ${m.ideo.toFixed(2)}`;
  const others = points.filter((p) => p.id !== m.id);
  if (!others.length) return `${base}; ${score}`;
  const leftOf = others.filter((p) => p.x > m.ideo).length; // members this one is more liberal than
  const rightOf = others.filter((p) => p.x < m.ideo).length;
  const [side, n] = leftOf >= rightOf ? ['more liberal', leftOf] : ['more conservative', rightOf];
  const onStrip = m.current && (!house || m.voting !== false); // a former or non-voting member is added for reference
  const group = house ? `${onStrip ? 'the other ' : ''}voting representatives` : onStrip ? 'the other senators' : 'current senators';
  return `${base}; ${score}, ${side} than ${Math.floor((100 * n) / others.length)}% of ${group}`;
}

function whereTheyFit(m, members, ctx) {
  const { house, chamber } = ctx;
  const byId = new Map(members.map((x) => [x.id, x]));
  const hasScore = (x) => x.ideo !== null && x.ideo !== undefined;
  const place = (x) => (house ? x.seat : x.state);
  // House points carry the seat for the tooltip; the chart shows voting members only.
  const point = (x) => (house
    ? { id: x.id, name: x.name, party: x.party, state: x.state, seat: x.seat, x: x.ideo }
    : { id: x.id, name: x.name, party: x.party, state: x.state, x: x.ideo });
  const points = members.filter((x) => x.current && hasScore(x) && (!house || x.voting !== false)).map(point);
  // a former member (or, in the House, a non-voting member) still sees their own dot
  if (hasScore(m) && !points.some((p) => p.id === m.id)) points.push(point(m));

  const agreeList = (rows) => (rows.length ? h('div', { class: 'agree-list' }, rows.map((r) => {
    const o = byId.get(r.id);
    if (!o) return null;
    return h('div', { class: 'agree-item' },
      avatar(o, 'xs'),
      h('div', null,
        h('a', { href: memberHref(o.id, ctx.key) }, o.name), ' ', partyTag(o.party, place(o)),
        h('div', { class: 'meter', 'aria-hidden': 'true' }, h('span', { class: `bg-${o.party}`, style: { width: `${r.pct}%` } }))),
      h('span', { class: 'pct', title: `Agreed on ${r.pct}% of ${num(r.n)} shared votes` }, pctText(r.pct, 0)));
  })) : h('p', { class: 'empty' }, 'Not enough shared votes yet.'));

  const otherSide = m.caucus === 'R' ? PARTY_PLURAL.D : PARTY_PLURAL.R;
  const ownSide = m.caucus === 'R' ? PARTY_PLURAL.R : PARTY_PLURAL.D;
  const strip = ideologyStrip(points, m.id, house
    ? {
      onPick: (id) => { location.hash = memberHref(id, 'house'); },
      r: 3.2,
      ariaLabel: stripLabel(m, points, true),
      placeOf: (p) => p.seat,
    }
    : { onPick: (id) => { location.hash = memberHref(id, 'senate'); }, ariaLabel: stripLabel(m, points, false) });
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, `Where they fit in the ${chamber.label}`),
        h('p', null, house
          ? 'Ideology scores (DW-NOMINATE, from Voteview) place every voting representative on one scale using all of their roll-call votes.'
          : 'Ideology scores (DW-NOMINATE, from Voteview) place every senator on one scale using all of their roll-call votes.'))),
    !hasScore(m) ? h('p', { class: 'empty' }, 'Not enough votes yet for an ideology score.') :
      h('div', null,
        legend([['bg-D', 'Democrat'], ['bg-R', 'Republican'], ['bg-I', 'Independent']]),
        house ? h('div', { class: 'house-strip' }, strip) : strip,
        house ? h('p', { class: 'note strip-note' }, m.voting === false
          ? `Voting members only; ${m.last}’s own score is added for reference. It rests on amendment votes alone, the only votes open to ${m.role === 'Delegate' ? 'delegates' : 'the Resident Commissioner'}.`
          : 'Voting members only: the delegates and the Resident Commissioner, who vote only on amendments, are left out.') : null,
        tableView([chamber.Noun, 'Score'], [...points].sort((a, b) => a.x - b.x).map((p) => [`${p.name} (${p.party}-${place(p)})`, p.x.toFixed(3)]), 'View scores as table')),
    h('div', { class: 'grid-2-even', style: { marginTop: '18px' } },
      h('div', null,
        h('div', { class: 'chart-title' }, `Votes most often with ${otherSide}`),
        h('div', { class: 'chart-sub' }, 'Share of votes where both took the same side'),
        agreeList(m.agreement.cross)),
      h('div', null,
        h('div', { class: 'chart-title' }, 'Least in step with their own side'),
        h('div', { class: 'chart-sub' }, `Lowest agreement among ${chamber.nouns} who caucus with the ${ownSide}`),
        agreeList(m.agreement.ownLow))));
}

function legislationActivity(m) {
  const months = m.monthly.map((x) => x.m);
  const sp = m.monthly.map((x) => x.sp);
  const co = m.monthly.map((x) => x.co);
  const tip = (values, noun) => (i) => [
    h('div', { class: 'tt-title' }, fmtMonth(months[i])),
    h('div', { class: 'tt-row' }, h('span', { class: 'v' }, num(values[i])), h('span', { class: 'n' }, noun))];
  const areas = m.topics.filter((t) => t.sp > 0).sort((a, b) => b.sp - a.sp).slice(0, 8).map((t) => [topicLabel(t.id), t.sp]);
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'What they propose'),
        h('p', null, 'Bills and resolutions introduced (sponsored) or formally backed (cosponsored), by month.'))),
    h('div', { class: 'multiples' },
      h('div', null,
        h('div', { class: 'chart-title' }, 'Sponsored per month'),
        h('div', { class: 'chart-sub' }, `${num(m.stats.sponsored)} total`),
        columnChart({ labels: months, values: sp, fill: `fill-${m.party}`, ariaLabel: 'Measures sponsored per month', tipFor: tip(sp, 'sponsored') })),
      h('div', null,
        h('div', { class: 'chart-title' }, 'Cosponsored per month'),
        h('div', { class: 'chart-sub' }, `${num(m.stats.cosponsored)} total`),
        columnChart({ labels: months, values: co, fill: `fill-${m.party}`, ariaLabel: 'Measures cosponsored per month', tipFor: tip(co, 'cosponsored') })),
      h('div', null,
        h('div', { class: 'chart-title' }, 'Top topics they sponsor'),
        h('div', { class: 'chart-sub' }, 'Based on the policy area the Library of Congress assigns each bill'),
        areas.length ? rankedBars(areas, { fill: `bg-${m.party}` }) : h('p', { class: 'empty' }, 'No sponsored measures yet.'))),
    tableView(['Month', 'Sponsored', 'Cosponsored'], months.map((mo, i) => [fmtMonth(mo), num(sp[i]), num(co[i])])));
}

function committeesCard(m, ctx) {
  const none = ctx.house
    ? (ctx.isSpeaker ? 'None listed: by custom the Speaker does not serve on standing committees.'
      : m.current ? 'No committee assignments listed.' : 'Committee assignments are shown for current representatives only.')
    : (m.current ? 'No committee assignments listed yet.' : 'Committee assignments are shown for current senators only.');
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', null, 'Committees')),
    m.committees.length ? h('div', { class: 'committees' }, m.committees.map((c) => h('div', { class: 'committee' },
      h('div', null, h('span', { class: 'name' }, c.name), c.title ? h('span', { class: 'title' }, c.title) : null),
      c.subs.length ? h('div', { class: 'subs' }, `Subcommittees: ${c.subs.map((x) => (x.title ? `${x.name} (${x.title})` : x.name)).join('; ')}`) : null)))
      : h('p', { class: 'empty' }, none));
}

// ------------------------------------------------------------------ record tabs

// House rule titles name every measure the rule covers (up to 1,955 characters), so House record rows
// stop titles at three lines, as the House votes and legislation lists do (votes.css .vote-list-clamp
// and .bill-list-clamp). In both chambers a title over 240 characters also stops at three lines and
// goes in the link's tooltip (ui.js rowTitle, through voteRow and billRow). The vote and bill pages
// show it whole.

/** What the record's vote search box says, longest first: it shows the longest that fits (fitPlaceholder). */
const VOTE_SEARCH = {
  senate: ['Search votes (bill, nominee, words)', 'Search votes (bill, nominee)'],
  house: ['Search votes (bill, amendment)', 'Bill or amendment'],
};

function votesTab(m, votesData, idx, ctx) {
  const caucus = m.caucus;
  const rows = [];
  for (let k = votesData.votes.length - 1; k >= 0; k--) {
    const v = votesData.votes[k];
    const p = v.pos[idx];
    if (!p || p === '.') continue;
    const majority = caucus === 'D' ? v.dm : caucus === 'R' ? v.rm : null;
    rows.push({ v, p, broke: (p === 'Y' || p === 'N') && Boolean(majority) && p !== majority });
  }
  const state = { cat: 'all', show: 'all', q: '', topic: '' };
  const box = h('div');
  const listBox = h('div', { class: ctx.house ? 'vote-list-clamp' : null });
  const count = h('p', { class: 'result-count', role: 'status' }); // read out politely as the filters change
  const texts = VOTE_SEARCH[ctx.key] || VOTE_SEARCH.senate;
  const search = h('input', { class: 'input', type: 'search', placeholder: texts[0], 'aria-label': texts[0] });
  fitPlaceholder(search, texts);
  search.addEventListener('input', debounce(() => { state.q = foldText(search.value.trim()); draw(); }));
  // What the search looks through, as on the votes page: the description, question and document, the
  // amendment number ("H.Amdt. 15"), the bill's number ("H.R. 1") and title (and, for a House vote taken
  // before the Senate renamed the bill, the title the House voted on), and the topic's name. Accents are
  // folded, so "sanchez" finds "Sánchez".
  const searchText = new Map(rows.map(({ v }) => {
    const bill = votesData.bills[v.bill];
    return [v, foldText(`${v.desc || ''} ${v.q || ''} ${v.doc || ''} ${v.amdt || ''} ${bill?.label || ''} ${bill?.title || ''} ${v.vt || ''} ${v.tp ? topicLabel(v.tp) : ''}`)];
  }));
  const catBox = h('div');
  const showBox = h('div');
  const topicBox = h('div');
  const topicCounts = countBy(rows, (r) => r.v.tp);
  const cats = Object.keys(CATEGORY).filter((c) => rows.some((r) => r.v.cat === c));

  // Keyboard focus stays on the filter just used (its controls are rebuilt on every draw).
  const draw = () => keepFocus(box, render);
  function render() {
    topicBox.replaceChildren(topicSelect(state.topic, (t) => { state.topic = t; draw(); }, { counts: topicCounts, chamber: ctx.key }));
    catBox.replaceChildren(chipGroup([['all', 'All', rows.length], ...cats.map((c) => [c, CATEGORY[c], rows.filter((r) => r.v.cat === c).length])],
      state.cat, (c) => { state.cat = c; draw(); }, 'Vote type'));
    showBox.replaceChildren(chipGroup([
      ['all', 'Every vote'],
      ['key', '★ Key votes', rows.filter((r) => r.v.key).length],
      ['broke', 'Broke with party', rows.filter((r) => r.broke).length],
      ['missed', 'Missed', rows.filter((r) => r.p === '-').length]],
    state.show, (x) => { state.show = x; draw(); }, 'Show'));
    // A number typed in any spacing ("H.R. 1", "HR 1", "hr1", "H.Amdt. 15") also finds that measure's or
    // amendment's roll calls, and they come first, ahead of longer numbers and of rules that name it;
    // each part stays newest first.
    const isNumber = typedNumber(state.q);
    const exact = (r) => isNumber(votesData.bills[r.v.bill]?.label, r.v.amdt);
    const list = exactFirst(rows.filter((r) => (state.cat === 'all' || r.v.cat === state.cat)
      && (!state.topic || r.v.tp === state.topic)
      && (state.show === 'all' || (state.show === 'key' ? Boolean(r.v.key) : state.show === 'broke' ? r.broke : r.p === '-'))
      && (!state.q || searchText.get(r.v).includes(state.q) || exact(r))), exact);
    // an unchanged count is not written (and announced) again
    setStatus(count, `${plural(list.length, 'vote')}${state.topic ? ` on ${topicInSentence(state.topic)}` : ''}${state.show === 'broke' ? ' where they voted against most of their party' : ''}`);
    listBox.replaceChildren(pagedList(list, (r) => voteRow(r.v, votesData.bills, { position: r.p, flags: r.broke ? ['Broke with party'] : [] }),
      { empty: 'No votes match these filters.' }));
  }
  box.append(h('div', { class: 'toolbar' }, h('div', { class: 'grow' }, search), topicBox, showBox), h('div', { class: 'toolbar' }, catBox), count, listBox);
  draw();
  box.setTopic = (topic) => { state.topic = topic; state.cat = 'all'; state.show = 'all'; draw(); };
  box.setShow = (show) => { state.show = show; state.topic = ''; state.cat = 'all'; draw(); };
  // The record's tabs take this box off the page and later put it back. fitPlaceholder stops watching
  // the search box once it has left the page, so showTab calls this to watch it again.
  box.refit = () => fitPlaceholder(search, texts);
  return box;
}

// "Passed the Senate" (or House) counts what the "Became law" tile's line counts ("N of their bills
// passed the Senate", stats.passedSenate / passedHouse): bills and joint resolutions that passed the
// chamber, laws included. That is the pipeline's definition (pipeline/export.py: MAIN_TYPES with a
// status in ADVANCED), so the chip and the tile always agree. Simple and concurrent resolutions are
// agreed to rather than passed, so they get their own chip.
const ADVANCED = new Set(['passed_senate', 'passed_house', 'passed_both', 'to_president', 'law', 'vetoed']);
const LAW_TYPES = new Set(Object.values(CHAMBERS).flatMap((c) => c.mainTypes || [])); // s, sjres, hr, hjres
const canBecomeLaw = (b) => LAW_TYPES.has(/^[a-z]+/.exec(b.id)?.[0]);

/** Status chips for a member's sponsored or cosponsored measures: [key, label, test, tooltip]. */
function statusFilters(key) {
  const chamber = CHAMBERS[key] || CHAMBERS.senate;
  return [
    ['all', 'All'],
    ['law', 'Became law', (b) => b.st === 'law'],
    ['passed', `Passed the ${chamber.label}`, (b) => canBecomeLaw(b) && ADVANCED.has(b.st),
      `Bills and joint resolutions that passed the ${chamber.label}, including any that became law`],
    ['agreed', 'Agreed to', (b) => !canBecomeLaw(b) && (b.st === 'agreed_to' || ADVANCED.has(b.st)),
      `Simple and concurrent resolutions the ${chamber.label} agreed to`],
    ['reported', 'Out of committee', (b) => b.st === 'reported'],
    ['introduced', 'Introduced only', (b) => b.st === 'introduced'],
  ];
}

function billsTab(bills, byId, { cosponsored = false, key = 'senate' } = {}) {
  const filters = statusFilters(key);
  const house = key === 'house';
  const state = { status: 'all', q: '', topic: '' };
  const box = h('div');
  const listBox = h('div', { class: house ? 'bill-list-clamp' : null });
  const chipsBox = h('div');
  const topicBox = h('div');
  const topicCounts = countBy(bills, 'tp');
  const count = h('p', { class: 'result-count', role: 'status' }); // read out politely as the filters change
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search titles', 'aria-label': 'Search bills' });
  search.addEventListener('input', debounce(() => { state.q = foldText(search.value.trim()); draw(); }));
  const searchText = new Map(bills.map((b) => [b, foldText(`${b.label} ${b.title} ${b.pa || ''}`)]));
  const draw = () => keepFocus(box, render); // focus stays on the filter just used
  function render() {
    topicBox.replaceChildren(topicSelect(state.topic, (t) => { state.topic = t; draw(); }, { counts: topicCounts, chamber: key }));
    const opts = filters.map(([k, label, test]) => [k, label, test ? bills.filter(test).length : bills.length])
      .filter(([k, , n]) => k === 'all' || n > 0);
    const chips = chipGroup(opts, state.status, (x) => { state.status = x; draw(); }, 'Status');
    [...chips.children].forEach((chip, i) => { // tooltips: exactly what "Passed the …" and "Agreed to" count
      const tip = filters.find(([k]) => k === opts[i][0])?.[3];
      if (tip) chip.title = tip;
    });
    chipsBox.replaceChildren(chips);
    const test = filters.find(([k]) => k === state.status)?.[2];
    // The measure whose number was typed ("H.R. 1", "hr1") comes first, ahead of longer numbers that contain it.
    const isNumber = typedNumber(state.q);
    const exact = (b) => isNumber(b.label);
    const list = exactFirst(bills.filter((b) => (!test || test(b)) && (!state.topic || b.tp === state.topic)
      && (!state.q || searchText.get(b).includes(state.q) || exact(b))), exact);
    setStatus(count, plural(list.length, 'measure')); // an unchanged count is not announced again
    listBox.replaceChildren(pagedList(list, (b) => billRow(b, byId, {
      chamber: key,
      showSponsor: cosponsored,
      extraMeta: cosponsored ? `Cosponsored ${fmtDate(b.cd)}${b.orig ? ' (original cosponsor)' : ''}` : null,
    }), { empty: 'Nothing matches.' }));
  }
  box.append(h('div', { class: 'toolbar' }, h('div', { class: 'grow' }, search), topicBox), h('div', { class: 'toolbar' }, chipsBox), count, listBox);
  draw();
  return box;
}

// ------------------------------------------------------------------ page

/** The page for an id that is not on the chamber's list ("No senator with the ID X000000"). */
function memberNotFound(id, chamber, meta) {
  document.title = `${chamber.Noun} not found · Voting Tracker`;
  return h('div', { class: 'error-box' },
    h('h1', null, `No ${chamber.noun} with the ID ${id}`),
    h('p', { class: 'ink-2', style: { marginTop: '8px' } },
      `This tracker covers everyone who has served in the ${chamber.label} during the ${meta?.congressLabel || 'current Congress'}. `
      + 'The ID may be mistyped, or belong to someone who served in another Congress or chamber.'),
    h('p', { style: { marginTop: '8px' } }, h('a', { href: `${chamber.base}/${chamber.listPath}` }, `See all ${chamber.nouns} →`)));
}

export async function renderSenator(id, key = 'senate') {
  const chamber = CHAMBERS[key] || CHAMBERS.senate;
  const house = chamber.key === 'house';
  const data = chamberData(chamber.key);
  const loads = Promise.all([data.meta(), data.votes(), membersById(chamber.key), votePositionIndex(chamber.key), data.members()]);
  loads.catch(() => {}); // awaited below; a not-found page never needs it
  // Only the members on the chamber's list have a file, so an unknown id never requests a missing one.
  const listed = (await membersById(chamber.key)).has(id);
  const m = listed ? await data.member(id).catch((err) => { if (err.status === 404) return null; throw err; }) : null;
  if (!m) return memberNotFound(id, chamber, await data.meta().catch(() => null));
  const [meta, votesData, byId, posIndex, members] = await loads;
  document.title = `${m.name} (${m.party}-${house ? seatLabel(m) : m.state}) · Voting Tracker`;
  const idx = posIndex.get(id);
  const ctx = { key: chamber.key, house, chamber, ...(house ? houseContext(m, meta, votesData, members) : {}) };

  // The record's tabs (ARIA tabs pattern): the bar is built once and keeps its own selection and focus;
  // picking a tab only swaps what the tab panel shows. Each tab's content is built on first view and kept.
  const PANEL = 'record-panel';
  const TABS = [
    ['votes', 'Voting record', m.stats.eligible],
    ['sponsored', 'Sponsored', m.sponsored.length],
    ['cosponsored', 'Cosponsored', m.cosponsored.length],
  ];
  const tabBody = h('div', { role: 'tabpanel', id: PANEL });
  const built = {};
  function showTab(tab) {
    tabBody.setAttribute('aria-labelledby', `${PANEL}-tab-${tab}`);
    const kept = Boolean(built[tab]);
    if (!kept) {
      built[tab] = tab === 'votes' ? votesTab(m, votesData, idx, ctx)
        : tab === 'sponsored' ? billsTab(m.sponsored, byId, { key: ctx.key })
          : billsTab(m.cosponsored, byId, { cosponsored: true, key: ctx.key });
    }
    if (tabBody.firstChild !== built[tab]) {
      tabBody.replaceChildren(built[tab]);
      if (kept) built[tab].refit?.(); // back on the page: its search box fits its placeholder to its width again
    }
  }
  const bar = tabBar(TABS, 'votes', showTab, 'Record', { panelId: PANEL });
  showTab('votes');
  /** Opens a tab from code (the topic table, "See all"): the bar marks it, the panel shows it. */
  const openTab = (tab) => { bar.selectTab(tab); showTab(tab); };

  const recordCard = h('section', { class: 'card', id: 'record' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Full record'),
      h('p', null, 'Every roll-call vote and every bill, newest first. Filter by topic, or to votes against their party or missed votes.'))),
    h('div', null, bar), tabBody);
  const pickTopic = (topic) => { // from the topic table: show that topic's votes in the record
    openTab('votes');
    built.votes.setTopic(topic);
    jumpTo(recordCard);
  };
  const showKeyVotes = () => {
    openTab('votes');
    built.votes.setShow('key');
    jumpTo(recordCard);
  };

  const keyCard = keyVotesCard(m, votesData, idx, showKeyVotes, ctx);
  const standCard = standByTopic(m, pickTopic, ctx);
  const timeCard = votingOverTime(m, meta, ctx, votesData.votes.length);
  const fitRow = h('div', { class: 'grid-2' }, whereTheyFit(m, members, ctx), committeesCard(m, ctx));
  const proposeCard = legislationActivity(m);
  const nav = pageNav([
    keyCard ? ['key-votes', 'Key votes', keyCard] : null,
    ['where-they-stand', 'Where they stand', standCard],
    ['over-time', 'Over time', timeCard],
    [`in-the-${chamber.key}`, `In the ${chamber.label}`, fitRow],
    ['bills', 'Bills', proposeCard],
    ['record', 'Full record', recordCard],
  ].filter(Boolean));

  return h('div', null,
    h('div', { class: 'stack' },
      house ? houseHeader(m, meta, ctx) : senateHeader(m, meta),
      nav,
      keyCard,
      standCard,
      timeCard,
      fitRow,
      proposeCard,
      recordCard));
}
