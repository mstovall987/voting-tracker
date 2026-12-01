// U.S. maps. Senate: every state is split into its two seats, each filled with the party of the
// senator holding it. House: neutral states, each holding one dot per seat. Shapes come from the
// public-domain us-atlas TopoJSON (Census boundaries, pre-projected to a 975x610 Albers USA
// layout), decoded here directly.

import { s, h, showTip, moveTip, hideTip, PARTY_NAME, PARTY_PLURAL, STATE_NAMES, PLACE_NAMES, partyDot, fmtDate } from './ui.js';

const ATLAS_URL = 'https://cdn.jsdelivr.net/npm/us-atlas@3/states-albers-10m.json';
const NAME_TO_ABBR = Object.fromEntries(Object.entries(STATE_NAMES).map(([abbr, name]) => [name, abbr]));

// Small states also get a clickable box offshore; their shapes are hard to hit and label.
const CHICLETS = ['VT', 'NH', 'MA', 'RI', 'CT', 'NJ', 'DE', 'MD'];
const CHICLET = { x: 906, y0: 246, step: 26, w: 30, h: 19 };
// Nudge a few labels off awkward centroids (in map units).
const LABEL_NUDGE = { FL: [12, 6], LA: [-8, 2], MI: [10, 18], KY: [4, 2], ID: [0, 16], HI: [-10, 8], AK: [0, 0], WV: [-3, 3], VA: [6, 2], NY: [4, 0], CA: [-6, 0] };

let atlasPromise = null;
function loadAtlas() {
  if (!atlasPromise) {
    atlasPromise = fetch(ATLAS_URL).then((r) => {
      if (!r.ok) throw new Error(`Map shapes unavailable (HTTP ${r.status})`);
      return r.json();
    });
    atlasPromise.catch(() => { atlasPromise = null; });
  }
  return atlasPromise;
}

/** Minimal TopoJSON decoder for the states object -> [{name, rings: [[x,y]...][]}]. */
function decodeStates(topo) {
  const t = topo.transform;
  const arcs = topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([a, b]) => {
      if (!t) return [a, b];
      x += a;
      y += b;
      return [x * t.scale[0] + t.translate[0], y * t.scale[1] + t.translate[1]];
    });
  });
  const arcPoints = (i) => (i >= 0 ? arcs[i] : arcs[~i].slice().reverse());
  const ring = (indexes) => {
    const pts = [];
    indexes.forEach((i, k) => pts.push(...(k ? arcPoints(i).slice(1) : arcPoints(i))));
    return pts;
  };
  return topo.objects.states.geometries.map((g) => {
    const polygons = g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : [];
    return { name: g.properties?.name, rings: polygons.flatMap((p) => p.map(ring)) };
  });
}

function pathFor(rings) {
  return rings.map((r) => `M${r.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L')}Z`).join('');
}

function ringStats(r) {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < r.length; i++) {
    const [x1, y1] = r[i];
    const [x2, y2] = r[(i + 1) % r.length];
    const f = x1 * y2 - x2 * y1;
    area += f;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  area /= 2;
  return { area: Math.abs(area), cx: cx / (6 * area), cy: cy / (6 * area) };
}

function bbox(rings) {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const r of rings) for (const [x, y] of r) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

function tooltipFor(abbr, seats) {
  return [
    h('div', { class: 'tt-title' }, STATE_NAMES[abbr]),
    seats.map((x) => h('div', { class: 'tt-row' }, partyDot(x.party), h('span', null, x.name),
      h('span', { class: 'n' }, PARTY_NAME[x.party]))),
    h('div', { class: 'tt-note' }, 'Click to see what they have been up to'),
  ];
}

/** Two seat rectangles covering [x0..x1], split at the middle, clipped by the caller. */
function seatRects(seats, x0, y0, x1, y1) {
  const [a, b = a] = seats;
  const mid = (x0 + x1) / 2;
  const out = [
    s('rect', { x: x0 - 1, y: y0 - 1, width: mid - x0 + 1, height: y1 - y0 + 2, class: `fill-${a.party}` }),
    s('rect', { x: mid, y: y0 - 1, width: x1 - mid + 1, height: y1 - y0 + 2, class: `fill-${b.party}` }),
  ];
  if (a.party !== b.party) out.push(s('line', { x1: mid, x2: mid, y1: y0 - 1, y2: y1 + 1, class: 'seat-gap' }));
  return out;
}

