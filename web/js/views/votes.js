// Floor votes: every roll call in one chamber this Congress, newest first, with filters.

import { chamberData } from '../data.js';
import { CHAMBERS } from '../chambers.js';
import {
  h, voteRow, pagedList, chipGroup, toggle, debounce, plural, CATEGORY, fmtDate, topicSelect, topicLabel, topicList, countBy,
  foldText, keepFocus, setStatus,
} from '../ui.js';
import { fitPlaceholder } from '../search.js';
import { typedNumber, exactFirst } from './bill.js';

const COPY = {
  senate: {
    eyebrow: 'U.S. Senate',
    title: 'Floor votes',
    topicTitle: (label) => `${label} votes`, // tab title of a list filtered to one topic
    placeholders: ['Search by bill, nominee or topic'], // fits at 320px
    noTopicVotes: 'No Senate roll-call votes on this topic yet.',
    lede: 'Every recorded (roll-call) vote in the Senate. About half are on nominations: the Senate confirms judges and executive officials. Votes usually appear here the morning after they happen.',
  },
  house: {
    eyebrow: 'U.S. House',
    title: 'House floor votes',
    topicTitle: (label) => `${label} votes · House`,
    placeholders: ['Search by bill, amendment or topic', 'Bill, amendment or topic'], // longest first; narrow phones get the shorter
    noTopicVotes: 'No House roll-call votes on this topic yet.',
    lede: 'Every recorded (roll-call) vote in the House. Bills under a suspension of the rules allow no amendments and need two-thirds of those voting. Most others come up under a rule setting the terms of debate, voted on after the previous question. Most amendment votes are in the Committee of the Whole, where delegates for D.C. and the territories also vote.',
  },
};

// Filters are remembered per chamber while the site is open. The topic always comes from the link, and a
// "?key=1" link shows key votes for that visit only; the remembered "Key votes only" changes on the page.
const views = new Map();
function viewFor(key) {
  if (!views.has(key)) views.set(key, { cat: 'all', session: 'all', partyLine: false, keyOnly: false, q: '', topic: '' });
  return views.get(key);
}

