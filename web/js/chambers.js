// Per-chamber settings and place names shared by the router, the data loader, the helpers and the
// views. Plain data with no imports: ui.js, data.js, search.js and voteguide.js all import this file,
// so it must never import any of them back (a circular import would read these values too early).

export const STATE_NAMES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho',
  IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina',
  ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas',
  UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia',
  WI: 'Wisconsin', WY: 'Wyoming',
};

/** The six places that each send one non-voting member to the House (no senators). */
export const TERRITORY_NAMES = {
  DC: 'District of Columbia', PR: 'Puerto Rico', GU: 'Guam', VI: 'U.S. Virgin Islands', AS: 'American Samoa',
  MP: 'Northern Mariana Islands',
};

/** Every place with a seat in either chamber: the 50 states plus the six above. */
export const PLACE_NAMES = { ...STATE_NAMES, ...TERRITORY_NAMES };

const WITH_THE = { DC: 'the District of Columbia', VI: 'the U.S. Virgin Islands', MP: 'the Northern Mariana Islands' };

/** ("s119-2-256", "s") -> { congress, session, roll }; null for another chamber's id or anything else. */
function voteParts(id, prefix) {
  const m = new RegExp(`^${prefix}(\\d+)-(\\d+)-(\\d+)$`).exec(String(id || ''));
  return m ? { congress: Number(m[1]), session: Number(m[2]), roll: Number(m[3]) } : null;
}

/**
 * The Clerk's { year, roll } for a House vote id, from the id alone: the Nth Congress first meets in
 * 1787 + 2N (the 119th in 2025), its 1st session that year and its 2nd session the next, and the Clerk
 * numbers roll calls per year. Null when the id is not a House vote id.
 */
function clerkRoll(id) {
  const p = voteParts(id, 'h');
  if (!p || p.congress < 1 || p.roll < 1 || (p.session !== 1 && p.session !== 2)) return null;
  return { year: 1787 + 2 * p.congress + p.session - 1, roll: p.roll };
}

export const CHAMBERS = {
  senate: {
    key: 'senate', label: 'Senate', fullName: 'U.S. Senate', base: '#/senate', dir: 'senate', listFile: 'senators.json',
    listPath: 'senators', memberPath: 'senator', votePrefix: 's', noun: 'senator', nouns: 'senators', Noun: 'Senator', Nouns: 'Senators',
    seats: 100, passedKey: 'passedSenate', passedStatus: 'passed_senate', billTypes: ['s', 'sres', 'sjres', 'sconres'], mainTypes: ['s', 'sjres'],
    sections: [['home', 'Overview', ''], ['senators', 'Senators', '/senators'], ['compare', 'Compare', '/compare'], ['topics', 'Topics', '/topics'], ['legislation', 'Legislation', '/legislation'], ['votes', 'Votes', '/votes']],
    places: STATE_NAMES, // codes that have seats in this chamber (state pages, pickers)
    nominations: true, // the Senate confirms nominees, so it has a "nominations" topic; the House does not
    hemicycleRows: 6, // seat-chart rows
    tallyMinSeats: 100, // ui.js tallyBar(v, { minSeats }): Senate bars are drawn against all 100 seats
    officialSite: 'senate.gov',
    /** Official roll-call page for a Senate vote id ("s119-1-7"); null for anything else. */
    officialVoteUrl(id) {
      const p = voteParts(id, 's');
      return p ? `https://www.senate.gov/legislative/LIS/roll_call_votes/vote${p.congress}${p.session}/vote_${p.congress}_${p.session}_${String(p.roll).padStart(5, '0')}.htm` : null;
    },
    officialVoteXml(id) {
      const p = voteParts(id, 's');
      return p ? `https://www.senate.gov/legislative/LIS/roll_call_votes/vote${p.congress}${p.session}/vote_${p.congress}_${p.session}_${String(p.roll).padStart(5, '0')}.xml` : null;
    },
  },
  house: {
    key: 'house', label: 'House', fullName: 'U.S. House of Representatives', base: '#/house', dir: 'house', listFile: 'representatives.json',
    listPath: 'representatives', memberPath: 'representative', votePrefix: 'h', noun: 'representative', nouns: 'representatives', Noun: 'Representative', Nouns: 'Representatives',
    seats: 435, passedKey: 'passedHouse', passedStatus: 'passed_house', billTypes: ['hr', 'hres', 'hjres', 'hconres'], mainTypes: ['hr', 'hjres'],
    sections: [['home', 'Overview', ''], ['representatives', 'Representatives', '/representatives'], ['compare', 'Compare', '/compare'], ['topics', 'Topics', '/topics'], ['legislation', 'Legislation', '/legislation'], ['votes', 'Votes', '/votes']],
    places: PLACE_NAMES,
    nominations: false,
    hemicycleRows: 11,
    tallyMinSeats: 0, // House thresholds are shares of members voting, so bars fill to the members voting
    officialSite: 'clerk.house.gov',
    // The year comes from the vote id itself; a second argument (meta.congressStart) is accepted and
    // ignored, so callers written against the earlier (id, congressStart) form keep working.
    /** Clerk of the House page, e.g. https://clerk.house.gov/Votes/2025100 (year + roll number). */
    officialVoteUrl(id) {
      const v = clerkRoll(id);
      return v ? `https://clerk.house.gov/Votes/${v.year}${v.roll}` : null;
    },
    /** Clerk XML, e.g. https://clerk.house.gov/evs/2025/roll007.xml (3-digit roll number). */
    officialVoteXml(id) {
      const v = clerkRoll(id);
      return v ? `https://clerk.house.gov/evs/${v.year}/roll${String(v.roll).padStart(3, '0')}.xml` : null;
    },
  },
};