/**
 * Keyboard marks shared by both maps. Each place has one keyboard stop (role=button), which select()
 * marks aria-pressed. A focused stop shows the hover outline; on the selected place, whose thicker
 * outline would cover that, a ring shows instead: an ink line set off from the outline by a gap.
 */
function keyboardMarks(outlines) {
  const ring = s('g', { class: 'focus-ring', 'aria-hidden': 'true' },
    s('path', { class: 'ring-line', d: '' }), s('path', { class: 'ring-gap', d: '' }));
  const stops = []; // [abbr, g]
  let chosen = null; // the selected place
  let focused = null; // the place whose stop has keyboard (not mouse) focus
  const paint = () => {
    const d = (focused && focused === chosen && outlines.get(focused)) || '';
    for (const path of ring.children) path.setAttribute('d', d);
  };
  return {
    ring,
    addStop(abbr, g) {
      stops.push([abbr, g]);
      g.addEventListener('focus', () => { focused = g.matches(':focus-visible') ? abbr : null; paint(); });
      g.addEventListener('blur', () => { focused = null; paint(); });
    },
    select(abbr) {
      chosen = abbr;
      for (const [code, g] of stops) g.setAttribute('aria-pressed', code === abbr ? 'true' : 'false');
      paint();
    },
  };
}

/** Places in name order (the order they are tabbed through); each is [name, element]. Painting is unaffected. */
const byPlaceName = (places) => places.sort((a, b) => a[0].localeCompare(b[0])).map(([, el]) => el);

/**
 * Draw the map into `container`. seatsByState: Map(abbr -> [senior, junior]).
 * Returns { select(abbr|null) }.
 */
