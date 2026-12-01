// Topics: every bill and roll call is tagged with one plain-language topic (built from the
// Library of Congress policy areas). Overview page + one page per topic, for each chamber.

import { chamberData, membersById } from '../data.js';
import { CHAMBERS } from '../chambers.js';
import {
  h, num, plural, statTile, billRow, voteRow, memberChip, topicHref, PARTY_PLURAL,
} from '../ui.js';

const NOMINATIONS_BLURB = 'Senate votes to confirm judges, cabinet members, ambassadors and other officials the President nominates.';

const COPY = {
  senate: {
    eyebrow: 'U.S. Senate',
    title: 'Topics', // tab titles; the House's name the chamber
    topicTitle: (label) => label,
    measures: 'Senate bills & resolutions',
    measuresLower: 'Senate bills and resolutions',
    passed: 'Passed the Senate',
    sponsors: 'Most active senators',
  },
  house: {
    eyebrow: 'U.S. House',
    title: 'House topics',
    topicTitle: (label) => `${label} · House`,
    measures: 'House bills & resolutions',
    measuresLower: 'House bills and resolutions',
    passed: 'Passed the House',
    sponsors: 'Most active representatives',
  },
};

function areasText(t) {
  if (t.id === 'nominations') return NOMINATIONS_BLURB;
  return t.areas.length ? `Library of Congress policy areas: ${t.areas.join('; ')}.` : '';
}

/** The chamber's topics; the House has no nominations topic (only the Senate confirms nominees). */
async function chamberTopics(c) {
  const topics = await chamberData(c.key).topics();
  return c.nominations ? topics : topics.filter((t) => t.id !== 'nominations');
}

export async function renderTopics(key = 'senate') {
  const c = CHAMBERS[key] || CHAMBERS.senate;
  const copy = COPY[c.key];
  const [topics, meta] = await Promise.all([chamberTopics(c), chamberData(c.key).meta()]);
  document.title = `${copy.title} · Voting Tracker`;
  const shown = topics.filter((t) => t.counts.bills || t.counts.votes)
    .sort((a, b) => (b.counts.bills + b.counts.votes * 5) - (a.counts.bills + a.counts.votes * 5));
  return h('div', null,
    h('div', { class: 'page-head' },
      h('div', null,
        h('div', { class: 'eyebrow' }, `${copy.eyebrow} · ${meta.congressLabel}`),
        h('h1', null, 'Browse by ', h('em', null, 'topic')),
        h('p', { class: 'lede' }, 'Every bill is assigned a policy area by the Congressional Research Service; we group those into the topics below. Roll-call votes take the topic of the bill they are about, and amendments to budget bills are sorted by what the amendment itself does.'))),
    h('div', { class: 'topic-grid' }, shown.map((t) => {
      const n = t.counts;
      const stat = (v, l) => h('div', null, h('div', { class: 'v' }, num(v)), h('div', { class: 'l' }, l));
      const partyLine = n.votes ? Math.round((100 * n.partyLine) / n.votes) : null;
      return h('a', { class: 'topic-card', href: topicHref(t.id, c.key) },
        h('h2', null, t.label), // the page's h2s, sized as card titles (app.css .topic-card h2)
        h('div', { class: 'topic-stats' },
          t.id === 'nominations' ? [stat(n.votes, 'Roll-call votes'), stat(n.partyLine, 'Party-line')]
            : [stat(n.bills, 'Bills'), stat(n.laws, 'Became law'), stat(n.votes, 'Floor votes')]),
        partyLine === null ? null : h('div', { class: 'topic-partisan', title: `${n.partyLine} of ${n.votes} roll calls split the parties` },
          h('div', { class: 'agree-meter', 'aria-hidden': 'true' }, h('span', { style: { width: `${partyLine}%` } })),
          h('span', null, `${partyLine}% party-line`)),
        h('div', { class: 'areas' }, t.id === 'nominations' ? 'Judges, cabinet members and other officials' : t.areas.join(' · ')));
    })));
}

