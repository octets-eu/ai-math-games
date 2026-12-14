'use strict';
// Avalanche, step 5 simulation. See design.md for the rules.
//
//   node sim.js check                       sanity checks
//   node sim.js growth [days]               how many grains grow a good daily pile
//   node sim.js main [n] [g] [k] [days]     bot players under both scorings
//   node sim.js sweep [g] [days]            grid size x grains per day
//   node sim.js beamcheck [n] [g] [k] [days] does a wider beam find better results?
//
// n = cells per side, g = grains dropped while growing the pile, per cell, k = grains per day.

// ---------- core: the game will use the same code ----------

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// Neighbour table: 4 entries per cell (up, down, left, right), -1 at the edge.
function neighbours(n) {
  const nb = new Int32Array(n * n * 4).fill(-1);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x, b = i * 4;
    if (y > 0) nb[b] = i - n;
    if (y < n - 1) nb[b + 1] = i + n;
    if (x > 0) nb[b + 2] = i - 1;
    if (x < n - 1) nb[b + 3] = i + 1;
  }
  return nb;
}

// Drop one grain on cell i and let the pile settle. Returns the number of spills.
function drop(h, nb, i, stack) {
  if (++h[i] < 4) return 0;
  let spills = 0, sp = 0;
  stack[sp++] = i;
  while (sp > 0) {
    const j = stack[--sp], v = h[j];
    if (v < 4) continue;
    const t = v >> 2;
    h[j] = v & 3;
    spills += t;
    const b = j * 4;
    for (let k = 0; k < 4; k++) {
      const m = nb[b + k];
      if (m < 0) continue;
      const before = h[m];
      h[m] = before + t;
      if (before < 4 && before + t >= 4) stack[sp++] = m;
    }
  }
  return spills;
}

function growPile(n, nb, grains, rng) {
  const h = new Uint16Array(n * n), stack = new Int32Array(n * n);
  for (let g = 0; g < grains; g++) drop(h, nb, (rng() * n * n) | 0, stack);
  return h;
}

function dayPile(n, nb, g, day) {
  return growPile(n, nb, Math.round(g * n * n), mulberry32(hashString(`avalanche:${n}:${day}`)));
}

// ---------- helpers ----------

// Biggest avalanche one grain can start on this pile, and where.
function maxTrigger(h, nb, scratch, stack) {
  let best = 0, at = -1;
  for (let i = 0; i < h.length; i++) {
    if (h[i] !== 3) continue;
    scratch.set(h);
    const s = drop(scratch, nb, i, stack);
    if (s > best) { best = s; at = i; }
  }
  return { best, at };
}

function count3(h, nb, i) {
  let c = 0;
  for (let k = 0; k < 4; k++) { const m = nb[i * 4 + k]; if (m >= 0 && h[m] === 3) c++; }
  return c;
}

// Connected clusters of 3s: label per cell (-1 if not a 3) and cluster sizes.
function clusters3(h, nb) {
  const label = new Int32Array(h.length).fill(-1), sizes = [], q = [];
  for (let i = 0; i < h.length; i++) {
    if (h[i] !== 3 || label[i] >= 0) continue;
    const id = sizes.length; let size = 0;
    label[i] = id; q.length = 0; q.push(i);
    while (q.length) {
      const j = q.pop(); size++;
      for (let k = 0; k < 4; k++) {
        const m = nb[j * 4 + k];
        if (m >= 0 && h[m] === 3 && label[m] < 0) { label[m] = id; q.push(m); }
      }
    }
    sizes.push(size);
  }
  return { label, sizes };
}

const score = (spills, scoring) => scoring === 'biggest' ? Math.max(...spills) : spills.reduce((a, b) => a + b, 0);

// ---------- players: each returns the list of spills per drop ----------

function playRandom(h0, nb, k, rng, stack) {
  const h = h0.slice(), s = [];
  for (let d = 0; d < k; d++) s.push(drop(h, nb, (rng() * h.length) | 0, stack));
  return s;
}

