'use strict';
// Copies the kit into every game, so each game stays one standalone HTML file.
//
//   node kit/sync.js           update the copies
//   node kit/sync.js --check   only report; exit 1 if a copy is out of date
//
// A game takes part by holding these marker lines, each on a line of its own:
//   /* kit:css start */ ... /* kit:css end */   inside its <style>
//   // kit:js start ... // kit:js end           inside its <script>, after 'use strict'
// Everything between a pair is replaced. Edit kit.css and kit.js, never the copies.

const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), check = process.argv.includes('--check');
const parts = [
  { file: 'kit.css', start: '/* kit:css start */', end: '/* kit:css end */' },
  { file: 'kit.js', start: '// kit:js start', end: '// kit:js end' },
].map(p => ({ ...p, body: fs.readFileSync(path.join(__dirname, p.file), 'utf8').trimEnd().split('\n') }));

const entries = fs.readdirSync(root, { withFileTypes: true });
const games = [
  ...entries.filter(d => d.isFile() && d.name.endsWith('.html')).map(d => d.name),
  ...entries.filter(d => d.isDirectory() && !d.name.startsWith('.') && !['kit', 'dist'].includes(d.name))
    .flatMap(d => fs.readdirSync(path.join(root, d.name)).filter(f => f.endsWith('.html')).map(f => path.join(d.name, f))),
];

let stale = 0;
for (const game of games) {
  const file = path.join(root, game), before = fs.readFileSync(file, 'utf8');
  const lines = before.split('\n'), notes = [];
  for (const p of parts) {
    const a = lines.findIndex(l => l.trim() === p.start), b = lines.findIndex(l => l.trim() === p.end);
    if (a < 0 && b < 0) { notes.push('no ' + p.file + ' markers'); continue; }
    if (a < 0 || b < a) throw new Error(game + ': broken ' + p.file + ' markers');
    const indent = lines[a].match(/^\s*/)[0];
    lines.splice(a + 1, b - a - 1, ...p.body.map(l => (l ? indent + l : l)));
  }
  const after = lines.join('\n');
  const state = after === before ? 'up to date' : check ? 'OUT OF DATE' : 'updated';
  if (after !== before) { stale++; if (!check) fs.writeFileSync(file, after); }
  console.log(game + ': ' + state + (notes.length ? ' (' + notes.join(', ') + ')' : ''));
}
if (check && stale) process.exit(1);
