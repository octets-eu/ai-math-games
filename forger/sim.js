'use strict';
// Forger, step 5 simulation. See design.md for the rules.
//
//   node sim.js check               exact tables against brute force
//   node sim.js tells [n]           what real strings of n flips look like
//   node sim.js detect [trials]     forger models against detectors, 20 flips, 5 strings
//   node sim.js length [trials]     string length
//   node sim.js lineup [trials]     how many strings in a lineup
//   node sim.js ladder [trials]     bot forger settings for the Spot ladder
//   node sim.js savvy [trials]      forgers who know the tells
//   node sim.js speed               cost of the in-game detector
//   node sim.js mixture [trials]    which mix of fakers the careful friend should assume
//
// A string of n flips is an integer: bit i is flip i, 1 = heads.

// ---------- core: the game will use the same code ----------

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Heads, switches (times the coin changes side) and the longest streak.
function stats(x, n) {
  let heads = 0, switches = 0, run = 0, longest = 0, prev = -1;
  for (let i = 0; i < n; i++) {
    const b = (x >>> i) & 1;
    heads += b;
    if (b === prev) run++; else { if (prev >= 0) switches++; run = 1; prev = b; }
    if (run > longest) longest = run;
  }
  return { heads, switches, longest };
}

// How many of the 2^n strings have each (switches, longest streak) pair. Index: s * (n + 1) + r.
function streakTable(n) {
  const W = n + 1;
  let cur = new Map([[1 * W * W + 1 * W + 0, 2]]); // key: run * W * W + longest * W + switches
  for (let i = 1; i < n; i++) {
    const next = new Map();
    const add = (k, c) => next.set(k, (next.get(k) || 0) + c);
    for (const [k, c] of cur) {
      const run = Math.floor(k / (W * W)), longest = Math.floor(k / W) % W, s = k % W;
      add((run + 1) * W * W + Math.max(longest, run + 1) * W + s, c);
      add(1 * W * W + longest * W + s + 1, c);
    }
    cur = next;
  }
  const table = new Float64Array(W * W);
  for (const [k, c] of cur) { const longest = Math.floor(k / W) % W, s = k % W; table[s * W + longest] += c; }
  return table;
}

// The same table for a bot forger: the probability of each (switches, longest streak) pair.
function botTable(n, p, cap, decay = 1) {
  const W = n + 1;
  let cur = new Map([[1 * W * W + 1 * W + 0, 1]]);
  for (let i = 1; i < n; i++) {
    const next = new Map();
    const add = (k, c) => { if (c) next.set(k, (next.get(k) || 0) + c); };
    for (const [k, c] of cur) {
      const run = Math.floor(k / (W * W)), longest = Math.floor(k / W) % W, s = k % W, sw = switchChance(run, p, cap, decay);
      add((run + 1) * W * W + Math.max(longest, run + 1) * W + s, c * (1 - sw));
      add(1 * W * W + longest * W + s + 1, c * sw);
    }
    cur = next;
  }
  const table = new Float64Array(W * W);
  for (const [k, c] of cur) { const longest = Math.floor(k / W) % W, s = k % W; table[s * W + longest] += c; }
  return table;
}

// The careful friend: how much likelier each pair is from a person faking than from a real coin.
// People faking: most switch too often, more so the longer the streak; some overdo the streaks.
// Each entry: weight, p, cap, decay (see botString). Chosen with the mixture stage.
const FAKERS = [[0.75, 0.6, Infinity, 0.8], [0.25, 0.35, Infinity, 1]];
function suspicionTable(n) {
  const real = streakTable(n), total = 2 ** n, sus = new Float64Array(real.length);
  const fake = new Float64Array(real.length);
  for (const [w, p, cap, decay] of FAKERS) { const t = botTable(n, p, cap, decay); for (let i = 0; i < t.length; i++) fake[i] += w * t[i]; }
  for (let i = 0; i < sus.length; i++) sus[i] = real[i] ? fake[i] / (real[i] / total) : 0;
  return sus;
}