// The cell in a cluster that has the most 3-neighbours: where a person would tap.
function heartOf(h, nb, label, id) {
  let at = -1, bestC = -1;
  for (let i = 0; i < h.length; i++) if (label[i] === id) { const c = count3(h, nb, i); if (c > bestC) { bestC = c; at = i; } }
  return at;
}

// A 2 that, once it becomes a 3, joins the most 3s into one cluster.
function bestPrime(h, nb, label, sizes) {
  let at = -1, bestJoin = -1;
  for (let i = 0; i < h.length; i++) {
    if (h[i] !== 2) continue;
    const ids = new Set();
    for (let k = 0; k < 4; k++) { const m = nb[i * 4 + k]; if (m >= 0 && label[m] >= 0) ids.add(label[m]); }
    let join = 1; for (const id of ids) join += sizes[id];
    if (join > bestJoin) { bestJoin = join; at = i; }
  }
  return at;
}

const largest = sizes => sizes.reduce((bi, s, i, a) => (s > a[bi] ? i : bi), 0);

// Eye: what a person sees. Tap the heart of the biggest cluster of 3s, every drop.
function playEye(h0, nb, k, stack) {
  const h = h0.slice(), s = [];
  for (let d = 0; d < k; d++) {
    const { label, sizes } = clusters3(h, nb);
    const at = sizes.length ? heartOf(h, nb, label, largest(sizes)) : bestPrime(h, nb, label, sizes);
    s.push(drop(h, nb, at < 0 ? 0 : at, stack));
  }
  return s;
}

// Eye-plan: a readable plan. Use the first k-1 grains to join clusters of 3s, then tap the biggest.
function playEyePlan(h0, nb, k, stack) {
  const h = h0.slice(), s = [];
  for (let d = 0; d < k; d++) {
    const { label, sizes } = clusters3(h, nb);
    let at = d < k - 1 ? bestPrime(h, nb, label, sizes) : -1;
    if (at < 0 && sizes.length) at = heartOf(h, nb, label, largest(sizes));
    s.push(drop(h, nb, at < 0 ? 0 : at, stack));
  }
  return s;
}

// Greedy: computes every drop exactly and takes the biggest avalanche right now. Superhuman reading, no planning.
function playGreedy(h0, nb, k, stack) {
  const h = h0.slice(), scratch = new Uint16Array(h.length), s = [];
  for (let d = 0; d < k; d++) {
    let at = 0, bestV = -1, bestP = -1;
    for (let i = 0; i < h.length; i++) {
      scratch.set(h);
      const v = drop(scratch, nb, i, stack), p = h[i] === 2 ? count3(h, nb, i) : -1;
      if (v > bestV || (v === bestV && p > bestP)) { bestV = v; bestP = p; at = i; }
    }
    s.push(drop(h, nb, at, stack));
  }
  return s;
}

// Planner: one step of lookahead. Each drop picks the cell that leaves the biggest avalanche
// within reach of the next grain. The last drop takes the biggest avalanche.
function playPlanner(h0, nb, k, scoring, stack) {
  const n2 = h0.length, h = h0.slice(), a = new Uint16Array(n2), b = new Uint16Array(n2), s = [];
  for (let d = 0; d < k; d++) {
    let at = 0, bestV = -1;
    for (let i = 0; i < n2; i++) {
      a.set(h);
      const v = drop(a, nb, i, stack);
      const pot = d < k - 1 ? maxTrigger(a, nb, b, stack).best : 0;
      const sofar = scoring === 'biggest' ? Math.max(v, ...s, 0) : s.reduce((x, y) => x + y, 0) + v;
      const value = scoring === 'biggest' ? Math.max(sofar, pot) : sofar + pot;
      if (value > bestV) { bestV = value; at = i; }
    }
    s.push(drop(h, nb, at, stack));
  }
  return s;
}