export async function drawSenateMap(container, { seatsByState, onSelect }) {
  const topo = await loadAtlas();
  const states = decodeStates(topo);
  const svg = s('svg', {
    class: 'us-map', viewBox: '0 0 975 610', role: 'group',
    'aria-label': 'Map of the United States. Each state is split into its two Senate seats, colored by party.',
  });
  const defs = s('defs');
  const shapesLayer = s('g');
  const labelLayer = s('g', { 'aria-hidden': 'true' });
  const hoverOutline = s('path', { class: 'hover-outline', d: '' });
  const selectOutline = s('path', { class: 'sel-outline', d: '' });
  const outlines = new Map(); // abbr -> path data used for hover/selection outlines
  const groups = new Map();
  const keys = keyboardMarks(outlines);
  svg.append(defs, shapesLayer, labelLayer, keys.ring, selectOutline, hoverOutline);
  const places = []; // [name, element], appended at the end in name order

  function wire(g, abbr, seats, outlineD) {
    outlines.set(abbr, (outlines.get(abbr) || '') + outlineD); // small states: shape + offshore box
    groups.set(abbr, [...(groups.get(abbr) || []), g]);
    const enter = (e) => {
      hoverOutline.setAttribute('d', outlineD);
      if (e && e.clientX !== undefined) showTip(e.clientX, e.clientY, tooltipFor(abbr, seats));
    };
    g.addEventListener('pointerenter', enter);
    g.addEventListener('pointermove', (e) => moveTip(e.clientX, e.clientY));
    g.addEventListener('pointerleave', () => { hoverOutline.setAttribute('d', ''); hideTip(); });
    g.addEventListener('click', () => { hideTip(); onSelect(abbr); });
    // Only keyboard stops get focus listeners: Chromium makes any SVG element with one focusable.
    if (!g.hasAttribute('tabindex')) return;
    keys.addStop(abbr, g);
    g.addEventListener('focus', () => hoverOutline.setAttribute('d', outlineD));
    g.addEventListener('blur', () => hoverOutline.setAttribute('d', ''));
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelect(abbr);
      }
    });
  }

  for (const st of states) {
    const abbr = NAME_TO_ABBR[st.name];
    const d = pathFor(st.rings);
    const seats = abbr ? seatsByState.get(abbr) || [] : [];
    if (!seats.length) {
      places.push([st.name || '', s('path', { d, class: 'no-senators', 'aria-hidden': 'true' })]);
      continue;
    }
    const [x0, y0, x1, y1] = bbox(st.rings);
    const clipId = `clip-${abbr}`;
    defs.append(s('clipPath', { id: clipId }, s('path', { d })));
    const g = s('g', CHICLETS.includes(abbr)
      ? { class: 'state', 'data-state': abbr, 'aria-hidden': 'true' } // its box (below) is the keyboard stop
      : {
        class: 'state', tabindex: '0', role: 'button', 'data-state': abbr,
        'aria-label': `${STATE_NAMES[abbr]}: ${seats.map((x) => `${x.name}, ${PARTY_NAME[x.party]}`).join('; ')}`,
      },
    s('g', { 'clip-path': `url(#${clipId})` }, seatRects(seats, x0, y0, x1, y1)),
    s('path', { d, class: 'state-outline' }));
    places.push([STATE_NAMES[abbr], g]);
    wire(g, abbr, seats, d);

    if (!CHICLETS.includes(abbr)) {
      const biggest = st.rings.map(ringStats).sort((a, b) => b.area - a.area)[0];
      const [nx, ny] = LABEL_NUDGE[abbr] || [0, 0];
      labelLayer.append(s('text', {
        class: 'label', x: (biggest.cx + nx).toFixed(1), y: (biggest.cy + ny).toFixed(1),
        'text-anchor': 'middle', 'dominant-baseline': 'central',
      }, abbr));
    }
  }

  CHICLETS.forEach((abbr, i) => {
    const seats = seatsByState.get(abbr) || [];
    if (!seats.length) return;
    const x = CHICLET.x;
    const y = CHICLET.y0 + i * CHICLET.step;
    const clipId = `clip-box-${abbr}`;
    const box = `M${x},${y}h${CHICLET.w}v${CHICLET.h}h${-CHICLET.w}Z`;
    defs.append(s('clipPath', { id: clipId }, s('rect', { x, y, width: CHICLET.w, height: CHICLET.h, rx: 3 })));
    const g = s('g', {
      class: 'state chiclet', tabindex: '0', role: 'button', 'data-state': abbr,
      'aria-label': `${STATE_NAMES[abbr]}: ${seats.map((x2) => `${x2.name}, ${PARTY_NAME[x2.party]}`).join('; ')}`,
    },
    s('g', { 'clip-path': `url(#${clipId})` }, seatRects(seats, x, y, x + CHICLET.w, y + CHICLET.h)),
    s('rect', { x: x - 4, y: y - 3, width: CHICLET.w + 34, height: CHICLET.h + 6, fill: 'transparent' }));
    places.push([STATE_NAMES[abbr], g]);
    labelLayer.append(s('text', { class: 'chiclet-label', x: x + CHICLET.w + 6, y: y + CHICLET.h / 2, 'dominant-baseline': 'central' }, abbr));
    wire(g, abbr, seats, box);
  });
  shapesLayer.append(...byPlaceName(places));

  container.replaceChildren(svg);

  return {
    select(abbr) {
      svg.classList.toggle('has-selection', Boolean(abbr));
      for (const [code, gs] of groups) gs.forEach((g) => g.classList.toggle('selected', code === abbr));
      selectOutline.setAttribute('d', (abbr && outlines.get(abbr)) || '');
      keys.select(abbr);
    },
  };
}

// ------------------------------------------------------------------ House map

const PLACE_BY_NAME = Object.fromEntries(Object.entries(PLACE_NAMES).map(([abbr, name]) => [name, abbr]));
// Small northeastern states and DC hold their dots in a box offshore, north to south.
const HOUSE_BOXED = ['VT', 'NH', 'MA', 'RI', 'CT', 'NJ', 'DE', 'MD', 'DC'];
const DOT = { step: 11, r: 4.8, margin: 2.4 }; // map units: dot spacing, dot radius, least clearance inside a border
const HOUSE_BOX = { x: 884, y0: 222, per: 4, pad: 4, gap: 5 }; // the offshore column (east of the coast there)
const PARTY_RANK = { D: 0, I: 1, R: 2 };

