// Scale check: N synthetic notes in an in-memory SQLite (same engine the browser runs).
// Usage: node scripts/bench.ts [N]
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { createEngine } from '../src/engine.ts';
import { generate } from '../src/seed.ts';

const N = Number(process.argv[2] ?? 100_000);
const sqlite3 = await sqlite3InitModule();
const e = createEngine(new sqlite3.oo1.DB(':memory:'));

let t = performance.now();
const notes = generate(N);
e.importNotes(notes);
console.log(`import ${N} notes: ${((performance.now() - t) / 1000).toFixed(1)} s`, e.stats());

function bench(label: string, fn: () => unknown, runs = 30) {
  fn(); // warm the statement cache
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    t = performance.now();
    fn();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const p = (q: number) => times[Math.floor(q * (times.length - 1))].toFixed(2);
  console.log(`${label.padEnd(44)} p50 ${p(0.5).padStart(7)} ms   p95 ${p(0.95).padStart(7)} ms`);
}

const hub = e.query('', null, 1).items.length && e.titles(notes[0].title, 1)[0].id;
const tag = e.tags(1)[0].tag;
let edit = 0;
bench('recent notes, first page (100)', () => e.query(''));
bench('recent notes, page 50 (keyset)', () => {
  let c = e.query('').cursor;
  for (let i = 0; i < 49; i++) c = e.query('', c).cursor;
}, 5);
bench('search common word "meeting"', () => e.query('meeting'));
bench('search 1-char "p"', () => e.query('p'));
bench('search 2-char prefix "pr"', () => e.query('pr'));
bench('search two words "design review"', () => e.query('design review'));
bench('search rare term', () => e.query('idea1a'));
bench(`tag filter #${tag}`, () => e.query('#' + tag));
bench('nested tag filter #area', () => e.query('#area'));
bench(`tag + text "#${tag} plan"`, () => e.query(`#${tag} plan`));
bench('[[ autocomplete "mee"', () => e.titles('mee'));
bench('open note + links/backlinks (hub)', () => (e.get(hub), e.links(hub)));
bench('tag cloud (top 200)', () => e.tags());
bench('save body (re-index tags/links/FTS)', () => e.saveBody(hub, notes[0].body + ' edit ' + edit++));