// Beam search: the "best found" solver. Keeps the W most promising sequences at every depth.
function playBeam(h0, nb, k, scoring, W, stack) {
  const n2 = h0.length, scratch = new Uint16Array(n2);
  let states = [{ h: h0.slice(), spills: [], value: 0 }];
  for (let d = 0; d < k; d++) {
    const last = d === k - 1, cand = [], seen = new Set();
    for (const st of states) {
      for (let i = 0; i < n2; i++) {
        const h = st.h.slice(), v = drop(h, nb, i, stack), spills = st.spills.concat(v);
        const sofar = score(spills, scoring);
        const key = Buffer.from(h.buffer).toString('latin1') + '|' + sofar;
        if (seen.has(key)) continue;
        seen.add(key);
        const pot = last ? 0 : maxTrigger(h, nb, scratch, stack).best;
        const value = scoring === 'biggest' ? Math.max(sofar, pot) : sofar + pot;
        cand.push({ h, spills, value, sofar });
      }
    }
    cand.sort((x, y) => y.value - x.value || y.sofar - x.sofar);
    states = cand.slice(0, W);
  }
  return states.reduce((x, y) => (score(y.spills, scoring) > score(x.spills, scoring) ? y : x)).spills;
}

// ---------- statistics ----------

const quantile = (xs, q) => { const a = [...xs].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(q * a.length))]; };
const median = xs => quantile(xs, 0.5);
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
const pct = x => `${Math.round(100 * x)}%`;
const row = cells => `| ${cells.join(' | ')} |`;

// ---------- stages ----------

function check() {
  const n = 11, nb = neighbours(n), stack = new Int32Array(n * n), rng = mulberry32(7);
  let totalSame = 0, biggestDiffers = 0;
  const trials = 500;
  for (let t = 0; t < trials; t++) {
    const pile = dayPile(n, nb, 3, 1000 + t);
    const cells = Array.from({ length: 5 }, () => (rng() * n * n) | 0);
    const totals = new Set(), biggests = new Set();
    for (let p = 0; p < 6; p++) {
      const order = [...cells].sort(() => rng() - 0.5), h = pile.slice();
      const s = order.map(c => drop(h, nb, c, stack));
      totals.add(score(s, 'total')); biggests.add(score(s, 'biggest'));
    }
    if (totals.size === 1) totalSame++;
    if (biggests.size > 1) biggestDiffers++;
  }
  console.log(`Same five cells dropped in six different orders, ${trials} trials:`);
  console.log(`- total spills identical in every order: ${totalSame}/${trials}`);
  console.log(`- biggest avalanche changes with the order: ${biggestDiffers}/${trials}`);
}

function growth(days = 200) {
  console.log(row(['n', 'g', 'mean height', '3s', 'best single grain: p10', 'median', 'p90', 'median / cells']));
  console.log(row(Array(8).fill('---')));
  for (const n of [9, 11, 13]) {
    const nb = neighbours(n), stack = new Int32Array(n * n), scratch = new Uint16Array(n * n);
    for (const g of [1, 1.5, 2, 2.5, 3, 5, 10]) {
      const hs = [], threes = [], trig = [];
      for (let day = 0; day < days; day++) {
        const h = dayPile(n, nb, g, day);
        hs.push(mean(h)); threes.push(h.filter(v => v === 3).length / h.length);
        trig.push(maxTrigger(h, nb, scratch, stack).best);
      }
      console.log(row([n, g, mean(hs).toFixed(2), pct(mean(threes)), quantile(trig, 0.1), median(trig), quantile(trig, 0.9), (median(trig) / (n * n)).toFixed(2)]));
    }
  }
}