/**
 * Dot positions for one state's n seats: a tidy block (rows of `step`, the last row centred,
 * possibly sheared to follow a slanted state) whose dots all sit at least `margin` inside the
 * outline, as near the anchor as possible; failing that, the n free lattice points nearest the
 * anchor. Returned left to right (then top to bottom), so party groups read left to right.
 */
function seatBlock(rings, n, anchor, { step, margin }) {
  const half = step / 2; // lattice of half steps, aligned on the anchor
  const [x0, y0, x1, y1] = bbox(rings);
  const iMin = Math.floor((x0 - anchor[0]) / half) - 1;
  const jMin = Math.floor((y0 - anchor[1]) / half) - 1;
  const W = Math.ceil((x1 - anchor[0]) / half) + 2 - iMin;
  const H = Math.ceil((y1 - anchor[1]) / half) + 2 - jMin;
  const X = (i) => anchor[0] + (i + iMin) * half;
  const Y = (j) => anchor[1] + (j + jMin) * half;
  const inside = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) { // even-odd scanline fill of each lattice row
    const y = Y(j);
    const xs = [];
    for (const r of rings) {
      for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
        const [xa, ya] = r[a];
        const [xb, yb] = r[b];
        if ((ya > y) !== (yb > y)) xs.push(xa + ((y - ya) * (xb - xa)) / (yb - ya));
      }
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const ia = Math.max(0, Math.ceil((xs[k] - X(0)) / half));
      const ib = Math.min(W - 1, Math.floor((xs[k + 1] - X(0)) / half));
      for (let i = ia; i <= ib; i++) inside[j * W + i] = 1;
    }
  }
  const free = inside.slice(); // inside and at least `margin` from every edge
  for (const r of rings) {
    for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
      const [xa, ya] = r[b];
      const [xb, yb] = r[a];
      const dx = xb - xa;
      const dy = yb - ya;
      const len = dx * dx + dy * dy;
      const ia = Math.max(0, Math.floor((Math.min(xa, xb) - margin - X(0)) / half));
      const ib = Math.min(W - 1, Math.ceil((Math.max(xa, xb) + margin - X(0)) / half));
      const ja = Math.max(0, Math.floor((Math.min(ya, yb) - margin - Y(0)) / half));
      const jb = Math.min(H - 1, Math.ceil((Math.max(ya, yb) + margin - Y(0)) / half));
      for (let j = ja; j <= jb; j++) {
        for (let i = ia; i <= ib; i++) {
          const k = j * W + i;
          if (!free[k]) continue;
          const px = X(i);
          const py = Y(j);
          const t = len ? Math.max(0, Math.min(1, ((px - xa) * dx + (py - ya) * dy) / len)) : 0;
          if (Math.hypot(px - xa - t * dx, py - ya - t * dy) < margin) free[k] = 0;
        }
      }
    }
  }
  const ok = (i, j) => i >= 0 && j >= 0 && i < W && j < H && free[j * W + i] === 1;
  const ci = -iMin; // the anchor's lattice node
  const cj = -jMin;
  // Candidate blocks in lattice offsets: c columns by r rows, a little wider than tall by choice,
  // full rows preferred, and an optional shear of half a step per row for slanted states.
  const shapes = [];
  const sq = Math.sqrt(n);
  for (let c = Math.max(1, Math.floor(sq / 2)); c <= Math.min(n, Math.ceil(sq * 2.2)); c++) {
    const r = Math.ceil(n / c);
    const q = n - (r - 1) * c;
    for (const shear of r > 2 ? [0, 1, -1] : [0]) {
      const offs = [];
      for (let m = 0; m < r; m++) {
        const k = m === r - 1 ? q : c;
        const sx = shear * (m - Math.floor((r - 1) / 2));
        for (let t = 0; t < k; t++) offs.push([2 * t - (k - 1) + sx, 2 * m - (r - 1)]);
      }
      shapes.push({ offs, cost: (Math.abs(Math.log(c / r / 1.25)) * 1.2 + (c - q) * 0.35 + Math.abs(shear) * 0.8) * step });
    }
  }
  let best = null;
  const reach = Math.ceil(70 / half);
  for (const shape of shapes) {
    for (let dj = -reach; dj <= reach; dj++) {
      for (let di = -reach; di <= reach; di++) {
        const cost = Math.hypot(di, dj) * half + shape.cost;
        if (best && cost >= best.cost) continue;
        if (shape.offs.every(([ox, oy]) => ok(ci + di + ox, cj + dj + oy))) best = { cost, di, dj, offs: shape.offs };
      }
    }
  }
  let pts;
  if (best) {
    pts = best.offs.map(([ox, oy]) => [X(ci + best.di + ox), Y(cj + best.dj + oy)]);
  } else { // no block fits: the free points (a full step apart) nearest the anchor, squarish
    const cand = [];
    for (let j = (cj % 2 + 2) % 2; j < H; j += 2) {
      for (let i = (ci % 2 + 2) % 2; i < W; i += 2) {
        const dx = Math.abs(X(i) - anchor[0]);
        const dy = Math.abs(Y(j) - anchor[1]);
        const rank = free[j * W + i] ? 0 : inside[j * W + i] ? 1 : 2;
        cand.push([rank, Math.max(dx * 0.8, dy) + 0.01 * Math.hypot(dx, dy), X(i), Y(j)]);
      }
    }
    cand.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    pts = cand.slice(0, n).map(([, , x, y]) => [x, y]);
  }
  return pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
}

