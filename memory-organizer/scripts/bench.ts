// Scale check: N synthetic notes in an in-memory SQLite (same engine the browser runs).
// Usage: node scripts/bench.ts [N]
// Each operation has a p50 budget (about 3x the measured time at 100k notes); any miss exits non-zero.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { createEngine } from '../src/engine.ts';
import { generate } from '../src/seed.ts';

const N = Number(process.argv[2] ?? 100_000);
const sqlite3 = await sqlite3InitModule();
const e = createEngine(new sqlite3.oo1.DB(':memory:'));

let t = performance.now();
const notes = generate(N);
e.importNotes(notes);
const importSec = (performance.now() - t) / 1000;
const failures: string[] = [];
if (importSec > 120) failures.push('import');
console.log(`import ${N} notes: ${importSec.toFixed(1)} s (budget 120 s)`, e.stats());

function bench(label: string, budgetMs: number, fn: () => unknown, runs = 30) {
  fn(); // warm the statement cache
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    t = performance.now();
    fn();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const p = (q: number) => times[Math.floor(q * (times.length - 1))].toFixed(2);
  const ok = Number(p(0.5)) <= budgetMs;
  if (!ok) failures.push(label);
  console.log(`${label.padEnd(44)} p50 ${p(0.5).padStart(7)} ms   p95 ${p(0.95).padStart(7)} ms   budget ${String(budgetMs).padStart(4)} ms ${ok ? 'ok' : 'OVER'}`);
}

const hub = e.query('', null, 1).items.length && e.titles(notes[0].title, 1)[0].id;
const tag = e.tags(1)[0].tag;
let edit = 0;
bench('recent notes, first page (100)', 3, () => e.query(''));
bench('recent notes, page 50 (keyset)', 75, () => {
  let c = e.query('').cursor;
  for (let i = 0; i < 49; i++) c = e.query('', c).cursor;
}, 5);
bench('search common word "meeting"', 15, () => e.query('meeting'));
bench('search 1-char "p"', 2, () => e.query('p'));
bench('search 2-char prefix "pr"', 10, () => e.query('pr'));
bench('search two words "design review"', 40, () => e.query('design review'));
bench('search rare term', 2, () => e.query('idea1a'));
bench(`tag filter #${tag}`, 5, () => e.query('#' + tag));
bench('nested tag filter #area', 5, () => e.query('#area'));
bench(`tag + text "#${tag} plan"`, 150, () => e.query(`#${tag} plan`));
bench('[[ autocomplete "mee"', 15, () => e.titles('mee'));
bench('open note + links/backlinks (hub)', 30, () => (e.get(hub), e.links(hub)));
bench('tag cloud (top 200)', 30, () => e.tags());
bench('save body (re-index tags/links/FTS)', 5, () => e.saveBody(hub, notes[0].body + ' edit ' + edit++));

if (failures.length) {
  console.error(`\nOver budget: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('\nAll operations within budget.');