// Chance that a detector ranking strings by score (higher = more suspicious) picks a string
// with this score out of a lineup with (k - 1) real strings, ties split evenly.
function pickChance(table, score, mine, n, k) {
  const total = 2 ** n;
  let below = 0, same = 0;
  for (let i = 0; i < table.length; i++) { if (!table[i]) continue; if (score[i] < mine) below += table[i]; else if (score[i] === mine) same += table[i]; }
  const A = below / total, E = same / total, m = k - 1;
  let p = 0, binom = 1;
  for (let j = 0; j <= m; j++) {
    p += binom * E ** j * A ** (m - j) / (j + 1);
    binom = binom * (m - j) / (j + 1);
  }
  return p;
}

// The detector: it picks the string whose (switches, longest streak) pair is rarest among real strings.
// Chance that it picks a string with this pair out of a lineup with (k - 1) real strings, ties split evenly.
function catchChance(table, n, s, r, k) {
  const total = 2 ** n, mine = table[s * (n + 1) + r];
  let more = 0, same = 0;
  for (const c of table) { if (c > mine) more += c; else if (c === mine) same += c; }
  const A = more / total, E = same / total, m = k - 1;
  let p = 0, binom = 1;
  for (let j = 0; j <= m; j++) {
    p += binom * E ** j * A ** (m - j) / (j + 1);
    binom = binom * (m - j) / (j + 1);
  }
  return p;
}

// A bot forger, after what people do when they try to look random: switch with chance p
// after a single flip, more often the longer the streak (decay < 1), and never let a streak grow past cap.
function switchChance(run, p, cap, decay = 1) { return run >= cap ? 1 : 1 - (1 - p) * decay ** (run - 1); }

function botString(rng, n, p, cap, decay = 1) {
  let b = rng() < 0.5 ? 1 : 0, run = 1, x = b;
  for (let i = 1; i < n; i++) {
    if (rng() < switchChance(run, p, cap, decay)) { b ^= 1; run = 1; } else run++;
    x |= b << i;
  }
  return x >>> 0;
}

function randomString(rng, n) {
  let x = 0;
  for (let i = 0; i < n; i++) if (rng() < 0.5) x |= 1 << i;
  return x >>> 0;
}

// The Spot ladder: bot settings for rounds 1 to 10, chosen with the ladder stage.
const LADDER = [[0.8, 3], [0.75, 3], [0.7, 3], [0.75, 4], [0.7, 4], [0.65, 4], [0.65, 5], [0.6, 4], [0.6, 5], [0.55, 4]];

// ---------- detectors: each gets the lineup's stats and returns the index it calls fake ----------

function pickBy(list, better, rng) {
  let best = [0];
  for (let i = 1; i < list.length; i++) {
    const c = better(list[i], list[best[0]]);
    if (c > 0) best = [i]; else if (c === 0) best.push(i);
  }
  return best[(rng() * best.length) | 0];
}

const DETECTORS = {
  // What a player can do by eye.
  streak: (L, ctx) => pickBy(L, (a, b) => b.longest - a.longest, ctx.rng),
  switches: (L, ctx) => pickBy(L, (a, b) => a.switches - b.switches, ctx.rng),
  eye: (L, ctx) => pickBy(L, (a, b) => (b.longest - a.longest) || (a.switches - b.switches), ctx.rng),
  // The in-game detector: rarest (switches, streak) pair.
  rarest: (L, ctx) => pickBy(L, (a, b) => ctx.table[b.switches * (ctx.n + 1) + b.longest] - ctx.table[a.switches * (ctx.n + 1) + a.longest], ctx.rng),
  // A careful friend who knows both mistakes people make.
  careful: (L, ctx) => pickBy(L, (a, b) => ctx.sus[a.switches * (ctx.n + 1) + a.longest] - ctx.sus[b.switches * (ctx.n + 1) + b.longest], ctx.rng),
  // Knows the bot's settings exactly: the best any detector can do against it.
  oracle: (L, ctx) => pickBy(L, (a, b) => ctx.lik(a.x) - ctx.lik(b.x), ctx.rng),
  // Against forgers who know the tells: pick the most ordinary-looking string.
  commonest: (L, ctx) => pickBy(L, (a, b) => ctx.table[a.switches * (ctx.n + 1) + a.longest] - ctx.table[b.switches * (ctx.n + 1) + b.longest], ctx.rng),
};