const houseLayouts = new Map(); // "seat counts" -> computed dot positions (the layout takes ~30 ms)

/** Dot positions per state for the given seat counts (Map abbr -> n), cached. */
function houseLayout(states, seatCounts) {
  const key = [...seatCounts].map(([abbr, n]) => `${abbr}${n}`).join();
  if (!houseLayouts.has(key)) {
    const layout = new Map();
    for (const st of states) {
      const abbr = PLACE_BY_NAME[st.name];
      const n = seatCounts.get(abbr) || 0;
      if (!n || HOUSE_BOXED.includes(abbr)) continue;
      const biggest = st.rings.map(ringStats).sort((a, b) => b.area - a.area)[0];
      layout.set(abbr, seatBlock(st.rings, n, [biggest.cx, biggest.cy], DOT));
    }
    houseLayouts.set(key, layout);
  }
  return houseLayouts.get(key);
}

/** Seats in dot order: Democrats, Independents, Republicans, then vacant seats; each by district. */
function dotOrder(seats) {
  const rank = (x) => (x.vacant ? 3 : PARTY_RANK[x.party] ?? 1);
  return [...seats].sort((a, b) => rank(a) - rank(b) || (a.district || 0) - (b.district || 0));
}

/** "52 seats · 43 D · 8 R · 1 I" (and "1 vacant"); a non-voting place reads "Non-voting delegate · D". */
function seatSummary(abbr, seats) {
  const held = seats.filter((x) => !x.vacant);
  const parts = ['D', 'R', 'I'].map((p) => [p, held.filter((x) => x.party === p).length]).filter(([, c]) => c);
  const vacant = seats.length - held.length;
  if (!STATE_NAMES[abbr]) {
    const role = held[0]?.role === 'Resident Commissioner' ? 'Resident Commissioner' : 'Delegate';
    return [`Non-voting ${role.toLowerCase()}`, ...parts.map(([p]) => p)].join(' · ');
  }
  return [`${seats.length} ${seats.length === 1 ? 'seat' : 'seats'}`, ...parts.map(([p, c]) => `${c} ${p}`),
    vacant ? `${vacant} vacant` : null].filter(Boolean).join(' · ');
}

/** Screen-reader name of a state on the House map: "California: 52 seats; 43 Democrats, 8 Republicans, 1 Independent". */
function seatAria(abbr, seats) {
  const held = seats.filter((x) => !x.vacant);
  const parts = ['D', 'R', 'I'].map((p) => [p, held.filter((x) => x.party === p).length]).filter(([, c]) => c)
    .map(([p, c]) => `${c} ${c === 1 ? PARTY_NAME[p] : PARTY_PLURAL[p]}`);
  const vacant = seats.length - held.length;
  if (vacant) parts.push(`${vacant} vacant`);
  if (!STATE_NAMES[abbr]) return `${PLACE_NAMES[abbr]}: one non-voting member, ${held.map((x) => `${x.name}, ${PARTY_NAME[x.party]}`).join('')}`;
  return `${PLACE_NAMES[abbr]}: ${seats.length} ${seats.length === 1 ? 'seat' : 'seats'}; ${parts.join(', ')}`;
}

