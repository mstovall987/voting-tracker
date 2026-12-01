// One roll-call vote: result, the split by party, and how every member voted. House votes add
// district badges, a searchable roster that stays usable with about 440 names, the Clerk's records
// and wording for the House's own kinds of vote (the Speaker election, Committee of the Whole).

import { chamberData, membersById } from '../data.js';
import { CHAMBERS, seatLabel, seatName } from '../chambers.js';
import {
  h, partyTag, partyDot, fmtDate, num, plural, voteTitle, shortResult, PARTY_PLURAL, PARTY_ORDER, POSITION_LABEL,
  PLACE_NAMES, senatorHref, memberHref, billHref, seatTag, debounce, foldText, setStatus,
} from '../ui.js';
import { tallyChart, legend, tableView } from '../charts.js';
import { explainVote, thresholdText, KEY_REASON, enBlocNominations } from '../voteguide.js';
import { fitPlaceholder } from '../search.js';
import { ruleMeasures, RULE_TITLE_MAX } from './bill.js';

const REQUIRED = { '1/2': 'Simple majority', '3/5': 'Three-fifths (60 votes)', '2/3': 'Two-thirds' };

/** A roll call in its chamber ('senate' | 'house'); the router only sends "s…" ids to the Senate and "h…" ids to the House. */
export async function renderVote(id, key = 'senate') {
  const chamber = CHAMBERS[key] ? key : 'senate';
  const data = chamberData(chamber);
  const [votesData, byId, meta] = await Promise.all([data.votes(), membersById(chamber), data.meta()]);
  const v = votesData.votes.find((x) => x.id === id);
  if (!v) {
    document.title = 'Vote not found · Voting Tracker';
    return h('div', { class: 'error-box' }, h('h1', null, 'Vote not found'),
      h('p', { class: 'ink-2', style: { marginTop: '8px' } }, 'It may be from a different Congress. ', h('a', { href: `${CHAMBERS[chamber].base}/votes` }, 'See all floor votes →')));
  }
  return chamber === 'house' ? houseVote(v, votesData, byId, meta) : senateVote(v, votesData, byId, meta);
}

// ------------------------------------------------------------------ Senate

