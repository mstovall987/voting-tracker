// Plain-English guide to roll calls: what kind of vote it was, why it mattered, and what a Yea or
// Nay actually meant ("voted to overturn the rule", not just "Yea"). Senate votes are classified
// here from the question text; House votes carry their kind from the pipeline (v.k). No DOM code here.

import { chamberOfVote } from './chambers.js';

const CRA_RE = /congressional disapproval under chapter 8 of title 5/i;
const WAR_RE = /war powers|from hostilities/i;
const EMERGENCY_RE = /terminating the national emergency|national emergency declared/i;

// "; and " before the next nominee's name and state ("John Roe, of Iowa", "John Roe, Jr., of Iowa"). One
// nomination's own text can also go on after "; and " ("…; and to serve concurrently as …").
const NEXT_NOMINEE = /;\s+and\s+(?=\p{Lu}[^,;]*(?:, (?:Jr|Sr|II|III|IV)\.?)?, of )/u;

/**
 * The nominations a Senate vote took up together (en bloc): its description lists them all, "Jane Doe,
 * of Ohio, to be …; and John Roe, of Iowa, to be …", up to 11,000 characters. Empty for a vote on one
 * nomination, and for any other vote.
 */
export function enBlocNominations(v) {
  if (v.cat !== 'nomination' || !v.desc) return [];
  const list = v.desc.split(NEXT_NOMINEE);
  return list.length > 1 ? list : [];
}

/** Why a vote is flagged as a key vote (ids come from the pipeline's key_reasons()). */
export const KEY_REASON = {
  law: 'Became law',
  passage: 'Final passage',
  budget: 'Budget & spending',
  veto: 'Veto override',
  cabinet: 'Cabinet or top post',
  close: 'Close vote',
  war: 'War powers',
  // House reasons
  ruleFailed: 'Rule failed',
  discharge: 'Discharge petition',
  impeachment: 'Impeachment',
  speaker: 'Speaker election',
  discipline: 'Censure, reprimand or disapproval',
  constitution: 'Constitutional amendment',
  failedPassage: 'Failed passage',
  houseRules: 'House rules package',
};