function houseTip(abbr, seats, seat) {
  return [
    h('div', { class: 'tt-title' }, PLACE_NAMES[abbr]),
    h('div', { class: 'tt-row' }, h('span', { class: 'n' }, seatSummary(abbr, seats))),
    seat ? h('div', { class: 'tt-row tt-seat' },
      seat.vacant ? h('span', { class: 'dot party-V', 'aria-hidden': 'true' }) : partyDot(seat.party),
      h('span', { class: 'v' }, seat.vacant ? `${seat.seat} · vacant` : seat.name),
      h('span', { class: 'n' }, seat.vacant ? (seat.since ? `since ${fmtDate(seat.since)}` : '') : `${seat.party} · ${seat.seat}`)) : null,
    h('div', { class: 'tt-note' }, seats.length === 1 ? 'Click to see who holds the seat' : 'Click to see its representatives'),
  ];
}

/**
 * Draw the House map into `container`: states in a neutral fill, each holding one dot per seat
 * (Democrats, Independents, Republicans, then vacant seats as hollow rings), and an offshore box
 * for each small northeastern state and DC. seatsByState: Map(abbr -> seats), each a member row
 * (with party, district, seat, name) or a vacancy ({ vacant: true, seat, district, since });
 * DC's entry is its non-voting delegate. Hovering names the state and its split (and the member
 * under the pointer); click, Enter or Space calls onSelect(abbr). Returns { select(abbr|null) }.
 */