// Likelihood of a string under a bot forger, relative to a fair coin.
function botLikelihood(n, p, cap, decay = 1) {
  return x => {
    let l = 1, run = 1, prev = x & 1;
    for (let i = 1; i < n; i++) {
      const b = (x >>> i) & 1, sw = b !== prev, q = switchChance(run, p, cap, decay);
      l *= 2 * (sw ? q : 1 - q);
      if (l === 0) return 0;
      run = sw ? 1 : run + 1;
      prev = b;
    }
    return l;
  };
}

// ---------- forger models ----------

function model(name, n) {
  const m = name.match(/^bot\(([\d.]+),(\w+)(?:,([\d.]+))?\)$/);
  if (m) {
    const p = +m[1], cap = m[2] === 'inf' ? Infinity : +m[2], decay = m[3] ? +m[3] : 1;
    return { make: rng => botString(rng, n, p, cap, decay), lik: botLikelihood(n, p, cap, decay) };
  }
  if (name === 'random') return { make: rng => randomString(rng, n), lik: () => 1 };
  // Knows the tells and aims for the middle: 8 to 11 switches and a streak of 4 or 5.
  if (name === 'savvy') return { make: rng => { for (;;) { const x = randomString(rng, n), s = stats(x, n); if (s.switches >= 8 && s.switches <= 11 && s.longest >= 4 && s.longest <= 5) return x; } }, lik: () => 1 };
  // Overdoes it: a streak of 7 or more to look random.
  if (name === 'overdone') return { make: rng => { for (;;) { const x = randomString(rng, n); if (stats(x, n).longest >= 7) return x; } }, lik: () => 1 };
  throw new Error('unknown model ' + name);
}

// Share of rounds in which each detector picks the fake. k strings per lineup, one fake.
function catchRates(modelName, n, k, trials, detectors, seed = 1) {
  const rng = mulberry32(seed), table = streakTable(n), mod = model(modelName, n);
  const ctx = { rng, n, table, sus: suspicionTable(n), lik: mod.lik };
  const hits = Object.fromEntries(detectors.map(d => [d, 0]));
  for (let t = 0; t < trials; t++) {
    const pos = (rng() * k) | 0, L = [];
    for (let i = 0; i < k; i++) { const x = i === pos ? mod.make(rng) : randomString(rng, n); L.push({ x, ...stats(x, n) }); }
    for (const d of detectors) if (DETECTORS[d](L, ctx) === pos) hits[d]++;
  }
  for (const d of detectors) hits[d] /= trials;
  return hits;
}

// ---------- helpers ----------

const pct = x => (100 * x).toFixed(0) + '%';
const row = cells => '| ' + cells.join(' | ') + ' |';
function table(head, rows) {
  console.log(row(head));
  console.log(row(head.map(() => '---')));
  for (const r of rows) console.log(row(r));
}

function modelStats(modelName, n, trials = 20000) {
  const rng = mulberry32(7), mod = model(modelName, n);
  let s = 0, r = 0, h10 = 0, r4 = 0;
  for (let t = 0; t < trials; t++) { const st = stats(mod.make(rng), n); s += st.switches; r += st.longest; if (st.longest >= 4) r4++; if (Math.abs(st.heads - n / 2) <= 1) h10++; }
  return { switches: (s / trials).toFixed(1), longest: (r / trials).toFixed(1), streak4: pct(r4 / trials), even: pct(h10 / trials) };
}