/** The votes list for a chamber ('senate' | 'house'). */
export async function renderVotes(query = {}, key = 'senate') {
  const c = CHAMBERS[key] || CHAMBERS.senate;
  const copy = COPY[c.key];
  const view = viewFor(c.key);
  const data = chamberData(c.key);
  const [votesData, meta] = await Promise.all([data.votes(), data.meta()]);
  view.topic = query.topic || ''; // topic comes from the link (e.g. a topic page), not memory
  const topics = topicList(c.key);
  if (view.topic && topics.length && !topics.some((t) => t.id === view.topic)) view.topic = ''; // e.g. nominations in the House
  let keyOnly = view.keyOnly || Boolean(query.key);
  document.title = `${view.topic ? copy.topicTitle(topicLabel(view.topic)) : copy.title} · Voting Tracker`;
  const all = [...votesData.votes].reverse();
  const topicCounts = countBy(all, 'tp');
  const topicPick = topicSelect(view.topic, (t) => { view.topic = t; redraw(); }, { counts: topicCounts, chamber: c.key });
  // A topic of this chamber with no roll calls yet (the branch menu keeps ?topic=) stays selected, as "Civil rights (0)".
  const noVotesOnTopic = (t) => Boolean(t) && !topicCounts.get(t);
  if (noVotesOnTopic(view.topic)) {
    const order = topics.map((t) => t.id);
    const next = [...topicPick.options].find((o) => o.value && order.indexOf(o.value) > order.indexOf(view.topic));
    topicPick.insertBefore(h('option', { value: view.topic }, `${topicLabel(view.topic)} (0)`), next || null);
    topicPick.value = view.topic;
  }
  const startYear = Number(meta.congressStart.slice(0, 4));
  const sessions = [...new Set(all.map((v) => v.s))].sort();
  // What the search box looks through, the same in both chambers: the description, question, result
  // and document, the bill's number ("H.R. 1") and title, the title the House voted on (vt), the
  // amendment number ("H.Amdt. 15", House votes) and the topic's name ("Health care"). Accents don't
  // matter ("sanchez" finds "Sánchez").
  const searchText = new Map(all.map((v) => {
    const bill = votesData.bills[v.bill];
    return [v, foldText(`${v.desc} ${v.q} ${v.r} ${v.doc} ${v.amdt || ''} ${bill?.label || ''} ${bill?.title || ''} ${v.vt || ''} ${v.tp ? topicLabel(v.tp) : ''}`)];
  }));

  const catBox = h('div');
  const count = h('p', { class: 'result-count', role: 'status' }); // read out politely when the count changes
  const listBox = h('div', { class: c.key === 'house' ? 'vote-list-clamp' : null });
  const row = (v) => voteRow(v, votesData.bills); // a long title keeps its whole text in a tooltip (ui.js rowTitle)
  const input = h('input', { class: 'input', type: 'search', placeholder: copy.placeholders[0], 'aria-label': 'Search votes', value: view.q });
  fitPlaceholder(input, copy.placeholders);
  input.addEventListener('input', debounce(() => { view.q = input.value.trim().toLowerCase(); redraw(); }));
  const sessionSel = h('select', { class: 'select', 'aria-label': 'Session' },
    h('option', { value: 'all' }, 'Both sessions'),
    sessions.map((s) => h('option', { value: String(s) }, `${startYear + s - 1} (session ${s})`)));
  sessionSel.value = view.session;
  sessionSel.addEventListener('change', () => { view.session = sessionSel.value; redraw(); });

  // Every redraw rebuilds the vote-type chips; keepFocus puts focus back on the chip that had it.
  function redraw() { keepFocus(catBox, draw); }
  function draw() {
    const base = all.filter((v) => (view.session === 'all' || String(v.s) === view.session)
      && (!view.partyLine || v.pl) && (!keyOnly || v.key) && (!view.topic || v.tp === view.topic));
    // Chips follow CATEGORY's order and show only the kinds of vote this list has. A remembered kind
    // this list doesn't have goes back to All, so no filter without a pressed chip can empty the list.
    const cats = Object.keys(CATEGORY).filter((cat) => base.some((v) => v.cat === cat));
    if (view.cat !== 'all' && !cats.includes(view.cat)) view.cat = 'all';
    catBox.replaceChildren(chipGroup([['all', 'All', base.length], ...cats.map((cat) => [cat, CATEGORY[cat], base.filter((v) => v.cat === cat).length])],
      view.cat, (cat) => { view.cat = cat; redraw(); }, 'Vote type'));
    // A number typed in any spacing ("H.R. 1", "hr1", "HR 1", "H.Amdt. 15") also finds that measure's or
    // amendment's roll calls, and they come first; each group stays newest first.
    const q = foldText(view.q);
    const isNumber = typedNumber(q);
    const exact = (v) => isNumber(votesData.bills[v.bill]?.label, v.amdt);
    let list = base.filter((v) => (view.cat === 'all' || v.cat === view.cat) && (!q || searchText.get(v).includes(q) || exact(v)));
    const [first, last] = [list.at(-1)?.d, list[0]?.d]; // the list runs newest first (before any reordering)
    list = exactFirst(list, exact);
    setStatus(count, `${plural(list.length, 'roll-call vote')}${list.length ? `, ${fmtDate(first)} to ${fmtDate(last)}` : ''}`);
    listBox.replaceChildren(pagedList(list, row, { empty: noVotesOnTopic(view.topic) ? copy.noTopicVotes : 'No votes match these filters.' }));
  }
  draw();

  return h('div', null,
    h('div', { class: 'page-head' },
      h('div', null,
        h('div', { class: 'eyebrow' }, `${copy.eyebrow} · ${meta.congressLabel}`),
        h('h1', null, 'Floor ', h('em', null, 'votes')),
        h('p', { class: 'lede' }, copy.lede))),
    h('section', { class: 'card' },
      h('div', { class: 'toolbar' }, h('div', { class: 'grow' }, input), topicPick, sessionSel),
      h('div', { class: 'toolbar' },
        toggle('★ Key votes only', keyOnly, (on) => { keyOnly = on; view.keyOnly = on; redraw(); }),
        toggle('Party-line votes only', view.partyLine, (on) => { view.partyLine = on; redraw(); })),
      h('div', { class: 'toolbar' }, catBox),
      count, listBox));
}
