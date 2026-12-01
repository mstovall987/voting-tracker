// One bill or resolution: progress, summary, sponsor and cosponsors, each chamber's roll-call votes,
// every action. The page is the same in both chambers (#/senate/bill/… and #/house/bill/…): members
// link to their own chamber's profiles and votes to their own chamber's pages; the chamber in the
// address only decides which section of the site the links to other bills and lists stay in.

import { chamberData, membersById, billFileListed } from '../data.js';
import { CHAMBERS, chamberOfBill, chamberOfVote } from '../chambers.js';
import {
  h, partyTag, partyDot, fmtDate, num, plural, statusPill, partySegBar, partyCountsText, memberChip,
  memberHref, billHref, voteHref, resultBadge, keyFlag, rowTitle, PARTY_ORDER,
} from '../ui.js';
import { explainVote } from '../voteguide.js';

const CONGRESS_GOV = {
  s: 'senate-bill', sres: 'senate-resolution', sjres: 'senate-joint-resolution', sconres: 'senate-concurrent-resolution',
  hr: 'house-bill', hres: 'house-resolution', hjres: 'house-joint-resolution', hconres: 'house-concurrent-resolution',
};
const LABEL = { s: 'S.', sres: 'S.Res.', sjres: 'S.J.Res.', sconres: 'S.Con.Res.', hr: 'H.R.', hres: 'H.Res.', hjres: 'H.J.Res.', hconres: 'H.Con.Res.' };
const COSPONSORS_FOLD = 100; // longer cosponsor lists (only House bills have them) show the first ones, then a button
const COSPONSORS_FIRST = 50;

function parseId(id) {
  const m = /^([a-z]+)(\d+)-(\d+)$/.exec(id || '');
  return m ? { type: m[1], number: Number(m[2]), congress: Number(m[3]) } : null;
}

function ordinal(n) {
  const v = n % 100;
  return `${n}${v >= 11 && v <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
}

export function congressGovUrl(id) {
  const p = parseId(id);
  return p && CONGRESS_GOV[p.type] ? `https://www.congress.gov/bill/${ordinal(p.congress)}-congress/${CONGRESS_GOV[p.type]}/${p.number}` : null;
}

function labelFor(id) {
  const p = parseId(id);
  return p ? `${LABEL[p.type] || p.type.toUpperCase()} ${p.number}` : id;
}

// ------------------------------------------------------------------ House rules
// A rule ("Providing for consideration of the bill (H.R. 9576) …; providing for consideration of …")
// is titled with every measure it covers and can run to 1,955 characters, so the bill page and the
// vote page (vote.js) head it with a short line naming the measures instead, the full title folded below.

// "(H.R. 9576)", "(H.J. Res. 210)", "(S. 2)": the measures a rule sets the terms of debate for.
const BILL_REF = /\((H\.\s?R\.|H\.\s?J\.\s?Res\.|H\.\s?Res\.|H\.\s?Con\.\s?Res\.|S\.|S\.\s?J\.\s?Res\.|S\.\s?Con\.\s?Res\.)\s?(\d+)\)/g;
/** Titles up to this length are shown whole; longer rule titles get the short line. */
export const RULE_TITLE_MAX = 160;
const RULE_TITLE = /^providing for (the )?consideration/i;
const keepTogether = (label) => label.replace(/ /g, '\u00a0'); // "H.R. 9576" never breaks across lines

/**
 * The measures a rule's title names, for a short headline: "H.R. 9576, H.R. 10326 and H.J.Res. 210",
 * or the first three and "2 more" when there are over four (labels keep their spaces unbroken).
 * Null when the title names none.
 */