// ---------- stages ----------

const stage = process.argv[2] || 'detect';
const arg = (i, d) => (process.argv[i] ? +process.argv[i] : d);

if (stage === 'check') {
  for (const n of [8, 12, 16, 20]) {
    const W = n + 1, brute = new Float64Array(W * W);
    for (let x = 0; x < 2 ** n; x++) { const s = stats(x, n); brute[s.switches * W + s.longest]++; }
    const dp = streakTable(n);
    let ok = true;
    for (let i = 0; i < brute.length; i++) if (brute[i] !== dp[i]) ok = false;
    console.log('streak table n=' + n + ': ' + (ok ? 'matches brute force' : 'MISMATCH'));
  }
  // catchChance against simulation, 20 flips, 5 strings
  const n = 20, k = 5, tab = streakTable(n), rng = mulberry32(3);
  for (const [s, r] of [[9, 4], [12, 3], [14, 3], [4, 8]]) {
    let hit = 0;
    const T = 100000;
    const mine = tab[s * (n + 1) + r];
    for (let t = 0; t < T; t++) {
      const cs = [mine];
      for (let i = 0; i < k - 1; i++) { const st = stats(randomString(rng, n), n); cs.push(tab[st.switches * (n + 1) + st.longest]); }
      const lo = Math.min(...cs), ties = cs.filter(c => c === lo).length;
      if (cs[0] === lo) hit += 1 / ties;
    }
    console.log('catchChance s=' + s + ' r=' + r + ': exact ' + pct(catchChance(tab, n, s, r, k)) + ', simulated ' + pct(hit / T));
  }
  {
    const bt = botTable(n, 0.6, 4), lik = botLikelihood(n, 0.6, 4), brute = new Float64Array(bt.length);
    for (let x = 0; x < 2 ** n; x++) { const s = stats(x, n); brute[s.switches * (n + 1) + s.longest] += lik(x) / 2 ** n; }
    let err = 0; for (let i = 0; i < bt.length; i++) err = Math.max(err, Math.abs(bt[i] - brute[i]));
    console.log('botTable(0.6,4) against brute force: max error ' + err.toExponential(1));
    const sus = suspicionTable(n), rng2 = mulberry32(5);
    for (const [s, r] of [[9, 4], [13, 3], [6, 8]]) {
      let hit = 0; const T = 100000, mine = sus[s * (n + 1) + r];
      for (let t = 0; t < T; t++) {
        const cs = [mine];
        for (let i = 0; i < k - 1; i++) { const st = stats(randomString(rng2, n), n); cs.push(sus[st.switches * (n + 1) + st.longest]); }
        const hi = Math.max(...cs), ties = cs.filter(c => c === hi).length;
        if (cs[0] === hi) hit += 1 / ties;
      }
      console.log('pickChance careful s=' + s + ' r=' + r + ': exact ' + pct(pickChance(tab, sus, mine, n, k)) + ', simulated ' + pct(hit / T));
    }
  }
  for (const [p, cap] of [[0.6, 4], [0.7, 3]]) {
    let sum = 0;
    const lik = botLikelihood(n, p, cap);
    for (let x = 0; x < 2 ** n; x++) sum += lik(x) / 2 ** n;
    console.log('bot(' + p + ',' + cap + ') likelihoods sum to ' + sum.toFixed(6));
  }
}