function senateVote(v, votesData, byId, meta) {
  const [, , session] = /^s(\d+)-(\d+)-(\d+)$/.exec(v.id).map(Number);
  const year = Number(meta.congressStart.slice(0, 4)) + session - 1;
  const bill = v.bill ? votesData.bills[v.bill] : null;
  // An en-bloc vote is headed by its count ("en bloc" kept on one line); the nominations are listed in
  // a fold under the heading.
  const enBloc = enBlocNominations(v);
  const title = enBloc.length ? `${num(enBloc.length)} nominations, en\u00a0bloc` : voteTitle(v, votesData.bills);
  document.title = `Roll call ${v.n} (${year}): ${shortResult(v.r)} · Voting Tracker`;
  const official = CHAMBERS.senate.officialVoteUrl(v.id);

  // Everyone's position, grouped by how they voted.
  const groups = { Y: [], N: [], P: [], '-': [] };
  votesData.members.forEach((mid, i) => {
    const p = v.pos[i];
    if (!p || p === '.') return;
    const s = byId.get(mid);
    if (!s) return;
    const majority = s.caucus === 'D' ? v.dm : s.caucus === 'R' ? v.rm : null;
    groups[p].push({ s, broke: (p === 'Y' || p === 'N') && majority && p !== majority });
  });
  for (const list of Object.values(groups)) {
    list.sort((a, b) => PARTY_ORDER.indexOf(a.s.party) - PARTY_ORDER.indexOf(b.s.party) || a.s.last.localeCompare(b.s.last));
  }
  const crossers = [...groups.Y, ...groups.N].filter((x) => x.broke);

  const majorityText = (side) => (side === 'Y' ? 'Yea' : side === 'N' ? 'Nay' : 'split evenly');
  let partyLine;
  if (v.pl) partyLine = `Party-line vote: most Democrats voted ${majorityText(v.dm)}, most Republicans voted ${majorityText(v.rm)}.`;
  else if (v.dm && v.dm === v.rm) partyLine = `Bipartisan: most Democrats and most Republicans both voted ${majorityText(v.dm)}.`;
  else partyLine = 'At least one party split evenly.';

  const guide = explainVote(v, bill);
  const facts = [
    ['Result', `${v.r} (${v.t[0]}–${v.t[1]})`],
    ['Needed to pass', REQUIRED[v.req] || v.req || '—'],
    ['Kind of vote', guide.title],
    ['Official question', v.q],
    ['Date', fmtDate(v.d)],
    ['Session', `${year} (session ${session}), roll call ${v.n}`],
  ];
  const guideBox = h('div', { class: 'guide-box' },
    h('div', { class: 'guide-title' }, `What this vote was: ${guide.title}`),
    guide.what ? h('p', null, guide.what) : null,
    guide.yea ? h('p', { class: 'guide-sides' },
      h('span', null, h('strong', null, 'Yea'), ` = voted to ${guide.yea}`),
      h('span', null, h('strong', null, 'Nay'), ` = voted to ${guide.nay}`)) : null,
    h('p', { class: 'note' }, `To win, it needed ${thresholdText(v.req)}.`));
  const sideMeaning = { Y: guide.yea, N: guide.nay };

  const column = (code) => {
    const list = groups[code];
    if (!list.length && (code === 'P' || code === '-')) return null;
    return h('div', null,
      h('h3', null, h('span', null, POSITION_LABEL[code]), h('span', { class: 'muted' }, num(list.length))),
      sideMeaning[code] ? h('div', { class: 'chart-sub' }, `Voted to ${sideMeaning[code]}`) : null,
      h('ul', { class: 'name-list' }, list.map(({ s, broke }) => h('li', null,
        partyDot(s.party), h('a', { href: senatorHref(s.id) }, s.name), partyTag(s.party, s.state),
        broke ? h('span', { class: 'flag', title: 'Voted against most of their party' }, 'crossed party') : null))));
  };

  return h('div', { class: 'stack' },
    h('section', { class: 'stage detail-stage' },
      h('div', { class: 'eyebrow' }, `Senate roll call ${v.n} · ${fmtDate(v.d)}`),
      h('h1', { class: title.length > 90 ? 'title-long' : null }, title),
      enBloc.length ? h('details', { class: 'rule-title' }, h('summary', null, `All ${num(enBloc.length)} nominations`),
        h('ul', { class: 'nominee-list' }, enBloc.map((text) => h('li', null, text)))) : null,
      h('p', { class: 'ink-2', style: { marginTop: '8px' } }, `${v.q}: `, h('strong', null, v.r), ` (${v.t[0]}–${v.t[1]})`),
      v.key ? h('div', { class: 'tag-list', style: { marginTop: '10px' } },
        v.key.map((k) => h('span', { class: 'flag key-flag' }, `★ Key vote: ${KEY_REASON[k] || k}`))) : null,
      guideBox,
      h('div', { class: 'facts-grid' }, facts.map(([l, val]) => h('div', null, h('div', { class: 'l' }, l), h('div', { class: 'v' }, val)))),
      h('div', { class: 'profile-links' },
        bill ? h('a', { href: `#/senate/bill/${v.bill}` }, `${bill.label}: bill details →`) : null,
        h('a', { href: official, target: '_blank', rel: 'noopener' }, 'Official record on senate.gov'))),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'How each party voted'), h('p', null, partyLine))),
      legend([['bg-D', PARTY_PLURAL.D], ['bg-R', PARTY_PLURAL.R], ['bg-I', PARTY_PLURAL.I]]),
      h('div', { style: { marginTop: '10px', maxWidth: '660px' } }, tallyChart(v)),
      tableView(['Party', 'Yea', 'Nay', 'Present', 'Not voting'],
        PARTY_ORDER.filter((p) => v.p[p] && v.p[p].some((n) => n > 0)).map((p) => [PARTY_PLURAL[p], ...v.p[p].map(num)]), 'View as table'),
      crossers.length ? h('p', { class: 'note', style: { marginTop: '10px' } },
        `${crossers.length} senator${crossers.length === 1 ? '' : 's'} voted against most of their party: `,
        crossers.map((x, i) => [i ? ', ' : '', h('a', { href: senatorHref(x.s.id) }, x.s.name), ` (${x.s.party})`])) : null),
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, 'How every senator voted')),
      h('div', { class: 'position-columns' }, ['Y', 'N', 'P', '-'].map(column))));
}

// ------------------------------------------------------------------ House