// title: short name of the vote type. what: why it matters. yea / nay: what each side voted to do
// (finishes the sentence "Voted to ..."); null when it depends on the motion.
const GUIDE = {
  confirm: {
    title: 'Confirmation vote',
    what: 'The Senate’s final vote on whether to approve the nominee. Nominees need a simple majority.',
    yea: 'confirm', nay: 'reject',
  },
  clotureNomination: {
    title: 'Cloture on a nomination',
    what: 'A vote to end debate on a nomination so the Senate can hold the confirmation vote. For nominations this needs only a simple majority.',
    yea: 'end debate', nay: 'keep debating',
  },
  // A group of nominations taken up together. No threshold in the text: the first such cloture vote
  // (September 2025) needed 60 votes and later ones a simple majority, so the vote's own line says it.
  // "en bloc" is joined by a no-break space, so a narrow row never splits it (as the vote page's heading).
  confirmEnBloc: {
    title: 'Confirmation vote, en bloc',
    what: 'The Senate’s final vote on whether to approve a group of nominees together, in one vote instead of one for each. They need a simple majority.',
    yea: 'confirm', nay: 'reject',
  },
  clotureEnBloc: {
    title: 'Cloture on nominations, en bloc',
    what: 'A vote to end debate on a group of nominations taken up together, so the Senate can hold one confirmation vote on all of them.',
    yea: 'end debate', nay: 'keep debating',
  },
  cloture: {
    title: 'Cloture vote',
    what: 'A vote to end debate. On legislation it takes three-fifths of the Senate (60 votes when every seat is filled). If cloture fails, the measure stays stuck: this is how a filibuster is broken or kept.',
    yea: 'end debate', nay: 'keep debate going (blocking it for now)',
  },
  clotureProceed: {
    title: 'Cloture on starting debate',
    what: 'A vote to cut off debate on whether to even take up a bill. It usually needs 60 votes, so it is often the real test of whether a bill can get through the Senate.',
    yea: 'take up the bill', nay: 'block the bill from coming up',
  },
  proceed: {
    title: 'Motion to proceed',
    what: 'A vote on whether to start debating a measure. Winning it brings the measure to the floor; it does not pass it.',
    yea: 'start debate', nay: 'keep it off the floor',
  },
  discharge: {
    title: 'Motion to discharge',
    what: 'A vote to pull a measure out of committee and put it before the full Senate. It is the usual route for privileged measures such as war powers resolutions and regulation disapprovals.',
    yea: 'bring it to the floor', nay: 'leave it in committee',
  },
  table: {
    title: 'Motion to table',
    what: 'Tabling sets an item aside for good, which kills it. It is a common way to defeat an amendment or motion without an up-or-down vote on it.',
    yea: 'kill it (table it)', nay: 'keep it alive',
  },
  recommit: {
    title: 'Motion to recommit',
    what: 'Sends the bill back to committee, usually with instructions to change it. It is often the minority party’s attempt to amend or delay a bill.',
    yea: 'send it back to committee', nay: 'keep the bill moving',
  },
  amendment: {
    title: 'Amendment vote',
    what: 'A vote on changing the bill’s text. An amendment that passes becomes part of the bill, which still needs its own final vote.',
    yea: 'adopt the amendment', nay: 'reject the amendment',
  },
  order: {
    title: 'Point of order',
    what: 'A challenge to whether something follows Senate rules or the Budget Act, such as the "Byrd rule" limiting what a budget reconciliation bill can contain. Senators vote on the presiding officer’s ruling or on waiving the rule.',
    yea: null, nay: null,
  },
  motion: {
    title: 'Procedural motion',
    what: 'Usually a motion to waive budget rules so an amendment can be considered (which needs 60 votes), or a motion to accept the House’s version of a bill.',
    yea: null, nay: null,
  },
  veto: {
    title: 'Veto override',
    what: 'An attempt to pass a measure over the President’s veto. It needs two-thirds of senators voting, and the same in the House.',
    yea: 'override the veto', nay: 'sustain the veto',
  },
  impeachment: {
    title: 'Impeachment verdict',
    what: 'In an impeachment trial, conviction needs two-thirds of senators present.',
    yea: 'convict', nay: 'acquit',
  },
  cra: {
    title: 'Congressional Review Act resolution',
    what: 'Under the Congressional Review Act, Congress can cancel a recent federal regulation with a simple majority in both chambers plus the President’s signature. The agency is then barred from issuing a substantially similar rule.',
    yea: 'overturn the rule', nay: 'keep the rule',
  },
  war: {
    title: 'War powers resolution',
    what: 'Under the War Powers Resolution, Congress can direct the President to remove U.S. forces from hostilities it has not authorized. These measures are privileged, so any senator can force a vote.',
    yea: 'end the military action', nay: 'let the military action continue',
  },
  emergency: {
    title: 'Ending a national emergency',
    what: 'Under the National Emergencies Act, Congress can vote to end a national emergency the President declared, along with the powers that depend on it, such as some tariffs.',
    yea: 'end the emergency', nay: 'keep the emergency in place',
  },
  budgetResolution: {
    title: 'Budget resolution',
    what: 'Sets overall spending and revenue targets. It never goes to the President, but adopting it unlocks budget reconciliation, which lets a later bill pass the Senate with a simple majority instead of 60 votes.',
    yea: 'adopt the budget plan', nay: 'reject the budget plan',
  },
  resolution: {
    title: 'Resolution',
    what: 'States the view of the Senate (or of both chambers) or changes Senate rules. It does not go to the President or become law.',
    yea: 'agree to it', nay: 'oppose it',
  },
  passage: {
    title: 'Final passage',
    what: 'The Senate’s final vote on the measure itself. Once both chambers pass the same text, it goes to the President.',
    yea: 'pass it', nay: 'vote it down',
  },
  reconsider: { title: 'Motion to reconsider', what: 'A vote on whether to take an earlier vote again.', yea: null, nay: null },
  adjourn: { title: 'Motion to adjourn', what: 'A vote on whether to end the day’s session.', yea: null, nay: null },
  nominationOther: { title: 'Vote on a nomination', what: 'A procedural vote on a nomination.', yea: null, nay: null },
  nominationOtherEnBloc: { title: 'Vote on nominations, en bloc', what: 'A procedural vote on a group of nominations taken up together.', yea: null, nay: null },
  other: { title: 'Roll-call vote', what: '', yea: null, nay: null },
};

