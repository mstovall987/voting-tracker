// Loads the JSON files written by the pipeline (web/data/...) and caches them for the session.

import { CHAMBERS } from './chambers.js';

const cache = new Map();
const readAt = new Map(); // path -> when its cached copy was requested (Date.now())

export function getJSON(path) {
  if (!cache.has(path)) {
    readAt.set(path, Date.now());
    const promise = fetch(`data/${path}`, { cache: 'no-cache' }).then((r) => {
      if (!r.ok) throw Object.assign(new Error(`Could not load data/${path} (HTTP ${r.status}).`), { status: r.status });
      return r.json();
    });
    promise.catch(() => cache.delete(path)); // allow a retry after a failure
    cache.set(path, promise);
  }
  return cache.get(path);
}

const SHARD_SIZE = 50; // must match pipeline/export.py
const LIST_MAX_AGE = 60_000; // ms: a list older than this is read again before it rules a file out

let shardList = null;
let shardListAt = 0;

/** The detail files that exist (bills/shards.json), or null if that list can't be loaded. */
function knownShards({ refresh = false } = {}) {
  if (!shardList || (refresh && Date.now() - shardListAt > LIST_MAX_AGE)) {
    cache.delete('bills/shards.json');
    shardListAt = Date.now();
    shardList = getJSON('bills/shards.json').then((names) => new Set(names), () => null);
  }
  return shardList;
}

/** The detail file a bill id lives in ("hr-219"), or null for an id that isn't a bill's. */
function shardName(id) {
  const m = /^([a-z]+)(\d+)-\d+$/.exec(id || '');
  return m ? `${m[1]}-${Math.floor(Number(m[2]) / SHARD_SIZE)}` : null;
}

/**
 * Whether bills/shards.json lists the detail file that would hold this bill: false for a number
 * past the last bill or an unknown type, null when the list can't be read. A tab left open across an
 * hourly update reads the list again (at most once a minute) before answering false.
 */
export async function billFileListed(id) {
  const name = shardName(id);
  if (!name) return false;
  let known = await knownShards();
  if (known && !known.has(name)) known = await knownShards({ refresh: true });
  return known ? known.has(name) : null;
}

/**
 * One bill's full record. Both chambers share these files (bills/detail/<type>-<number // 50>.json).
 * A bill missing from a copy of its file read over a minute ago (a tab left open across an hourly
 * update, which adds new bills to the newest file) is looked for once more in a fresh copy.
 */
export async function loadBill(id) {
  const name = shardName(id);
  if (!name || (await billFileListed(id)) === false) return null;
  const path = `bills/detail/${name}.json`;
  const first = getJSON(path);
  let shard = await first;
  if (!shard[id]) {
    if (cache.get(path) === first && Date.now() - (readAt.get(path) ?? 0) > LIST_MAX_AGE) cache.delete(path);
    const again = getJSON(path); // the fresh copy, or one another call has already asked for
    if (again !== first) shard = await again;
  }
  return shard[id] || null;
}

const chambers = new Map();

/** Data files for one chamber ('senate' | 'house'), under web/data/<dir>/. */
export function chamberData(key) {
  if (!chambers.has(key)) {
    const c = CHAMBERS[key];
    if (!c) throw new Error(`Unknown chamber: ${key}`);
    chambers.set(key, {
      key,
      meta: () => getJSON(`${c.dir}/meta.json`),
      members: () => getJSON(`${c.dir}/${c.listFile}`),
      votes: () => getJSON(`${c.dir}/votes.json`),
      recent: () => getJSON(`${c.dir}/recent.json`),
      topics: () => getJSON(`${c.dir}/topics.json`),
      billIndex: () => getJSON(`${c.dir}/bills/index.json`),
      member: (id) => getJSON(`${c.dir}/members/${id}.json`),
      bill: (id) => loadBill(id),
    });
  }
  return chambers.get(key);
}

export const senate = chamberData('senate');
senate.senators = senate.members; // the Senate's list file is senators.json
export const house = chamberData('house');

const byIdCache = new Map();
/** Map of bioguide id -> member summary (everyone who served this Congress), per chamber. */
export function membersById(key = 'senate') {
  if (!byIdCache.has(key)) {
    const promise = chamberData(key).members().then((list) => new Map(list.map((m) => [m.id, m])));
    promise.catch(() => byIdCache.delete(key));
    byIdCache.set(key, promise);
  }
  return byIdCache.get(key);
}

/** Map of bioguide id -> senator summary (everyone who served this Congress). */
export function senatorsById() {
  return membersById('senate');
}

const posCache = new Map();
/** Index of each member within that chamber's votes.json position strings. */
export function votePositionIndex(key = 'senate') {
  if (!posCache.has(key)) {
    const promise = chamberData(key).votes().then((data) => new Map(data.members.map((id, i) => [id, i])));
    promise.catch(() => posCache.delete(key));
    posCache.set(key, promise);
  }
  return posCache.get(key);
}