const POSITIONS = ['Y', 'N', 'P', '-'];
const FOLD_OVER = 40; // a party group with more names than this starts folded (open it, or search)
const CROSSERS_NAMED = 12; // names listed in the "voted against their party" note; the roster has the rest

/**
 * A House vote on a bill the Senate later amended and retitled carries the title the House voted on
 * (v.vt); the headline shows it (ui.js voteTitle), and this note gives the bill's title now. Null for
 * every other vote.
 */
function retitledNote(v, bill) {
  if (!v.vt || !bill || v.vt === bill.title) return null;
  const quoted = (text) => `\u201c${String(text).trim().replace(/\.$/, '')}\u201d`; // the sentence's own period follows
  return h('p', { class: 'note', style: { marginTop: '10px', maxWidth: '900px' } },
    'When the House voted, ', h('a', { href: billHref(v.bill, 'house') }, bill.label.replace(/ /g, '\u00a0')),
    ` was titled ${quoted(v.vt)}; the Senate later amended it, and it is now titled ${quoted(bill.title)}.`);
}

/**
 * Rule titles list every measure they cover and can run to 1,955 characters. For votes on a rule
 * (adopting it, the previous question, reconsidering, a discharge motion) a short headline names the
 * measures ("H.Res. 1530 — rule for H.R. 9576, H.R. 10326 and 3 more"); null otherwise, and for
 * short titles. The bill page heads a rule the same way (bill.js ruleMeasures).
 */
function ruleHeadline(v, bill) {
  if (!bill || v.cat === 'amendment' || bill.title.length <= RULE_TITLE_MAX) return null;
  if (v.cat !== 'rule' && !/^providing for (the )?consideration/i.test(bill.title)) return null;
  const measures = ruleMeasures(bill.title);
  return measures ? `${bill.label.replace(/ /g, '\u00a0')} — rule for ${measures}` : null; // "H.Res. 1530" stays on one line
}