// House roll calls, keyed by the pipeline's vote kind (v.k): [title, what, yea, nay], where yea and
// nay finish the sentence "Voted to ...". CRA and national-emergency votes reuse the Senate text,
// which describes both chambers.
const GUIDE_HOUSE = Object.fromEntries(Object.entries({
  speaker: ['Election of the Speaker', 'Members vote by name for Speaker, and the winner needs a majority of the votes cast for a named candidate, so "present" votes do not count.', null, null],
  houseRules: ['Rules of the House', 'On its first day the House adopts the rules that govern its procedures for the two-year Congress.', 'adopt the rules package', 'reject the rules package'],
  rule: ['Rule for debate', 'A resolution from the Rules Committee that sets how one or more bills will be debated and which amendments are allowed; adopting it does not pass the bills, and if it fails they cannot come up on those terms.', 'adopt the rule (allow the debate)', 'reject the rule'],
  previousQuestion: ['Previous question on a rule', 'A vote to end debate on a rule and vote on it as written; if it is defeated, opponents (usually the minority party) can offer their own amendment to the rule.', 'end debate and vote on the rule as written', 'open the rule to an amendment from its opponents'],
  consideration: ['Question of consideration', 'A vote on whether to take up a measure at all, typically forced when a member raises a point of order against it.', 'take it up', 'refuse to take it up'],
  passage: ['Final passage', 'The House’s vote on the measure itself after debate and any amendments; once both chambers pass the same text, it goes to the President.', 'pass it', 'vote it down'],
  suspension: ['Fast-track passage (suspension)', 'A shortcut for measures expected to have broad support: 40 minutes of debate, no amendments, and two-thirds of those voting must agree, though a measure that fails can return under a rule.', 'pass it', 'vote it down'],
  suspensionAgree: ['Fast-track resolution (suspension)', 'The same no-amendment, two-thirds procedure used to adopt a resolution, which states the position of the House (or of both chambers) and does not become law.', 'adopt it', 'reject it'],
  suspensionConcur: ['Accepting Senate changes (suspension)', 'Agrees to the Senate’s changes under the fast-track procedure, which needs two-thirds of those voting; if it succeeds both chambers have passed the same text.', 'accept the Senate’s changes', 'reject the Senate’s changes'],
  concur: ['Accepting Senate changes', 'A vote to agree to the Senate’s version of a measure the House passed earlier; for a bill this is usually the last step before it goes to the President.', 'accept the Senate’s version', 'reject the Senate’s version'],
  conference: ['Conference report', 'A vote on the compromise text negotiated by House and Senate conferees, which cannot be amended.', 'adopt the compromise', 'reject the compromise'],
  veto: ['Veto override', 'An attempt to pass a measure over the President’s veto, which needs two-thirds of members voting in the House and then in the Senate.', 'override the veto', 'sustain the veto'],
  constitutionalAmendment: ['Constitutional amendment', 'A proposed amendment needs two-thirds of those voting in each chamber and ratification by three-fourths of the states, and it does not go to the President.', 'approve the proposed amendment', 'reject the proposed amendment'],
  amendment: ['Amendment vote', 'A vote on changing a bill’s text, usually taken in the Committee of the Whole, where the delegates from D.C. and the territories can also vote; the bill still needs its own passage vote.', 'adopt the amendment', 'reject the amendment'],
  recommit: ['Motion to recommit', 'The minority party’s last motion before final passage, which would send the bill back to committee; since 2021 it cannot carry amendments, and it rarely succeeds.', 'send the bill back to committee', 'keep the bill moving to a final vote'],
  // A recommit-kind vote whose question says "with Instructions" (explainVote picks this one).
  commitWithInstructions: ['Motion to commit with instructions', 'A motion to send the measure to a committee with instructions to change it; it rarely succeeds.', 'send it to committee with the proposed changes', 'keep it moving to a final vote'],
  table: ['Motion to table', 'Tabling sets a measure or motion aside without a direct vote on it, which in practice kills it.', 'kill it (table it)', 'keep it alive'],
  impeachTable: ['Motion to table impeachment', 'Any member can force a prompt vote on articles of impeachment, and tabling them ends the effort without a direct vote on impeaching.', 'set aside (table) the impeachment articles', 'keep the impeachment effort alive'],
  impeach: ['Impeachment', 'Impeachment needs a simple majority of the House and sends the case to the Senate for trial; it does not by itself remove anyone from office.', 'impeach', 'oppose impeachment'],
  discipline: ['Censure, reprimand or disapproval', 'A resolution formally rebuking a member, which takes a simple majority and does not remove the member from office (expulsion needs two-thirds).', 'rebuke the member', 'oppose the rebuke'],
  refer: ['Motion to refer', 'A vote to send a resolution, often a censure, to a committee such as Ethics instead of voting on it directly.', 'send it to committee', 'keep it on the floor for a direct vote'],
  discharge: ['Discharge motion', 'A way for a majority to bring a measure to the floor without the leadership’s agreement, used after 218 members sign a discharge petition or for privileged measures such as national-emergency resolutions.', 'force it to the floor', 'leave it in committee'],
  instruct: ['Motion to instruct negotiators', 'A non-binding instruction to the House members negotiating a final version with the Senate.', 'give the instructions', 'reject the instructions'],
  retainDivision: ['Vote on keeping part of a bill', 'Under the rule for this bill, the House voted separately on whether to keep each part (division) before the final passage vote.', 'keep that part', 'drop that part'],
  adjourn: ['Motion to adjourn', 'A vote on whether to end the day’s session, sometimes offered to delay pending business.', 'adjourn', 'stay in session'],
  reconsider: ['Motion to reconsider', 'A vote on whether to take an earlier vote again, often so a measure that failed can be brought back.', 'take the vote again', 'let the earlier result stand'],
  journal: ['Approving the Journal', 'A routine vote to approve the record of the previous day’s proceedings.', 'approve the Journal', 'oppose approving it'],
  war: ['War powers resolution', 'Under the War Powers Resolution members can force a vote directing the President to remove U.S. forces from hostilities Congress has not authorized; in the House these are usually concurrent resolutions, which are not sent to the President.', 'end the military action', 'let the military action continue'],
  resolution: ['Resolution', 'States the position of the House (or, for a concurrent resolution, of both chambers); it does not go to the President or become law.', 'adopt it', 'reject it'],
  budgetResolution: ['Budget resolution', 'Sets Congress’s overall spending and revenue targets without going to the President; when both chambers adopt the same version it can unlock budget reconciliation, which lets a later bill pass the Senate with a simple majority.', 'adopt the budget plan', 'reject the budget plan'],
}).map(([k, [title, what, yea, nay]]) => [k, { title, what, yea, nay }]));
GUIDE_HOUSE.cra = GUIDE.cra;
GUIDE_HOUSE.emergency = GUIDE.emergency;
GUIDE_HOUSE.other = GUIDE.other;