function runPlayers(n, g, k, days, scoring, W = 20, randomPlays = 20) {
  const nb = neighbours(n), stack = new Int32Array(n * n);
  const res = { random: [], randomHit: [], eye: [], eyePlan: [], greedy: [], planner: [], best: [], msPlanner: [], msBeam: [] };
  for (let day = 0; day < days; day++) {
    const pile = dayPile(n, nb, g, day), rng = mulberry32(day + 1);
    let t = performance.now();
    const planner = score(playPlanner(pile, nb, k, scoring, stack), scoring);
    res.msPlanner.push(performance.now() - t);
    t = performance.now();
    const beam = score(playBeam(pile, nb, k, scoring, W, stack), scoring);
    res.msBeam.push(performance.now() - t);
    const eye = score(playEye(pile, nb, k, stack), scoring);
    const eyePlan = score(playEyePlan(pile, nb, k, stack), scoring);
    const greedy = score(playGreedy(pile, nb, k, stack), scoring);
    const best = Math.max(beam, planner, greedy, eye, eyePlan);
    const rand = Array.from({ length: randomPlays }, () => score(playRandom(pile, nb, k, rng, stack), scoring));
    res.random.push(mean(rand) / best);
    res.randomHit.push(rand.filter(r => r >= 0.5 * best).length / randomPlays);
    res.eye.push(eye / best); res.eyePlan.push(eyePlan / best); res.greedy.push(greedy / best);
    res.planner.push(planner / best); res.best.push(best);
  }
  return res;
}

function main(n = 11, g = 3, k = 5, days = 100) {
  console.log(`n=${n} g=${g} k=${k}, ${days} days. Scores as a share of the best found that day (median over days).\n`);
  console.log(row(['scoring', 'random', 'random reaching half of best', 'eye', 'eye-plan', 'greedy', 'planner', 'best: p10 / median / p90', 'ms planner', 'ms beam']));
  console.log(row(Array(10).fill('---')));
  for (const scoring of ['biggest', 'total']) {
    const r = runPlayers(n, g, k, days, scoring);
    console.log(row([scoring, pct(median(r.random)), pct(mean(r.randomHit)), pct(median(r.eye)), pct(median(r.eyePlan)), pct(median(r.greedy)), pct(median(r.planner)),
      `${quantile(r.best, 0.1)} / ${median(r.best)} / ${quantile(r.best, 0.9)}`, Math.round(median(r.msPlanner)), Math.round(median(r.msBeam))]));
  }
}

function sweep(g = 3, days = 40) {
  console.log(`biggest-avalanche scoring, g=${g}, ${days} days. Share of best found (median over days).\n`);
  console.log(row(['n', 'k', 'random', 'eye', 'eye-plan', 'greedy', 'planner', 'best: p10 / median / p90', 'best / cells', 'ms beam']));
  console.log(row(Array(10).fill('---')));
  for (const n of [9, 11, 13]) for (const k of [3, 5, 7]) {
    const r = runPlayers(n, g, k, days, 'biggest');
    console.log(row([n, k, pct(median(r.random)), pct(median(r.eye)), pct(median(r.eyePlan)), pct(median(r.greedy)), pct(median(r.planner)),
      `${quantile(r.best, 0.1)} / ${median(r.best)} / ${quantile(r.best, 0.9)}`, (median(r.best) / (n * n)).toFixed(1), Math.round(median(r.msBeam))]));
  }
}

function beamcheck(n = 11, g = 3, k = 5, days = 20) {
  const nb = neighbours(n), stack = new Int32Array(n * n);
  const widths = [5, 20, 60];
  const out = widths.map(() => []), ms = widths.map(() => []);
  for (let day = 0; day < days; day++) {
    const pile = dayPile(n, nb, g, day);
    widths.forEach((W, j) => {
      const t = performance.now();
      out[j].push(score(playBeam(pile, nb, k, 'biggest', W, stack), 'biggest'));
      ms[j].push(performance.now() - t);
    });
  }
  const top = out[0].map((_, d) => Math.max(...out.map(o => o[d])));
  console.log(`n=${n} g=${g} k=${k}, ${days} days, biggest-avalanche scoring.\n`);
  console.log(row(['beam width', 'days it found the top result', 'median share of top', 'median ms']));
  console.log(row(Array(4).fill('---')));
  widths.forEach((W, j) => console.log(row([W, `${out[j].filter((v, d) => v === top[d]).length}/${days}`, pct(median(out[j].map((v, d) => v / top[d]))), Math.round(median(ms[j]))])));
}

const [stage = 'check', ...args] = process.argv.slice(2);
const nums = args.map(Number);
({ check, growth, main, sweep, beamcheck })[stage](...nums);