function houseVote(v, votesData, byId, meta) {
  const house = CHAMBERS.house;
  const [, , session] = /^h(\d+)-(\d+)-(\d+)$/.exec(v.id).map(Number);
  const year = Number(meta.congressStart.slice(0, 4)) + session - 1;
  const bill = v.bill ? votesData.bills[v.bill] : null;
  const headline = ruleHeadline(v, bill);
  const title = headline || voteTitle(v, votesData.bills);
  const speaker = v.k === 'speaker' || v.cat === 'speaker';
  document.title = `House roll call ${v.n} (${year}): ${shortResult(v.r)} · Voting Tracker`;
  const guide = explainVote(v, bill);

  // The Speaker election records the winner's voters as Yea and everyone else as Nay.
  const labels = speaker ? { Y: `Voted for ${v.r}`, N: 'Voted for another candidate', P: 'Present', '-': 'Not voting' } : POSITION_LABEL;
  const sideText = (side) => {
    if (side === 'Y') return speaker ? `for ${v.r}` : 'Yea';
    if (side === 'N') return speaker ? 'for another candidate' : 'Nay';
    return 'split evenly';
  };

  // Everyone's position. The tally counts members under their party at the time of the vote: an
  // independent who caucuses with a party but left it later still counts with it on a vote whose
  // tally has no independents (Kevin Kiley before March 2026), so the lists match the chart.
  const tallyHasI = (v.p?.I || []).some((n) => n > 0);
  const groups = { Y: [], N: [], P: [], '-': [] };
  let nonvotingEligible = 0;
  let nonvotingVoted = 0;
  votesData.members.forEach((mid, i) => {
    const p = v.pos[i];
    if (!groups[p]) return; // '.': not serving, or a delegate on a vote they cannot take part in
    const m = byId.get(mid);
    if (!m) return;
    const party = m.party === 'I' && !tallyHasI && (m.caucus === 'D' || m.caucus === 'R') ? m.caucus : m.party;
    const majority = m.caucus === 'D' ? v.dm : m.caucus === 'R' ? v.rm : null;
    if (m.voting === false) {
      nonvotingEligible += 1;
      if (p !== '-') nonvotingVoted += 1;
    }
    groups[p].push({ m, party, broke: (p === 'Y' || p === 'N') && Boolean(majority) && p !== majority });
  });
  const byName = (a, b) => (a.m.last || '').localeCompare(b.m.last || '') || a.m.name.localeCompare(b.m.name);
  for (const list of Object.values(groups)) {
    list.sort((a, b) => PARTY_ORDER.indexOf(a.party) - PARTY_ORDER.indexOf(b.party) || byName(a, b));
  }
  const crossers = [...groups.Y, ...groups.N].filter((x) => x.broke);

  let partyLine;
  if (v.pl) partyLine = `Party-line vote: most Democrats voted ${sideText(v.dm)}, most Republicans voted ${sideText(v.rm)}.`;
  else if (v.dm && v.dm === v.rm) partyLine = `Bipartisan: most Democrats and most Republicans both voted ${sideText(v.dm)}.`;
  else partyLine = 'At least one party split evenly.';

  const facts = [
    ['Result', speaker ? `${v.r}, ${num(v.t[0])} votes` : `${v.r} (${v.t[0]}–${v.t[1]})`],
    speaker ? ['Needed to win', 'A majority of votes for named candidates'] : ['Needed to pass', REQUIRED[v.req] || v.req || '—'],
    ['Kind of vote', v.amdt ? `${guide.title} · ${v.amdt}` : guide.title],
    ['Official question', v.q],
    ['Date', fmtDate(v.d)],
    ['Session', `${year} (session ${session}), roll call ${v.n}`],
  ];
  const guideBox = h('div', { class: 'guide-box' },
    h('div', { class: 'guide-title' }, `What this vote was: ${guide.title}`),
    guide.what ? h('p', null, guide.what) : null,
    guide.yea ? h('p', { class: 'guide-sides' },
      h('span', null, h('strong', null, 'Yea'), ` = voted to ${guide.yea}`),
      h('span', null, h('strong', null, 'Nay'), ` = voted to ${guide.nay}`)) : null,
    h('p', { class: 'note' }, speaker
      ? `To be elected, a candidate needed ${thresholdText(v.req, 'house', v.k)}; ${v.r} received ${num(v.t[0])} of the ${num(v.t[0] + v.t[1])}.`
      : `To win, it needed ${thresholdText(v.req, 'house', v.k)}.`));

  const clerkPage = house.officialVoteUrl(v.id);
  const clerkXml = house.officialVoteXml(v.id);
  const resultLine = speaker
    ? [`${v.q}: `, h('strong', null, v.r), `, ${num(v.t[0])} votes to ${num(v.t[1])} for other candidates`]
    : [`${v.q}: `, h('strong', null, v.r), ` (${v.t[0]}–${v.t[1]})`];

  // ---- the party split
  const parties = PARTY_ORDER.filter((p) => v.p[p] && v.p[p].some((n) => n > 0));
  // The Speaker election names the winner and "Others" in the chart's rows, label and hover tips.
  const chart = tallyChart(v, {
    seats: house.seats,
    labels: speaker ? {
      title: 'Votes for Speaker by party',
      rows: [v.r.replace(/\s*\(.*\)\s*$/, ''), 'Others'],
      spoken: [v.r, 'other candidates', 'present', 'not voting'],
      tips: [`voted for ${v.r}`, 'voted for another candidate'],
    } : null,
  });
  const named = crossers.slice(0, CROSSERS_NAMED);
  const unnamed = crossers.length - named.length;
  const partyCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'How each party voted'), h('p', null, partyLine))),
    legend(parties.map((p) => [`bg-${p}`, PARTY_PLURAL[p]])),
    h('div', { style: { marginTop: '10px', maxWidth: '660px' } }, chart),
    tableView(['Party', ...(speaker ? [`For ${v.r}`, 'For others'] : ['Yea', 'Nay']), 'Present', 'Not voting'],
      parties.map((p) => [PARTY_PLURAL[p], ...v.p[p].map(num)]), 'View as table'),
    nonvotingEligible ? h('p', { class: 'note', style: { marginTop: '10px' } },
      `Taken in the Committee of the Whole, where the delegates from D.C. and the territories can also vote: ${num(nonvotingVoted)} of the ${num(nonvotingEligible)} voted, and their votes are included in these counts.`) : null,
    crossers.length ? h('p', { class: 'note', style: { marginTop: '10px' } },
      `${plural(crossers.length, 'member')} voted against most of their party: `,
      named.map((x, i) => [i ? ', ' : '', h('a', { href: memberHref(x.m.id, 'house') }, x.m.name), ` (${x.party}-${seatLabel(x.m)})`]),
      unnamed ? `, and ${num(unnamed)} more listed below.` : '.') : null);

  // ---- every member
  const meaning = speaker ? {} : { Y: guide.yea && `Voted to ${guide.yea}`, N: guide.nay && `Voted to ${guide.nay}` };
  const folds = POSITIONS.some((code) => PARTY_ORDER.some((p) => groups[code].filter((x) => x.party === p).length > FOLD_OVER));
  const seats = new Set([...byId.values()].map(seatLabel)); // every seat code held this Congress
  const rosterCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'How every member voted'),
        h('p', null, folds
          ? 'Grouped by how they voted, then by party. Large groups start folded: open one, or find a member by name, state or district.'
          : 'Grouped by how they voted, then by party. Find a member by name, state or district.'))),
    roster(groups, labels, meaning, seats));

  return h('div', { class: 'stack' },
    h('section', { class: 'stage detail-stage' },
      h('div', { class: 'eyebrow' }, `House roll call ${v.n} · ${fmtDate(v.d)}`),
      h('h1', { class: title.length > 90 ? 'title-long' : null }, title),
      retitledNote(v, bill),
      headline ? h('details', { class: 'rule-title' }, h('summary', null, `Full title of ${bill.label}`), h('p', null, bill.title)) : null,
      h('p', { class: 'ink-2', style: { marginTop: '8px' } }, resultLine),
      v.key ? h('div', { class: 'tag-list', style: { marginTop: '10px' } },
        v.key.map((k) => h('span', { class: 'flag key-flag' }, `★ Key vote: ${KEY_REASON[k] || k}`))) : null,
      guideBox,
      h('div', { class: 'facts-grid' }, facts.map(([l, val]) => h('div', null, h('div', { class: 'l' }, l), h('div', { class: 'v' }, val)))),
      h('div', { class: 'profile-links' },
        bill ? h('a', { href: billHref(v.bill, 'house') }, `${bill.label}: bill details →`) : null,
        clerkPage ? h('a', { href: clerkPage, target: '_blank', rel: 'noopener' }, `Official record on ${house.officialSite}`) : null,
        clerkXml ? h('a', { href: clerkXml, target: '_blank', rel: 'noopener' }, 'Roll-call data (XML)') : null)),
    partyCard,
    rosterCard);
}