const isHouseVote = (v) => chamberOfVote(v?.id) === 'house';

function kindOf(v, bill) {
  const q = (v.q || '').trim().toLowerCase();
  const text = `${v.desc || ''} ${bill?.title || ''}`;
  if (v.cat === 'nomination') {
    const group = enBlocNominations(v).length > 0;
    if (q === 'on the nomination') return group ? 'confirmEnBloc' : 'confirm';
    if (q.includes('cloture')) return group ? 'clotureEnBloc' : 'clotureNomination';
    return group ? 'nominationOtherEnBloc' : 'nominationOther'; // e.g. a motion to reconsider an en-bloc vote
  }
  if (q.includes('cloture on the motion to proceed')) return 'clotureProceed';
  if (q.includes('cloture')) return 'cloture';
  if (q === 'on the motion to proceed') return 'proceed';
  if (q === 'on the motion to discharge') return 'discharge';
  if (q === 'on the motion to table') return 'table';
  if (q === 'on the motion to recommit') return 'recommit';
  if (q === 'on the amendment') return 'amendment';
  if (q === 'on the point of order' || q === 'on the decision of the chair') return 'order';
  if (q.includes('veto')) return 'veto';
  if (q.startsWith('guilty')) return 'impeachment';
  if (v.cat === 'passage') {
    if (CRA_RE.test(text)) return 'cra';
    if (WAR_RE.test(text)) return 'war';
    if (EMERGENCY_RE.test(text)) return 'emergency';
    if (q === 'on the concurrent resolution' && /budget/i.test(text)) return 'budgetResolution';
    if (q === 'on the resolution' || q === 'on the concurrent resolution') return 'resolution';
    return 'passage';
  }
  if (q === 'on the motion') return 'motion';
  if (q === 'on the motion to reconsider') return 'reconsider';
  if (q === 'on the motion to adjourn') return 'adjourn';
  return 'other';
}