export function ruleMeasures(title) {
  const labels = [];
  for (const [, type, n] of String(title || '').matchAll(BILL_REF)) {
    const label = `${type.replace(/\s+/g, '')} ${n}`;
    if (!labels.includes(label)) labels.push(label);
  }
  if (!labels.length) return null;
  const shown = (labels.length > 4 ? [...labels.slice(0, 3), `${labels.length - 3} more`] : labels).map(keepTogether);
  return shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/** "Rule for H.R. 9576, H.R. 10326 and 3 more" for a rule whose title is too long to head its page; else null. */
function ruleHeadline(bill) {
  if (bill.title.length <= RULE_TITLE_MAX || !RULE_TITLE.test(bill.title)) return null;
  const measures = ruleMeasures(bill.title);
  return measures ? `Rule for ${measures}` : null;
}

/** The same words, ignoring quote styles, spacing and case (a title and official title that differ only in ’ and '). */
const sameWords = (a, b) => {
  const plain = (s) => String(s || '').replace(/[\u2018\u2019\u201a\u201b\u201c\u201d\u201e"']/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  return plain(a) === plain(b);
};

// ------------------------------------------------------------------ action text
// A few House actions in the bill files carry markup from the source records, e.g. "Petition No: 119-25.
// (<a href="https://clerk.house.gov/DischargePetition/2026072025">Discharge petition</a> text with
// signatures.)". Shown as text, the address runs off a phone screen; so links become real links (only
// to https pages on house.gov, senate.gov or congress.gov) and any other markup is dropped. (The
// latest-action lines in lists arrive as plain text: the pipeline strips the markup there.)

const MARKUP = /<a\s[^<>]*?\bhref="([^"<>]*)"[^<>]*>([^<]*)<\/a>|<\/?[a-z][a-z0-9]*(?:\s[^<>]*)?\/?>/gi;

function officialLink(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && /(^|\.)(house|senate|congress)\.gov$/.test(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * A web address from the data (the bill's Congress.gov page, its text, a CBO estimate), as given when
 * it is an absolute http(s) URL; otherwise null, and the page shows no link for it. An upstream typo
 * ("hhttps://…") or any other scheme never becomes a link.
 */
function webUrl(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const { protocol } = new URL(raw);
    return protocol === 'https:' || protocol === 'http:' ? raw : null;
  } catch {
    return null;
  }
}

/** Action text as children for h(): the text unchanged, or text and links when it carries markup. */
export function actionParts(text) {
  const t = String(text ?? '');
  if (!t.includes('<')) return t;
  const parts = [];
  let last = 0;
  for (const m of t.matchAll(MARKUP)) {
    parts.push(t.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] === undefined) continue; // other markup: dropped
    const href = officialLink(m[1]);
    parts.push(href ? h('a', { href, target: '_blank', rel: 'noopener' }, m[2]) : m[2]);
  }
  parts.push(t.slice(last));
  return parts;
}

// ------------------------------------------------------------------ number searches
// The votes and legislation searches, in both chambers, put the measure or amendment whose number was
// typed ("H.R. 1", "hr1", "HR 1", "H.Amdt. 15") first: ahead of longer numbers that contain it
// (H.R. 10, H.R. 100) and of titles that mention it (House rules name every bill they cover).

/** A bill or amendment number reduced for comparing: "H.R. 1", "hr1" and "HR 1" all give "hr1". */
const numberKey = (text) => String(text ?? '').toLowerCase().replace(/[.\s]/g, '');

/**
 * For the text typed in a search box: a test (...labels) -> true when one of those numbers ("H.R. 1",
 * "H.Amdt. 15"; empty ones never match) is the number typed, ignoring case, dots and spaces. It is
 * always false when nothing but dots and spaces was typed.
 */
export function typedNumber(query) {
  const key = numberKey(query);
  return (...labels) => Boolean(key) && labels.some((label) => numberKey(label) === key);
}

/** The list with the items that pass exact(item) moved to the front; each part keeps its order. */
export function exactFirst(list, exact) {
  const first = list.filter(exact);
  return first.length && first.length < list.length ? [...first, ...list.filter((item) => !exact(item))] : list;
}

// A joint resolution that proposes an amendment to the Constitution ("Proposing an amendment to the
// Constitution of the United States …", "A joint resolution proposing a balanced budget amendment to
// the Constitution …") never goes to the President: once two-thirds of each chamber pass it, it is
// sent to the states for ratification.
const AMENDMENT_TITLE = /^\W*(?:a joint resolution\s+)?proposing\s+(?:an?\s+)?(?:[\w'’-]+\s+){0,4}?amendments?\s+to\s+the\s+constitution\b/i;

/** Whether a measure is a joint resolution proposing a constitutional amendment (its title or official title says so). */
const proposesAmendment = (bill, type) => (type === 'hjres' || type === 'sjres')
  && [bill.title, bill.officialTitle].some((t) => AMENDMENT_TITLE.test(String(t || '')));

function stepper(bill) {
  const { type } = parseId(bill.id);
  const st = bill.stages || {};
  const senateFirst = type.startsWith('s');
  const pass = (chamber) => [chamber === 'senate' ? 'passed_senate' : 'passed_house', chamber === 'senate' ? 'Passed Senate' : 'Passed House'];
  const [first, second] = senateFirst ? [pass('senate'), pass('house')] : [pass('house'), pass('senate')];
  let steps;
  if (type === 'sres' || type === 'hres') {
    steps = [['introduced', 'Introduced'], ['reported', 'Committee / calendar'], [first[0], 'Agreed to']];
  } else if (type === 'sconres' || type === 'hconres') {
    steps = [['introduced', 'Introduced'], ['reported', 'Committee / calendar'], first, [second[0], `${second[1]} (agreed to)`]];
  } else if (proposesAmendment(bill, type)) {
    // Its last step is done once both chambers have passed it; the record has no date for it.
    steps = [['introduced', 'Introduced'], ['reported', 'Committee / calendar'], first, second, ['to_states', 'Sent to the states']];
  } else {
    steps = [['introduced', 'Introduced'], ['reported', 'Committee / calendar'], first, second, ['to_president', 'To the President'],
      st.vetoed && bill.st !== 'law' ? ['vetoed', 'Vetoed'] : ['law', 'Became law']];
  }
  const done = (key) => (key === 'to_states' ? Boolean(st.passed_house && st.passed_senate) : Boolean(st[key]));
  let reached = -1;
  steps.forEach(([key], i) => { if (done(key)) reached = i; });
  if (bill.st === 'law' || bill.st === 'agreed_to') reached = steps.length - 1;
  return h('div', { class: 'stepper', role: 'list', 'aria-label': 'Progress' }, steps.map(([key, label], i) => {
    const stop = (key === 'vetoed' && st.vetoed) || (bill.st === 'failed' && i === reached + 1);
    return h('div', { class: `step${i <= reached ? ' done' : ''}${stop ? ' stop' : ''}`, role: 'listitem' },
      stop && bill.st === 'failed' ? 'Failed' : label,
      st[key] ? h('span', { class: 'date' }, fmtDate(st[key])) : null);
  }));
}

function summaryBlock(bill) {
  if (!bill.summary) {
    return h('p', { class: 'muted' }, 'The Library of Congress has not published a summary yet. Summaries usually follow a bill by days to weeks.');
  }
  const paras = bill.summary.split('\n').filter(Boolean);
  const text = h('div', { class: 'summary-text' }, paras.map((p) => h('p', null, p)));
  if (bill.summary.length < 1400) return text;
  text.classList.add('clamped');
  const btn = h('button', { class: 'btn', type: 'button', style: { marginTop: '10px' } }, 'Show the full summary');
  btn.addEventListener('click', () => {
    text.classList.remove('clamped');
    // The button goes away: focus moves to the text it opened, so keyboard and screen-reader users
    // keep their place (the next Tab continues after the summary).
    text.tabIndex = -1;
    text.focus({ preventScroll: true });
    btn.remove();
  });
  return h('div', null, text, btn);
}

const loadMembers = (key) => membersById(key).catch(() => new Map()); // a chamber without data links nobody

/**
 * Finds a member in either chamber: the bill's own chamber first (its sponsor and cosponsors serve
 * there), then the other one, which is loaded only when someone is missing from the first.
 * Resolves to (id) -> { m, chamber } | null.
 */
async function memberFinder(bill, origin, originMembers) {
  const other = origin === 'senate' ? 'house' : 'senate';
  const maps = new Map([[origin, originMembers]]);
  const ids = [bill.sp, ...bill.cosponsors.map((c) => c.id)].filter(Boolean);
  if (ids.some((id) => !originMembers.has(id))) maps.set(other, await loadMembers(other));
  return (id) => {
    for (const [chamber, map] of maps) {
      const m = id ? map.get(id) : null;
      if (m) return { m, chamber };
    }
    return null;
  };
}

function cosponsorsBlock(bill, find) {
  const active = bill.cosponsors.filter((c) => !c.wd);
  const withdrawn = bill.cosponsors.filter((c) => c.wd);
  if (!bill.cosponsors.length) return h('p', { class: 'muted' }, 'No cosponsors.');
  const counts = PARTY_ORDER.map((p) => active.filter((c) => c.party === p).length);
  const person = (c) => {
    const found = find(c.id);
    return h('div', null,
      partyDot(c.party), ' ',
      found ? h('a', { href: memberHref(c.id, found.chamber) }, found.m.name) : c.name, ' ', partyTag(c.party, found?.m.seat || c.state),
      h('span', { class: 'muted' }, ` · ${fmtDate(c.d, { short: false })}${c.orig ? ' · original' : ''}${c.wd ? ` · withdrew ${fmtDate(c.wd)}` : ''}`));
  };
  // A very long list starts with the first cosponsors, in the order they signed on.
  const grid = h('div', { class: 'cosponsor-grid' }, (active.length > COSPONSORS_FOLD ? active.slice(0, COSPONSORS_FIRST) : active).map(person));
  let more = null;
  if (active.length > COSPONSORS_FOLD) {
    more = h('button', { class: 'btn cosponsors-more', type: 'button' }, `Show all ${num(active.length)} cosponsors`);
    more.addEventListener('click', () => {
      const rest = active.slice(COSPONSORS_FIRST).map(person);
      grid.append(...rest);
      more.remove();
      rest[0]?.querySelector('a')?.focus({ preventScroll: true }); // keyboard users continue where the list grew
    });
  }
  return h('div', null,
    h('p', { class: 'ink-2', style: { marginBottom: '8px' } }, `${plural(active.length, 'cosponsor')}: ${partyCountsText(counts)}`),
    h('div', { style: { maxWidth: '420px', marginBottom: '14px' } }, partySegBar(counts)),
    grid, more,
    withdrawn.length ? h('div', { style: { marginTop: '12px' } }, h('div', { class: 'chart-sub' }, 'Withdrew'), h('div', { class: 'cosponsor-grid' }, withdrawn.map(person))) : null);
}

function actionsBlock(bill, knownVotes) {
  const items = [...bill.actions].reverse();
  return h('ol', { class: 'timeline' }, items.map((a) => h('li', null,
    h('span', { class: 'd' }, fmtDate(a.d)),
    h('span', null,
      a.ch ? h('span', { class: 'ch' }, a.ch) : null,
      actionParts(a.t),
      a.v && knownVotes.has(a.v)
        ? [' ', h('a', { href: voteHref(a.v) }, chamberOfVote(a.v) === 'house' ? 'See how each member voted →' : 'See how each senator voted →')]
        : null))));
}

const RELATED_TITLE_MAX = 160; // longer titles (House rules list every bill they cover) go on their own, clamped lines

/**
 * One related bill, a row of the card's list (class related-list, votes.css): "S. 149 — title
 * (Identical bill)" as one sentence that wraps inside the card, or for a very long title the label and
 * relationship, then the title below. Bills of this Congress (both chambers' types) open here; anything
 * older opens on Congress.gov.
 */
function relatedLink(r, key, congress) {
  const p = parseId(r.id);
  const internal = p && LABEL[p.type] && p.congress === congress;
  const link = h('a', internal ? { href: billHref(r.id, key) } : { href: congressGovUrl(r.id), target: '_blank', rel: 'noopener' }, labelFor(r.id));
  if (r.title && r.title.length > RELATED_TITLE_MAX) {
    return h('li', { class: 'related-long' },
      h('div', null, link, r.rel ? h('span', { class: 'muted' }, ` (${r.rel})`) : null),
      h('div', { class: 'related-title', title: r.title }, r.title));
  }
  return h('li', null,
    link,
    r.title ? ` — ${r.title}` : '',
    r.rel ? h('span', { class: 'muted' }, ` (${r.rel})`) : null);
}

/**
 * One chamber's roll calls on the bill, newest first; null when that chamber has none. A House vote
 * taken before the Senate amended the bill carries the title the House voted on (v.vt, set only when
 * it differs from the bill's title now), shown under the vote. An amendment's title can run to 500
 * characters: like any list row (ui.js rowTitle), it stops at three lines, the whole text in its
 * tooltip and on the vote's page.
 */
function votesCard(bill, chamber, votes) {
  if (!votes.length) return null;
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', null, `${CHAMBERS[chamber].label} roll-call votes`), h('p', null, 'Procedural, amendment and final votes on this measure.'))),
    h('div', { class: 'rows' }, [...votes].reverse().map((v) => h('article', { class: 'row' },
      h('div', { class: 'row-main' },
        rowTitle(voteHref(v.id),
          v.cat === 'amendment' ? (v.desc ? `Amendment: ${v.desc}` : 'Amendment') : explainVote(v, bill).title),
        h('div', { class: 'row-meta' }, `${fmtDate(v.d)} · ${v.q}${v.amdt ? ` · ${v.amdt}` : ''}`),
        v.vt ? h('div', { class: 'row-note' }, `Voted on as “${v.vt}”; the Senate later amended the bill.`) : null),
      h('div', { class: 'row-side' }, resultBadge(v), keyFlag(v))))));
}

/** A bill the tracker doesn't have: one from another Congress, or a number newer than the latest update. */
async function notFound(id, key) {
  const c = CHAMBERS[key];
  const p = parseId(id);
  const meta = await chamberData(key).meta().catch(() => null);
  const older = p && meta && p.congress !== meta.congress;
  const url = congressGovUrl(id);
  const label = labelFor(id);
  document.title = `${older ? `${label} (${ordinal(p.congress)} Congress)` : label} not found · Voting Tracker`;
  return h('div', { class: 'error-box' }, // its h1 is drawn at card-title size (app.css .error-box h1)
    h('h1', null, older ? `${label} is from the ${ordinal(p.congress)} Congress` : `${label} isn’t in this dataset yet`),
    h('p', { class: 'ink-2', style: { marginTop: '8px' } }, older
      ? `The tracker covers the ${meta.congressLabel}: every bill and resolution introduced in the Senate and the House.`
      : 'The tracker loads every bill and resolution introduced in the Senate and the House this Congress, so this one may be newer than the latest update.'),
    url ? h('p', { style: { marginTop: '8px' } }, h('a', { href: url, target: '_blank', rel: 'noopener' }, 'Open it on Congress.gov →')) : null,
    h('p', { style: { marginTop: '8px' } }, h('a', { href: `${c.base}/legislation` }, `Browse ${c.label} legislation →`)));
}

/** A bill page opened from a chamber's section ('senate' | 'house'). */
export async function renderBill(id, key = 'senate') {
  const chamber = CHAMBERS[key] ? key : 'senate';
  const origin = chamberOfBill(id);
  // A number past the last detail file (bills/shards.json doesn't list it) is not here: say so without
  // loading a member list. A real bill loads its file and the member list side by side.
  if ((await billFileListed(id)) === false) return notFound(id, chamber);
  const [bill, originMembers] = await Promise.all([
    chamberData(chamber).bill(id).catch((err) => { if (err.status === 404) return null; throw err; }), // a number past the last file
    loadMembers(origin),
  ]);
  if (!bill) return notFound(id, chamber);
  const find = await memberFinder(bill, origin, originMembers);
  const headline = ruleHeadline(bill); // a House rule: a short line instead of a title of up to 1,955 characters
  document.title = `${bill.label}: ${headline ? headline.replace(/\u00a0/g, ' ') : bill.title} · Voting Tracker`;
  const knownVotes = new Set(bill.votes.map((v) => v.id)); // the roll calls the actions refer to
  const sponsor = bill.sp ? find(bill.sp) : null;
  // Outside links come from the data: only http(s) addresses become links (webUrl).
  const links = [
    ['Congress.gov page', webUrl(bill.url)],
    ['Full text', webUrl(bill.textUrl)],
    ...bill.cbo.filter((c) => webUrl(c.url)).slice(0, 2).map((c) => [`CBO cost estimate (${fmtDate(c.date)})`, c.url]),
  ].filter(([, url]) => url);

  const head = h('section', { class: 'stage detail-stage' },
    h('div', { class: 'eyebrow' }, `${bill.label} · Introduced in the ${bill.origin || CHAMBERS[origin].label} · ${fmtDate(bill.intro)}`),
    headline ? [
      h('h1', { class: headline.length > 90 ? 'title-long' : null }, headline),
      h('details', { class: 'rule-title' }, h('summary', null, `Full title of ${bill.label}`), h('p', null, bill.title)),
    ] : h('h1', { class: bill.title.length > 90 ? 'title-long' : null }, bill.title),
    bill.officialTitle && bill.officialTitle !== bill.title && !sameWords(bill.officialTitle, bill.title)
      ? h('p', { class: 'ink-2', style: { marginTop: '8px', maxWidth: '900px' } }, bill.officialTitle) : null,
    h('div', { class: 'toolbar', style: { marginTop: '14px', marginBottom: 0 } },
      statusPill(bill.st, bill.law),
      sponsor ? memberChip(sponsor.m, sponsor.chamber) : bill.spn ? h('span', null, `Sponsor: ${bill.spn} `, partyTag(bill.spp, bill.sps)) : null,
      bill.pa ? h('span', { class: 'tag' }, bill.pa) : null),
    stepper(bill),
    h('div', { class: 'profile-links' }, links.map(([label, url]) => h('a', { href: url, target: '_blank', rel: 'noopener' }, label))));

  // Each chamber's roll calls in their own card, the chamber where the measure started first.
  const byChamber = { senate: [], house: [] };
  for (const v of bill.votes) byChamber[v.ch === 'house' || v.ch === 'senate' ? v.ch : chamberOfVote(v.id)].push(v);
  const order = origin === 'house' ? ['house', 'senate'] : ['senate', 'house'];
  const congress = parseId(bill.id).congress;

  return h('div', { class: 'stack' },
    head,
    h('div', { class: 'grid-2' },
      h('div', { class: 'stack' },
        h('section', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Summary'), bill.summaryVersion ? h('p', null, `Congressional Research Service · ${bill.summaryVersion}`) : null)),
          summaryBlock(bill)),
        order.map((ch) => votesCard(bill, ch, byChamber[ch])),
        h('section', { class: 'card' },
          h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Every action'), h('p', null, 'Newest first, as recorded by the Senate, the House and the Library of Congress.'))),
          actionsBlock(bill, knownVotes))),
      h('div', { class: 'stack' },
        h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Cosponsors')), cosponsorsBlock(bill, find)),
        bill.committees.length ? h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Committees')),
          h('ul', { class: 'name-list' }, bill.committees.map((c) => h('li', null, `${c.name}${c.chamber ? ` (${c.chamber})` : ''}`)))) : null,
        bill.subjects.length ? h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Subjects')),
          h('div', { class: 'tag-list' }, bill.subjects.map((x) => h('span', { class: 'tag' }, x)))) : null,
        bill.related.length ? h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Related bills')),
          h('ul', { class: 'name-list related-list' }, bill.related.map((r) => relatedLink(r, chamber, congress)))) : null,
        h('p', { class: 'note' }, `Record last updated ${fmtDate(bill.updated)} by Congress.gov.`))));
}
