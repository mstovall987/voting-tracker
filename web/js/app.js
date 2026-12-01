// App shell: hash router, navigation state and the data-sources footer.

import { h, loading, errorBox, timeAgo, fmtDate, hideTip, setChamberTopics, topicList } from './ui.js';
import { hideSeatCards } from './charts.js';
import { chamberData } from './data.js';
import { CHAMBERS, PLACE_NAMES } from './chambers.js';
import * as home from './views/home.js';
import { renderSenators } from './views/senators.js';
import { renderSenator } from './views/senator.js';
import { renderLegislation } from './views/legislation.js';
import { renderVotes } from './views/votes.js';
import { renderBill } from './views/bill.js';
import { renderVote } from './views/vote.js';
import { renderTopics, renderTopic } from './views/topics.js';
import { renderCompare } from './views/compare.js';
import { renderSoon } from './views/soon.js';

const main = document.getElementById('main');

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Each chamber gets the same pages under its own base ("#/senate", "#/house"). Views get the match
 * values and query (from "#/path?key=value", e.g. #/senate/votes?topic=health), plus the chamber key
 * as their last argument. A state page takes any two-letter code; the page decides what it shows.
 */
function chamberRoutes(c) {
  const key = c.key;
  const p = `^${escapeRe(c.base.slice(1))}`; // "#/senate" -> "^\/senate"
  return [
    { re: new RegExp(`${p}\\/?$`), section: 'home', view: () => home.render(null, key) },
    { re: new RegExp(`${p}\\/state\\/([A-Z]{2})$`), section: 'home', view: (m) => home.render(m[1], key) },
    { re: new RegExp(`${p}\\/${c.listPath}$`), section: c.listPath, view: () => renderSenators(key) },
    { re: new RegExp(`${p}\\/${c.memberPath}\\/([A-Z]\\d{6})$`), section: c.listPath, view: (m) => renderSenator(m[1], key) },
    { re: new RegExp(`${p}\\/compare$`), section: 'compare', view: (m, q) => renderCompare(q, key) },
    { re: new RegExp(`${p}\\/topics$`), section: 'topics', view: () => renderTopics(key) },
    { re: new RegExp(`${p}\\/topic\\/([a-z]+)$`), section: 'topics', view: (m) => renderTopic(m[1], key) },
    { re: new RegExp(`${p}\\/legislation(?:\\/([a-z]+))?$`), section: 'legislation', view: (m, q) => renderLegislation(m[1], q, key) },
    { re: new RegExp(`${p}\\/votes$`), section: 'votes', view: (m, q) => renderVotes(q, key) },
    { re: new RegExp(`${p}\\/bill\\/([a-z]+\\d+-\\d+)$`), section: 'legislation', view: (m) => renderBill(m[1], key) },
    { re: new RegExp(`${p}\\/vote\\/(${c.votePrefix}\\d+-\\d+-\\d+)$`), section: 'votes', view: (m) => renderVote(m[1], key) },
  ].map((r) => ({ ...r, chamber: key }));
}

const ROUTES = [
  ...Object.values(CHAMBERS).flatMap(chamberRoutes),
  { re: /^\/(president|states)$/, branch: (m) => m[1], view: (m) => renderSoon(m[1]) },
];

let navToken = 0;
let firstLoad = true;
let homeKey = null; // chamber of the last home page rendered (the map fast path only reuses that one)

const BRANCH_LABEL = { senate: 'Senate', house: 'House', president: 'President', states: 'States' };

function setNav(branch, section) {
  for (const a of document.querySelectorAll('.branch-nav a')) {
    const on = a.dataset.branch === branch;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const label = BRANCH_LABEL[branch] || 'Senate';
  document.getElementById('branch-current').textContent = label;
  // The switch's accessible name starts with the word it shows, so "click House" finds it by voice.
  document.querySelector('#branch-switch > summary').setAttribute('aria-label', `${label}: choose a branch of government`);
  document.getElementById('branch-switch').open = false;
  const sectionNav = document.getElementById('section-nav');
  const chamber = CHAMBERS[branch];
  sectionNav.hidden = !chamber;
  if (chamber && sectionNav.dataset.chamber !== branch) { // index.html ships the Senate's links
    sectionNav.replaceChildren(...chamber.sections.map(([id, label, path]) =>
      h('a', { href: `${chamber.base}${path}`, 'data-section': id }, label)));
    sectionNav.setAttribute('aria-label', `${chamber.label} sections`);
    sectionNav.dataset.chamber = branch;
  }
  for (const a of sectionNav.querySelectorAll('a')) {
    const on = a.dataset.section === section;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  revealNavLink(sectionNav, sectionNav.querySelector('a.active'));
}

// On a narrow screen the section nav scrolls sideways. app.css (640px and below) fades whichever edge
// cuts links off, over NAV_FADE pixels; the current section's link is kept clear of the fades.
const NAV_FADE = 36;
const phoneNav = matchMedia('(max-width: 640px)');

/** Marks the edges where the section nav cuts links off (cut-left, cut-right). */
function markNavEdges(nav) {
  const max = nav.scrollWidth - nav.clientWidth;
  nav.classList.toggle('cut-left', max > 1 && nav.scrollLeft > 1);
  nav.classList.toggle('cut-right', max > 1 && nav.scrollLeft < max - 1);
}

/**
 * Scrolls the section nav sideways, never the page, so that link is fully in view and clear of the
 * faded edges; a link already in view stays where it is, one out of view is centred.
 */
function revealNavLink(nav, link) {
  const max = nav.scrollWidth - nav.clientWidth;
  if (link && !nav.hidden && max > 1) {
    const fade = phoneNav.matches ? NAV_FADE : 0;
    const box = nav.getBoundingClientRect();
    const r = link.getBoundingClientRect();
    const left = box.left + (nav.scrollLeft > 1 ? fade : 0);
    const right = box.right - (nav.scrollLeft < max - 1 ? fade : 0);
    if (r.left < left || r.right > right) nav.scrollLeft += r.left + r.width / 2 - (box.left + box.width / 2);
  }
  markNavEdges(nav);
}

const hasTopic = (key, id) => topicList(key).some((t) => t.id === id);

/**
 * The same page in another chamber, when there is one: a state page (every place code has one in
 * each chamber; the Senate's for DC or a territory explains it has no senators), the member list,
 * compare (without the two picks), topics, a topic (if that chamber has it), legislation tabs, votes
 * and bill pages. Anything else (a member, a roll call) opens its overview.
 */
function samePlaceIn(toKey, fromKey, path, query) {
  const to = CHAMBERS[toKey];
  const from = CHAMBERS[fromKey];
  const [page, arg] = path.slice(from.base.length - 1).split('/').filter(Boolean);
  const keep = (names) => {
    const params = new URLSearchParams();
    for (const name of names) {
      const value = query[name];
      if (!value || (name === 'topic' && !hasTopic(toKey, value))) continue;
      params.set(name, value);
    }
    const text = params.toString();
    return text ? `?${text}` : '';
  };
  if (!page) return to.base;
  if (page === 'state') return PLACE_NAMES[arg] ? `${to.base}/state/${arg}` : to.base;
  if (page === from.listPath) return `${to.base}/${to.listPath}`;
  if (page === 'compare' || page === 'topics') return `${to.base}/${page}`;
  if (page === 'topic') return hasTopic(toKey, arg) ? `${to.base}/topic/${arg}` : `${to.base}/topics`;
  if (page === 'legislation') return `${to.base}/legislation${arg ? `/${arg}` : ''}${keep(['q', 'topic'])}`;
  if (page === 'votes') return `${to.base}/votes${keep(['key', 'topic'])}`;
  if (page === 'bill') return `${to.base}/bill/${arg}`;
  return to.base;
}

let linksFrom = [null, '', {}]; // the page the branch links were last pointed from

/**
 * Points the branch menu's chamber links at the same page in the other chamber. Topic checks use
 * the topic lists, so loadTopics() calls this again (for the current page) whenever a list arrives.
 */
function updateBranchLinks(chamberKey, path, query) {
  linksFrom = [chamberKey, path, query];
  for (const a of document.querySelectorAll('.branch-nav a[data-branch]')) {
    const key = a.dataset.branch;
    if (!CHAMBERS[key]) continue;
    a.setAttribute('href', chamberKey && chamberKey !== key ? samePlaceIn(key, chamberKey, path, query) : CHAMBERS[key].base);
  }
}

// Topic labels come from each chamber's meta.json. The Senate's start loading at startup; another
// chamber's the first time one of its pages opens (and again later if that failed), so Senate pages
// never wait on, or fetch, House files. Each page waits only for its own chamber's list.
// Resolves to true once that chamber's list is in, false when its meta could not be loaded.
const topicsLoaded = new Map();
function loadTopics(key) {
  if (!topicsLoaded.has(key)) {
    topicsLoaded.set(key, chamberData(key).meta().then((meta) => {
      setChamberTopics(key, meta.topics);
      updateBranchLinks(...linksFrom); // e.g. a topic page's link can now point at the same topic
      return true;
    }, () => {
      topicsLoaded.delete(key); // no data yet: the page itself shows how to build it
      return false;
    }));
  }
  return topicsLoaded.get(key);
}

const SITE_TITLE = 'Voting Tracker'; // the tab title until a page sets its own

/** The chamber whose section an address is in ("/house/…" is the House's), or null. */
function chamberOfPath(path) {
  return Object.values(CHAMBERS).find((c) => {
    const base = c.base.slice(1); // "#/house" -> "/house"
    return path === base || path.startsWith(`${base}/`);
  })?.key || null;
}

/**
 * An address in a chamber's section that is no page there (mistyped, or an outdated link): say so
 * inside that chamber, with links to its main pages. When the same address is a page in another
 * chamber (a Senate roll call opened under #/house/vote/…), link to that too.
 */
function notFoundPage(key, path, queryString) {
  const c = CHAMBERS[key];
  document.title = `Page not found · ${SITE_TITLE}`;
  const rest = path.slice(c.base.length - 1); // "/house/vote/s119-1-5" -> "/vote/s119-1-5"
  const other = Object.values(CHAMBERS).find((o) => o.key !== key
    && ROUTES.some((r) => r.chamber === o.key && r.re.test(`${o.base.slice(1)}${rest}`)));
  const para = (...children) => h('p', { style: { marginTop: '8px' } }, ...children);
  return h('div', { class: 'error-box' },
    h('h1', null, 'Page not found'),
    h('p', { class: 'ink-2', style: { marginTop: '8px' } },
      `There is no ${c.label} page at this address. It may be mistyped, or the link may be out of date.`),
    other ? para(h('a', { href: `${other.base}${rest}${queryString ? `?${queryString}` : ''}` }, `Open this address in the ${other.label} →`)) : null,
    para(c.sections.map(([, label, sub], i) => [i ? ' · ' : '', h('a', { href: `${c.base}${sub}` }, sub ? label : `${c.label} overview`)])));
}

async function route() {
  const raw = (location.hash || '#/senate').replace(/^#/, '') || '/senate';
  const [path, queryString = ''] = raw.split('?');
  const query = Object.fromEntries(new URLSearchParams(queryString));
  let route = null;
  let match = null;
  for (const r of ROUTES) {
    match = r.re.exec(path);
    if (match) { route = r; break; }
  }
  if (!route) {
    const key = chamberOfPath(path);
    if (!key) { // no chamber at all ("#/", "#/nothing"): the Senate's overview
      location.replace('#/senate');
      return;
    }
    route = { chamber: key, section: null, view: () => notFoundPage(key, path, queryString) };
  }
  hideTip();
  const chamber = route.chamber || null;
  setNav(chamber || route.branch(match), route.section || null);
  updateBranchLinks(chamber, path, query);
  if (chamber) main.dataset.chamber = chamber; else delete main.dataset.chamber;
  renderFooter(chamber || footerFor || 'senate');

  // Picking another state on the map updates the open page instead of rebuilding it.
  if (route.section === 'home' && homeKey === chamber && home.isMounted(chamber)) {
    home.selectState(match[1] || null, chamber);
    if (shown.token === navToken) shown.title = document.title; // the state's title is now the page's
    return;
  }

  const token = ++navToken;
  main.replaceChildren(loading());
  if (!firstLoad) window.scrollTo(0, 0);
  try {
    if (route.section === 'home') homeKey = chamber;
    // Without its own list, a chamber's pickers fall back to the Senate's (ui.js topicList).
    if (chamber && !(await loadTopics(chamber)) && chamber !== 'senate') await loadTopics('senate');
    if (token !== navToken) return; // a newer navigation started meanwhile: leave the title and page to it
    document.title = SITE_TITLE; // pages set their own; one that doesn't (not found) never keeps the last page's
    const node = await route.view(match, query);
    if (token !== navToken) { supersededViewDone(); return; } // a newer navigation won
    main.replaceChildren(node);
    shown = { token, title: document.title };
    enhance(main);
    if (!firstLoad) main.focus({ preventScroll: true });
  } catch (err) {
    console.error(err);
    if (token === navToken) {
      document.title = `Could not load this page · ${SITE_TITLE}`;
      main.replaceChildren(errorBox(err));
      shown = { token, title: document.title };
      if (!firstLoad) main.focus({ preventScroll: true });
    } else {
      supersededViewDone();
    }
  }
  firstLoad = false;
}

// The page on screen: the navigation that drew it and its tab title. Views set document.title when
// their data arrives, so one that a newer navigation has superseded can still set it late.
let shown = { token: 0, title: SITE_TITLE };

/**
 * A superseded navigation's view has finished, and may have set its own tab title: once the newer
 * page is on screen, put that page's title back. (One still loading sets its own when it renders.)
 */
function supersededViewDone() {
  if (shown.token === navToken) document.title = shown.title;
}

let footerFor = null; // chamber whose sources the footer shows
let footerToken = 0;

/** The footer names the current chamber's sources and how fresh its data is. */
async function renderFooter(key) {
  const token = ++footerToken; // the latest call wins, even when it keeps the footer that is showing
  if (key === footerFor) return;
  const chamber = CHAMBERS[key];
  const footer = document.getElementById('footer');
  try {
    const meta = await chamberData(key).meta();
    if (token !== footerToken) return; // the reader has moved to the other chamber
    footer.replaceChildren(h('div', { class: 'footer-grid' },
      h('div', { class: 'footer-about' },
        h('div', { class: 'footer-brand' }, 'Voting Tracker'),
        h('p', null, `Every ${chamber.label} vote and bill, rebuilt from free public records. Independent: not affiliated with Congress, any party or any campaign.`),
        h('p', { class: 'muted' }, `Data rebuilt ${timeAgo(meta.generatedAt)} · latest roll call ${fmtDate(meta.latestVote)}`)),
      h('div', { class: 'sources' }, meta.sources.map((src) =>
        h('div', null,
          h('div', null, h('a', { class: 'src-name', href: src.url, target: '_blank', rel: 'noopener' }, src.name)),
          h('div', null, src.what),
          h('div', { class: 'muted' }, `Checked ${timeAgo(src.checkedAt)}${src.changedAt ? ` · last changed ${timeAgo(src.changedAt)}` : ''}`))))));
    footerFor = key;
  } catch {
    if (token !== footerToken) return;
    footer.replaceChildren(h('div', null, key === 'senate' ? 'Data has not been built yet. Run ' : `${chamber.label} data has not been built yet. Run `,
      h('code', null, 'python -m pipeline update'), '.'));
    footerFor = null; // try again on the next page
  }
}

// ------------------------------------------------------------------ page polish

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** The header goes dark and translucent while it sits over a page's dark opening band. */
function updateHeaderTone() {
  if (main.querySelector(':scope > .loading')) return; // keep the current tone while loading
  const header = document.querySelector('.site-header');
  const stage = main.querySelector('.stage, .page-head');
  const onStage = Boolean(stage) && stage.getBoundingClientRect().bottom > header.offsetHeight + 4;
  header.classList.toggle('on-stage', onStage);
}

let revealer = null;
/** Cards and section titles drift up as they scroll into view. */
function setupReveal(root) {
  revealer?.disconnect();
  if (reducedMotion.matches || !('IntersectionObserver' in window)) return;
  const targets = [...root.querySelectorAll('.card, .section-head, .topic-grid, .kpis')].filter((el) => !el.closest('.stage'));
  let fired = false;
  revealer = new IntersectionObserver((entries) => {
    fired = true;
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('in');
        revealer.unobserve(entry.target);
      }
    }
  }, { rootMargin: '0px 0px -6% 0px' });
  targets.forEach((el) => { el.classList.add('reveal'); revealer.observe(el); });
  // Safety net: if the browser never reports visibility (e.g. a throttled background tab), show everything.
  setTimeout(() => { if (!fired) targets.forEach((el) => el.classList.add('in')); }, 1200);
}

function enhance(root) {
  setupReveal(root);
  requestAnimationFrame(updateHeaderTone);
  updateHeaderTone();
}

/** A soft light follows the cursor across cards (fine pointers only). */
function setupSpotlight() {
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest?.('.card, .senator-card, .topic-card, .stage .kpi');
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${e.clientX - r.left}px`);
    card.style.setProperty('--my', `${e.clientY - r.top}px`);
  }, { passive: true });
}

// ------------------------------------------------------------------ light / dark theme

function currentTheme() {
  return document.documentElement.dataset.theme
    || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}

function setupTheme() {
  const button = document.getElementById('theme-toggle');
  const label = () => button.setAttribute('aria-label', `Switch to ${currentTheme() === 'dark' ? 'light' : 'dark'} mode`);
  button.addEventListener('click', () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch { /* storage unavailable */ }
    label();
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', label);
  label();
}

function setupHeader() {
  // Sticky elements sit just below the header, whose height changes with screen width.
  const header = document.querySelector('.site-header');
  const syncHeight = () => document.documentElement.style.setProperty('--header-h', `${header.offsetHeight}px`);
  new ResizeObserver(syncHeight).observe(header);
  syncHeight();
  // The section nav: keep the current link in view when the width changes or the web font arrives
  // (both change how far the links reach), and refresh the faded edges as it scrolls.
  const nav = document.getElementById('section-nav');
  const showCurrent = () => revealNavLink(nav, nav.querySelector('a.active'));
  new ResizeObserver(showCurrent).observe(nav);
  document.fonts?.ready.then(showCurrent);
  nav.addEventListener('scroll', () => markNavEdges(nav), { passive: true });
  nav.addEventListener('focusin', (e) => { if (e.target.matches('a')) revealNavLink(nav, e.target); });
  const branch = document.getElementById('branch-switch');
  document.addEventListener('click', (e) => { // close the branch menu when clicking elsewhere
    if (branch.open && !branch.contains(e.target)) branch.open = false;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // A hover tip or a seat chart's card covers the page: Escape dismisses them, and focus stays put.
      hideTip();
      hideSeatCards();
      if (branch.open) { // close the branch menu; if focus was in it, it returns to the switch
        const inside = branch.contains(document.activeElement);
        branch.open = false;
        if (inside) branch.querySelector('summary').focus();
      }
    }
    // "/" jumps to the search box when one is on the page (and you're not already typing)
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    const search = document.querySelector('.search-input');
    if (e.key === '/' && !typing && search) {
      e.preventDefault();
      search.focus();
    }
  });
  // "Skip to content" moves focus to the page. Following its "#main" link would change the address,
  // which the router would take for a page (and open the Senate overview).
  document.querySelector('.skip-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    main.focus();
  });
}

function start() {
  setupTheme();
  setupHeader();
  setupSpotlight();
  window.addEventListener('scroll', updateHeaderTone, { passive: true });
  // Topic labels are needed by every list. Start the Senate's now without waiting here: route() paints
  // the header straight away (so a House link never shows the Senate's), then waits for its own list.
  loadTopics('senate');
  window.addEventListener('hashchange', route);
  route();
}

start();