export async function renderTopic(id, key = 'senate') {
  const c = CHAMBERS[key] || CHAMBERS.senate;
  const copy = COPY[c.key];
  const data = chamberData(c.key);
  const [topics, votesData, byId] = await Promise.all([chamberTopics(c), data.votes(), membersById(c.key)]);
  const t = topics.find((x) => x.id === id);
  if (!t) {
    document.title = 'Topic not found · Voting Tracker';
    return h('div', { class: 'error-box' }, h('h1', null, 'Topic not found'), // card-title size (app.css .error-box h1)
      id === 'nominations' && !c.nominations ? h('p', { class: 'ink-2', style: { marginTop: '8px' } },
        'The Senate confirms the President’s nominees, so the House has no nominations topic. ',
        h('a', { href: `${CHAMBERS.senate.base}/topic/nominations` }, 'See the Senate’s nomination votes →')) : null,
      h('p', { style: { marginTop: '8px' } }, h('a', { href: `${c.base}/topics` }, 'See all topics →')));
  }
  document.title = `${copy.topicTitle(t.label)} · Voting Tracker`;
  const voteById = new Map(votesData.votes.map((v) => [v.id, v]));
  const recent = t.recentVotes.map((vid) => voteById.get(vid)).filter(Boolean);
  const n = t.counts;
  const row = (b) => billRow(b, byId, { chamber: c.key });

  const kpis = h('div', { class: 'kpis' },
    t.id === 'nominations' ? null : statTile(copy.measures, num(n.bills), 'introduced this Congress'),
    t.id === 'nominations' ? null : statTile(copy.passed, num(n.passed), 'or agreed to, for resolutions'),
    t.id === 'nominations' ? null : statTile('Became law', num(n.laws), 'bills from either chamber'),
    statTile('Roll-call votes', num(n.votes), n.votes ? `${num(n.partyLine)} were party-line votes` : 'none yet'));

  const votesCard = h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Latest floor votes'), h('p', null, `${plural(n.votes, 'roll-call vote')} on this topic`)),
      n.votes ? h('a', { class: 'more-link', href: `${c.base}/votes?topic=${t.id}` }, 'All votes on this topic →') : null),
    recent.length ? h('div', { class: 'rows compact' }, recent.map((v) => voteRow(v, votesData.bills)))
      : h('p', { class: 'empty' }, 'No roll-call votes on this topic yet. Most bills never reach a recorded floor vote.'));

  const billsCard = t.id === 'nominations' ? null : h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Newest bills'), h('p', null, copy.measuresLower)),
      // No number here: the search also lists the other chamber's bills that this chamber acted on.
      h('a', { class: 'more-link', href: `${c.base}/legislation/search?topic=${t.id}` }, 'All bills on this topic →')),
    t.newest.length ? h('div', { class: 'rows compact' }, t.newest.map(row)) : h('p', { class: 'empty' }, 'None yet.'));

  const movingCard = t.moving.length ? h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Moving'), h('p', null, 'Advanced past introduction, by latest action'))),
    h('div', { class: 'rows compact' }, t.moving.map(row))) : null;

  const lawsCard = t.laws.length ? h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', null, 'Became law')),
    h('div', { class: 'rows compact' }, t.laws.map(row))) : null;

  const sponsorsCard = t.topSponsors.length ? h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', null, copy.sponsors), h('p', null, 'Most bills and resolutions introduced on this topic'))),
    h('div', { class: 'rank-list' }, t.topSponsors.map((x) => {
      const m = byId.get(x.id);
      return m ? h('div', { class: 'item' }, memberChip(m, c.key), h('span', { class: 'num' }, plural(x.n, 'measure'))) : null;
    }))) : null;

  const crossersCard = t.crossers.length ? h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Most likely to cross party lines'),
      h('p', null, 'On party-line votes about this topic, how often they sided with the other party'))),
    h('div', { class: 'rank-list' }, t.crossers.map((x) => {
      const m = byId.get(x.id);
      if (!m) return null;
      const other = m.caucus === 'D' ? PARTY_PLURAL.R : PARTY_PLURAL.D;
      return h('div', { class: 'item' }, memberChip(m, c.key),
        h('span', { class: 'muted num', title: `Sided with ${other} on ${x.cross} of ${x.n} party-line votes` }, `${x.cross} of ${x.n}`));
    }))) : null;

  return h('div', null,
    h('div', { class: 'page-head' },
      h('div', null,
        h('div', { class: 'eyebrow' }, h('a', { href: `${c.base}/topics` }, 'Topics'), ` · ${copy.eyebrow}`),
        h('h1', null, t.label),
        h('p', { class: 'lede' }, areasText(t)))),
    kpis,
    h('div', { class: 'grid-2' },
      h('div', { class: 'stack' }, votesCard, billsCard, movingCard, lawsCard),
      h('div', { class: 'stack' }, sponsorsCard, crossersCard)));
}