/** {title, what, yea, nay} describing the vote in plain English. */
export function explainVote(v, bill) {
  if (isHouseVote(v)) {
    // The pipeline files any motion to commit as recommit; one with instructions carries changes.
    if (v.k === 'recommit' && /with instructions/i.test(v.q || '')) return GUIDE_HOUSE.commitWithInstructions;
    return GUIDE_HOUSE[v.k] || GUIDE_HOUSE.other;
  }
  return GUIDE[kindOf(v, bill)];
}

/** "Voted to confirm", "Voted to overturn the rule", "Did not vote", ... */
export function positionMeaning(v, pos, bill) {
  if (pos === '-') return 'Did not vote';
  if (pos === 'P') return 'Voted present';
  if (pos !== 'Y' && pos !== 'N') return '';
  if (isHouseVote(v) && (v.k === 'speaker' || v.cat === 'speaker')) {
    // The winner's voters are recorded as Yea and everyone else as Nay; the result names the winner.
    return pos === 'Y' ? `Voted for ${v.r}` : 'Voted for another candidate';
  }
  const guide = explainVote(v, bill);
  const phrase = pos === 'Y' ? guide.yea : guide.nay;
  return phrase ? `Voted to ${phrase}` : `Voted ${pos === 'Y' ? 'Yea' : 'Nay'}`;
}

const THRESHOLD = {
  senate: { '1/2': 'a simple majority', '3/5': 'three-fifths of the Senate (60 votes)', '2/3': 'two-thirds of senators voting' },
  house: { '1/2': 'a simple majority of members voting (a tie fails)', '3/5': 'three-fifths of members voting', '2/3': 'two-thirds of members voting' },
};

/** What it took to win, in words. key: 'senate' | 'house'; kind: the House vote kind (v.k). */
export function thresholdText(req, key = 'senate', kind = null) {
  if (kind === 'speaker') return 'a majority of the votes cast for a named candidate';
  return (THRESHOLD[key] || THRESHOLD.senate)[req] || req || 'a majority';
}