if (stage === 'tells') {
  const n = arg(3, 20), W = n + 1, tab = streakTable(n), total = 2 ** n;
  const byStreak = new Float64Array(W), bySwitch = new Float64Array(W);
  for (let s = 0; s < W; s++) for (let r = 0; r < W; r++) { byStreak[r] += tab[s * W + r] / total; bySwitch[s] += tab[s * W + r] / total; }
  console.log('Longest streak in ' + n + ' fair flips:');
  table(['Longest streak', 'Share', 'At least this long'], Array.from({ length: Math.min(W, 11) }, (_, r) => r).filter(r => r >= 1).map(r => [r, pct(byStreak[r]), pct(byStreak.slice(r).reduce((a, b) => a + b, 0))]));
  console.log('\nSwitches in ' + n + ' fair flips:');
  let cum = 0;
  table(['Switches', 'Share', 'This many or fewer'], Array.from({ length: n }, (_, s) => s).filter(s => s >= 4 && s <= 15).map(s => { cum = bySwitch.slice(0, s + 1).reduce((a, b) => a + b, 0); return [s, pct(bySwitch[s]), pct(cum)]; }));
  // most common pairs
  const pairs = [];
  for (let s = 0; s < W; s++) for (let r = 0; r < W; r++) if (tab[s * W + r]) pairs.push([s, r, tab[s * W + r] / total]);
  pairs.sort((a, b) => b[2] - a[2]);
  console.log('\nMost common (switches, longest streak) pairs:');
  table(['Switches', 'Longest streak', 'Share'], pairs.slice(0, 8).map(([s, r, p]) => [s, r, (100 * p).toFixed(1) + '%']));
  console.log('\nForger models, ' + n + ' flips: average switches, average longest streak, share with a streak of 4+, share with heads within 1 of even');
  table(['Model', 'Switches', 'Longest', 'Streak 4+', 'Even'], ['random', 'bot(0.6,inf)', 'bot(0.6,4)', 'bot(0.65,4)', 'bot(0.7,3)', 'savvy', 'overdone'].map(m => { const r = modelStats(m, n); return [m, r.switches, r.longest, r.streak4, r.even]; }));
}

if (stage === 'detect') {
  const trials = arg(3, 40000), dets = ['streak', 'switches', 'eye', 'rarest', 'careful', 'oracle'];
  console.log('20 flips, 5 strings, one fake. Share of rounds each detector picks the fake (chance: 20%).');
  table(['Forger', ...dets], ['random', 'bot(0.6,inf)', 'bot(0.6,5)', 'bot(0.6,4)', 'bot(0.65,4)', 'bot(0.7,3)', 'savvy', 'overdone'].map(m => { const r = catchRates(m, 20, 5, trials, dets); return [m, ...dets.map(d => pct(r[d]))]; }));
}

if (stage === 'length') {
  const trials = arg(3, 40000), dets = ['eye', 'rarest', 'oracle'];
  console.log('Forger bot(0.6,4), 5 strings. Share of rounds each detector picks the fake.');
  table(['Flips', ...dets], [12, 16, 20, 24, 30].map(n => { const r = catchRates('bot(0.6,4)', n, 5, trials, dets); return [n, ...dets.map(d => pct(r[d]))]; }));
}

if (stage === 'lineup') {
  const trials = arg(3, 40000);
  console.log('20 flips. Catch rate of the eye detector, and how many times chance that is.');
  const models = ['bot(0.6,4)', 'bot(0.65,4)', 'savvy'];
  table(['Strings', 'Chance', ...models], [3, 4, 5, 6].map(k => [k, pct(1 / k), ...models.map(m => { const c = catchRates(m, 20, k, trials, ['eye']).eye; return pct(c) + ' (' + (c * k).toFixed(1) + '×)'; })]));
}

if (stage === 'ladder') {
  const trials = arg(3, 20000), rows = [];
  for (const cap of [3, 4, 5, 6]) for (const p of [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8]) {
    const r = catchRates('bot(' + p + ',' + cap + ')', 20, 5, trials, ['eye', 'rarest', 'oracle']);
    rows.push([p, cap, pct(r.eye), pct(r.rarest), pct(r.oracle)]);
  }
  console.log('20 flips, 5 strings. Bot forger settings: switch chance p, longest streak allowed.');
  table(['p', 'Cap', 'Eye', 'Rarest', 'Oracle'], rows);
  console.log('\nThe Spot ladder: ten rounds, from obvious to subtle.');
  let sum = 0;
  table(['Round', 'p', 'Cap', 'Eye', 'Careful', 'Switches', 'Longest'], LADDER.map(([p, cap], i) => {
    const m = 'bot(' + p + ',' + cap + ')', r = catchRates(m, 20, 5, trials, ['eye', 'careful'], 11 + i), s = modelStats(m, 20);
    sum += r.eye;
    return [i + 1, p, cap, pct(r.eye), pct(r.careful), s.switches, s.longest];
  }));
  console.log('\nExpected score out of 10: eye ' + sum.toFixed(1) + ', guessing 2.0');
}