export async function drawHouseMap(container, { seatsByState, onSelect }) {
  const topo = await loadAtlas();
  const states = decodeStates(topo);
  const counts = new Map([...seatsByState].map(([abbr, seats]) => [abbr, seats.length]));
  const layout = houseLayout(states, counts);
  const svg = s('svg', {
    class: 'us-map house-map', viewBox: '0 0 975 610', role: 'group',
    'aria-label': 'Map of the United States with one dot for each House seat, colored by the party of the member who holds it. Small northeastern states and the District of Columbia are boxed on the right.',
  });
  const shapesLayer = s('g');
  const labelLayer = s('g', { 'aria-hidden': 'true' });
  const hoverOutline = s('path', { class: 'hover-outline', d: '' });
  const selectOutline = s('path', { class: 'sel-outline', d: '' });
  const outlines = new Map(); // abbr -> outline path data (state shape plus its box)
  const groups = new Map(); // abbr -> [g]
  const keys = keyboardMarks(outlines);
  svg.append(shapesLayer, labelLayer, keys.ring, selectOutline, hoverOutline);
  const places = []; // [name, element], appended at the end in name order

  const toMap = (e) => {
    const r = svg.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 975, ((e.clientY - r.top) / r.height) * 610];
  };

  /** dots: [[x, y, seat]] drawn in this group (for naming the member under the pointer). */
  function wire(g, abbr, seats, outlineD, dots) {
    outlines.set(abbr, (outlines.get(abbr) || '') + outlineD);
    groups.set(abbr, [...(groups.get(abbr) || []), g]);
    let shown = null;
    const seatAt = (e) => {
      const [px, py] = toMap(e);
      let best = null;
      let bestD = DOT.step * 0.7;
      for (const [x, y, seat] of dots) {
        const d = Math.hypot(x - px, y - py);
        if (d < bestD) { best = seat; bestD = d; }
      }
      return best;
    };
    const tip = (e) => {
      const seat = seatAt(e);
      if (seat !== shown || document.getElementById('tooltip').hidden) {
        shown = seat;
        showTip(e.clientX, e.clientY, houseTip(abbr, seats, seat));
      } else {
        moveTip(e.clientX, e.clientY);
      }
    };
    g.addEventListener('pointerenter', (e) => { hoverOutline.setAttribute('d', outlineD); shown = undefined; tip(e); });
    g.addEventListener('pointermove', tip);
    g.addEventListener('pointerleave', () => { hoverOutline.setAttribute('d', ''); hideTip(); });
    g.addEventListener('click', () => { hideTip(); onSelect(abbr); });
    // Only keyboard stops get focus listeners: Chromium makes any SVG element with one focusable.
    if (!g.hasAttribute('tabindex')) return;
    keys.addStop(abbr, g);
    g.addEventListener('focus', () => hoverOutline.setAttribute('d', outlineD));
    g.addEventListener('blur', () => hoverOutline.setAttribute('d', ''));
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelect(abbr);
      }
    });
  }

  const dot = (x, y, seat) => s('circle', {
    class: `seat-dot ${seat.vacant ? 'fill-V' : `fill-${seat.party}`}${seat.voting === false ? ' nonvoting-dot' : ''}`,
    cx: x.toFixed(1), cy: y.toFixed(1), r: DOT.r,
  });

  for (const st of states) {
    const abbr = PLACE_BY_NAME[st.name];
    const d = pathFor(st.rings);
    const seats = abbr ? dotOrder(seatsByState.get(abbr) || []) : [];
    if (!seats.length) {
      places.push([st.name || '', s('path', { d, class: 'state-shape no-seats', 'aria-hidden': 'true' })]);
      continue;
    }
    const boxed = HOUSE_BOXED.includes(abbr);
    const pts = boxed ? [] : layout.get(abbr) || [];
    const placed = pts.map(([x, y], i) => [x, y, seats[i]]);
    const g = s('g', boxed
      ? { class: 'state', 'data-state': abbr, 'aria-hidden': 'true' } // its box (below) is the keyboard stop
      : { class: 'state', tabindex: '0', role: 'button', 'data-state': abbr, 'aria-label': seatAria(abbr, seats) },
    s('path', { d, class: 'state-shape' }),
    placed.length ? s('g', { class: 'seat-dots' }, placed.map(([x, y, seat]) => dot(x, y, seat))) : null);
    places.push([PLACE_NAMES[abbr], g]);
    wire(g, abbr, seats, d, placed);
  }

  // offshore boxes, north to south: "NJ 12" beside rows of up to four dots
  let y = HOUSE_BOX.y0;
  for (const abbr of HOUSE_BOXED) {
    const seats = dotOrder(seatsByState.get(abbr) || []);
    if (!seats.length) continue;
    const { x, per, pad } = HOUSE_BOX;
    const rows = Math.ceil(seats.length / per);
    const w = per * DOT.step + 2 * pad;
    const hgt = rows * DOT.step + 2 * pad;
    const placed = seats.map((seat, i) => [x + pad + DOT.step * (i % per + 0.5), y + pad + DOT.step * (Math.floor(i / per) + 0.5), seat]);
    const box = `M${x},${y}h${w}v${hgt}h${-w}Z`;
    const g = s('g', { class: 'state chiclet', tabindex: '0', role: 'button', 'data-state': abbr, 'aria-label': seatAria(abbr, seats) },
      s('rect', { class: 'box-bg', x, y, width: w, height: hgt, rx: 4 }),
      s('g', { class: 'seat-dots' }, placed.map(([cx, cy, seat]) => dot(cx, cy, seat))),
      s('rect', { x: x - 4, y: y - 2, width: w + 46, height: hgt + 4, fill: 'transparent' }));
    places.push([PLACE_NAMES[abbr], g]);
    labelLayer.append(s('text', { class: 'chiclet-label', x: x + w + 6, y: y + hgt / 2, 'dominant-baseline': 'central' },
      abbr, STATE_NAMES[abbr] ? s('tspan', { class: 'box-n' }, ` ${seats.length}`) : null)); // phones show the code only
    wire(g, abbr, seats, box, placed);
    y += hgt + HOUSE_BOX.gap;
  }
  shapesLayer.append(...byPlaceName(places));

  container.replaceChildren(svg);

  return {
    select(abbr) {
      svg.classList.toggle('has-selection', Boolean(abbr));
      for (const [code, gs] of groups) gs.forEach((g) => g.classList.toggle('selected', code === abbr));
      selectOutline.setAttribute('d', (abbr && outlines.get(abbr)) || '');
      keys.select(abbr);
    },
  };
}