/**
 * "CA-12", "ca 12", "ca12", "AK-AL", "AK-1", "DC", "Texas", "california 12th", or words of a name (accents
 * optional). seats: every seat code in the House. A word of letters only that would be a seat the House
 * does not have is part of a name: "neal" finds Richard Neal and Neal Dunn, as Nebraska has no at-large
 * seat ("deal" is still DE-AL; "ne al" or "al 9" still mean a seat, and find no one).
 */
function memberMatcher(raw, seats) {
  const q = foldText(raw).trim().replace(/[\s-]+$/, '');
  if (!q) return null;
  const seat = /^([a-z]{2})[\s-]?(\d{1,2}|al)$/.exec(q);
  if (seat && PLACE_NAMES[seat[1].toUpperCase()]) {
    const [place, n] = [seat[1].toUpperCase(), seat[2] === 'al' ? 0 : Number(seat[2])];
    if (!/^[a-z]+$/.test(q) || seatCodes(place, n).some((code) => seats.has(code))) return seatMatcher(place, n);
  }
  if (/^[a-z]{2}$/.test(q) && PLACE_NAMES[q.toUpperCase()]) {
    const state = q.toUpperCase();
    return (it) => it.state === state;
  }
  const numbered = /^(.+?)\s+(\d{1,2})(?:st|nd|rd|th)?$/.exec(q);
  const place = numbered && Object.keys(PLACE_NAMES).find((code) => foldText(PLACE_NAMES[code]) === numbered[1]);
  if (place) return seatMatcher(place, Number(numbered[2]));
  const words = q.split(/\s+/);
  return (it) => words.every((w) => it.text.includes(w));
}

/**
 * The seat codes district n of a place stands for (0 for "AL"): that district only ("CA-1" never
 * finds CA-12). As in the site search, district 1 or "AL" also finds a state's one at-large seat
 * ("AK-1" finds AK-AL) and a delegate's seat ("DC-1" finds DC).
 */
function seatCodes(place, n) {
  return n <= 1 ? [`${place}-${n || 'AL'}`, `${place}-AL`, place] : [`${place}-${n}`];
}

function seatMatcher(place, n) {
  const codes = seatCodes(place, n);
  return (it) => codes.includes(it.seat);
}