export const chamberOfVote = (id) => (String(id || '').startsWith('h') ? 'house' : 'senate');
export const chamberOfBill = (id) => (String(id || '').startsWith('h') ? 'house' : 'senate');

/** 1 -> "1st", 12 -> "12th", 23 -> "23rd". */
export function ordinal(n) {
  const v = Math.abs(n) % 100;
  return `${n}${v >= 11 && v <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[v % 10] || 'th'}`;
}

const isHouseMember = (m) => Boolean(m && (m.seat || (m.district !== undefined && m.district !== null)));

/** District number of a House member (0 for at-large and non-voting seats), from district or seat. */
function districtOf(m) {
  if (m.district !== undefined && m.district !== null) return Number(m.district) || 0;
  const d = /-(\d+)$/.exec(m.seat || '');
  return d ? Number(d[1]) : 0;
}

/** Short seat code: "CA-12", "AK-AL", "DC" for a representative; the state ("NY") for a senator. */
export function seatLabel(m) {
  if (!m) return '';
  if (m.seat) return m.seat;
  if (!isHouseMember(m)) return m.state || '';
  if (TERRITORY_NAMES[m.state]) return m.state;
  const d = districtOf(m);
  return `${m.state}-${d || 'AL'}`;
}

/**
 * The seat in words: "California’s 12th District", "Alaska, at large", "Delegate for the District of
 * Columbia", "Resident Commissioner for Puerto Rico"; for a senator, the state name.
 */
export function seatName(m) {
  if (!m) return '';
  const place = PLACE_NAMES[m.state] || m.state || '';
  if (!isHouseMember(m)) return STATE_NAMES[m.state] || place;
  if (TERRITORY_NAMES[m.state] || m.voting === false) {
    const role = m.role && m.role !== 'Representative' ? m.role : m.state === 'PR' ? 'Resident Commissioner' : 'Delegate';
    return `${role} for ${WITH_THE[m.state] || place}`;
  }
  const d = districtOf(m);
  return d ? `${place}’s ${ordinal(d)} District` : `${place}, at large`;
}
