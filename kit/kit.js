// Shared code of the Playable Math games. No DOM work runs until a function is called.
const $ = s => document.querySelector(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0');
const plural = (n, word, many = word + 's') => n + ' ' + (n === 1 ? word : many);

// Seeded random numbers: the same seed gives the same game on every device.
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

function randomSeed() {
  try { return crypto.getRandomValues(new Uint32Array(1))[0]; } catch { return (Math.random() * 2 ** 32) >>> 0; }
}

// Days: the player's local date, as in Wordle. Day 1 is the launch date.
const dateKey = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

function dayNumber(key, launch) {
  const [y, m, d] = key.split('-').map(Number), [ly, lm, ld] = launch.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ly, lm - 1, ld)) / 864e5) + 1;
}

function untilTomorrow(now = new Date()) {
  const s = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1) - now) / 1000);
  return pad(Math.floor(s / 3600)) + ':' + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60);
}

// Saving: one JSON object per game. Storage can be missing (data: URLs, some private modes), and the game must still work.
function loadStore(key, defaults) {
  try { return Object.assign(defaults, JSON.parse(localStorage.getItem(key))); } catch { return defaults; }
}

function saveStore(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* no storage: the game still works */ }
}

// Links: challenges travel in the URL fragment, binary codes as base64url.
const hashParams = () => new URLSearchParams(location.hash.slice(1));
const b64u = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

function clearHash() {
  if (!location.hash) return;
  try { history.replaceState(null, '', location.href.split('#')[0]); } catch { /* sandboxed: leave it */ }
}

// Sharing: the share sheet on phones, the clipboard elsewhere.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

async function shareText(text, copied = 'Copied to clipboard') {
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ text }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  toast((await copyText(text)) ? copied : 'Could not copy');
}

// Results for socials, the same shape in every game:
//   Avalanche #12 · 187 of 251
//   ⬜⬜⬜🟨🟥
//   https://… (only where the page has a public address)
function resultText({ game, number, line, grid, url = gameURL() }) {
  return [game + (number ? ' #' + number : '') + ' · ' + line, grid, url].filter(Boolean).join('\n');
}

const shareResult = r => shareText(resultText(r));

// The game's public address, without the fragment. None for local files, a local server or an embedded copy: nobody else can open those.
function gameURL() {
  if (!/^https?:$/.test(location.protocol) || /^(localhost|127\.)/.test(location.hostname)) return '';
  try { if (window.top !== window) return ''; } catch { return ''; }
  return location.href.split('#')[0];
}

let toastTimer = 0;
function toast(msg) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}