function rosterItem({ m, party }) {
  const seat = seatLabel(m);
  const li = h('li', null,
    h('a', { href: memberHref(m.id, 'house') }, m.name),
    m.voting === false ? h('span', { class: 'nonvoting', title: `${seatName(m)}: a non-voting member, who can vote only in the Committee of the Whole` }, 'Non-voting') : null,
    partyTag(party),
    seatTag(party === m.party ? m : { ...m, party }));
  return { li, text: foldText(`${m.name} ${PLACE_NAMES[m.state] || ''} ${seat}`), state: m.state, seat };
}

/**
 * Every member's position: a section per position (Yea, Nay, Present, Not voting), each split into
 * party groups. Groups of more than FOLD_OVER names start folded; the search box opens what matches.
 * seats: every seat code in the House (memberMatcher).
 */
function roster(groups, labels, meaning, seats) {
  let filtering = false;
  const sections = [];
  const parts = [];
  for (const code of POSITIONS) {
    const list = groups[code];
    if (!list.length) continue;
    const own = [];
    for (const party of PARTY_ORDER) {
      const members = list.filter((x) => x.party === party);
      if (!members.length) continue;
      const items = members.map(rosterItem);
      const small = members.length <= FOLD_OVER;
      const countEl = h('span', { class: 'roster-count' }, num(members.length));
      const details = h('details', { class: 'roster-party', open: small },
        h('summary', null,
          partyDot(party),
          h('span', { class: 'roster-party-name' }, PARTY_PLURAL[party]),
          countEl,
          members.every((x) => x.broke) ? h('span', { class: 'flag' }, 'Against most of their party') : null),
        h('ul', { class: 'roster-names' }, items.map((it) => it.li)));
      const part = { details, countEl, items, total: members.length, small, open: small };
      details.addEventListener('toggle', () => { if (!filtering) part.open = details.open; });
      own.push(part);
    }
    parts.push(...own);
    const el = h('section', { class: 'roster-pos' },
      h('div', { class: 'roster-head' },
        h('h3', null, h('span', { class: `pos pos-${code}` }, labels[code]), h('span', { class: 'roster-total' }, num(list.length))),
        meaning[code] ? h('p', null, meaning[code]) : null),
      own.map((p) => p.details));
    sections.push({ el, parts: own });
  }

  const input = h('input', {
    class: 'input', type: 'search', placeholder: 'Name, state or district (e.g. CA-12)',
    'aria-label': 'Find a member by name, state or district',
  });
  // narrow phones get a shorter placeholder
  fitPlaceholder(input, ['Name, state or district (e.g. CA-12)', 'Name, state or district (CA-12)', 'Name, state or district']);
  const status = h('p', { class: 'result-count roster-status', role: 'status' });
  const foldable = parts.some((p) => !p.small);
  let expanded = false;
  const expand = foldable ? h('button', { class: 'btn', type: 'button' }, 'Show every name') : null;
  expand?.addEventListener('click', () => {
    expanded = !expanded;
    expand.textContent = expanded ? 'Fold large groups' : 'Show every name';
    for (const part of parts) {
      part.open = expanded || part.small;
      if (!filtering) part.details.open = part.open;
    }
  });

  function apply() {
    const match = memberMatcher(input.value, seats);
    filtering = Boolean(match);
    let found = 0;
    for (const section of sections) {
      let inSection = 0;
      for (const part of section.parts) {
        let n = 0;
        for (const it of part.items) {
          const on = !match || match(it);
          it.li.hidden = !on;
          if (on) n += 1;
        }
        part.details.hidden = n === 0;
        part.countEl.textContent = match ? `${num(n)} of ${num(part.total)}` : num(part.total);
        part.details.open = match ? n > 0 : part.open;
        inSection += n;
      }
      section.el.hidden = inSection === 0;
      found += inSection;
    }
    let text = '';
    if (match) text = found ? `${plural(found, 'member')} found` : `No member on this vote matches “${input.value.trim()}”.`;
    setStatus(status, text); // an unchanged line (say, after a trailing space) is not announced again
    status.classList.toggle('empty', Boolean(match) && !found);
  }
  input.addEventListener('input', debounce(apply, 120));

  return h('div', { class: 'roster' },
    h('div', { class: 'toolbar roster-tools' }, h('div', { class: 'grow' }, input), expand),
    status,
    sections.map((s) => s.el));
}