if (stage === 'savvy') {
  const trials = arg(3, 40000), dets = ['eye', 'rarest', 'careful', 'commonest'];
  console.log('20 flips, 5 strings. Forgers who know the tells.');
  table(['Forger', ...dets], ['bot(0.6,4)', 'random', 'savvy', 'overdone'].map(m => { const r = catchRates(m, 20, 5, trials, dets); return [m, ...dets.map(d => pct(r[d]))]; }));
  const n = 20, tab = streakTable(n), W = n + 1, total = 2 ** n;
  const sus = suspicionTable(n);
  console.log('\nIn-game detector (careful friend): chance it picks a string out of five, by switches and longest streak.');
  const rs = [2, 3, 4, 5, 6, 7, 8, 9];
  table(['Switches', ...rs.map(r => 'streak ' + r)], [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(s => [s, ...rs.map(r => (tab[s * W + r] ? pct(pickChance(tab, sus, sus[s * W + r], n, 5)) : '–'))]));
  let typ = 0;
  for (let i = 0; i < tab.length; i++) if (tab[i]) typ += (tab[i] / total) * pickChance(tab, sus, sus[i], n, 5);
  console.log('\nAverage over real strings: ' + pct(typ) + ' (should be 20%)');
}

if (stage === 'mixture') {
  const trials = arg(3, 20000), forgers = ['random', 'bot(0.6,4)', 'bot(0.6,inf,0.8)', 'bot(0.7,3)', 'savvy', 'overdone'];
  const rows = [], keep = FAKERS.slice();
  const name = ([w, p, c, d]) => w + '×bot(' + p + ',' + (c === Infinity ? 'inf' : c) + (d && d !== 1 ? ',' + d : '') + ')';
  for (const mix of [
    [[1, 0.65, 4, 1]],
    [[0.75, 0.65, 4, 1], [0.25, 0.35, Infinity, 1]],
    [[0.75, 0.6, Infinity, 0.7], [0.25, 0.35, Infinity, 1]],
    [[0.75, 0.6, Infinity, 0.8], [0.25, 0.35, Infinity, 1]],
    [[0.75, 0.55, Infinity, 0.7], [0.25, 0.4, Infinity, 1]],
  ]) {
    FAKERS.length = 0; FAKERS.push(...mix);
    rows.push([mix.map(name).join(' + '), ...forgers.map(m => pct(catchRates(m, 20, 5, trials, ['careful']).careful))]);
  }
  FAKERS.length = 0; FAKERS.push(...keep);
  console.log('20 flips, 5 strings. Careful friend under different assumed mixes of fakers.');
  table(['Assumed fakers', ...forgers], rows);
}

if (stage === 'speed') {
  const t0 = performance.now();
  let tab;
  for (let i = 0; i < 100; i++) tab = streakTable(20);
  const t1 = performance.now();
  let sus;
  for (let i = 0; i < 100; i++) sus = suspicionTable(20);
  const t2 = performance.now();
  for (let i = 0; i < 1000; i++) pickChance(tab, sus, sus[12 * 21 + 3], 20, 5);
  const t3 = performance.now();
  console.log('streakTable(20): ' + ((t1 - t0) / 100).toFixed(2) + ' ms; suspicionTable(20): ' + ((t2 - t1) / 100).toFixed(2) + ' ms; pickChance: ' + ((t3 - t2) / 1000).toFixed(3) + ' ms');
}
