// Random create/save/rename/delete sequences; after every step the derived indexes
// (tags, links, full-text) must match what the note bodies say. Failures print the seed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { cleanTitle, createEngine, extract, titleKey } from '../src/engine.ts';

const sqlite3 = await sqlite3InitModule();

// Small pools so titles collide, links dangle and renames hit linked notes often.
const TITLES = ['Alpha', 'alpha ', 'Beta', 'Gamma Ray', 'gamma  ray', 'C++ (x)', 'Épée', 'a.b*c', 'Delta', 'Zeta'];
const TAGS = ['#Work', '#work/q1', '#ideas', '#idées', '#x-1', '#123', 'not#tag'];
const WORDS = ['plan', 'review', 'café', 'cafe', 'notes', 'link', 'tag', '-', '"', 'AND'];

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function run(seed: number, steps: number) {
  const rand = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  const body = () =>
    Array.from({ length: Math.floor(rand() * 8) }, () => {
      const r = rand();
      if (r < 0.25) return pick(TAGS);
      if (r < 0.5) {
        const t = pick(TITLES);
        return pick([`[[${t}]]`, `[[${t}|alias]]`, `[[${t}#h]]`, `[[ ${t.toUpperCase()} ]]`]);
      }
      return pick(WORDS);
    }).join(pick([' ', '\n']));

  const db = new sqlite3.oo1.DB(':memory:');
  let clock = 1;
  const e = createEngine(db, () => clock++);
  const ids = () => db.selectValues('SELECT id FROM notes') as number[];

  function check(step: string) {
    const where = `seed=${seed} after ${step}`;
    const notes = db.selectObjects('SELECT id, title, title_key, body FROM notes') as { id: number; title: string; title_key: string; body: string }[];
    for (const n of notes) {
      assert.equal(n.title, cleanTitle(n.title), where);
      assert.equal(n.title_key, titleKey(n.title), where);
      const { tags, links } = extract(n.body);
      const dbTags = db.selectValues('SELECT tag FROM tags WHERE note_id = ? ORDER BY tag', [n.id]);
      assert.deepEqual(dbTags, [...tags].sort(), `${where}: tags of note ${n.id}`);
      const dbLinks = db.selectObjects('SELECT dst_key, label FROM links WHERE src = ? ORDER BY dst_key', [n.id]).map((r) => ({ ...r }));
      const want = [...links].map(([dst_key, label]) => ({ dst_key, label })).sort((a, b) => (a.dst_key < b.dst_key ? -1 : 1));
      assert.deepEqual(dbLinks, want, `${where}: links of note ${n.id}`);
      const backlinks = notes
        .filter((o) => o.id !== n.id && extract(o.body).links.has(n.title_key))
        .map((o) => o.id)
        .sort();
      assert.deepEqual(e.links(n.id).backlinks.map((b) => b.id).sort(), backlinks, `${where}: backlinks of ${n.id}`);
    }
    assert.equal(db.selectValue('SELECT count(*) FROM tags WHERE note_id NOT IN (SELECT id FROM notes)'), 0, where);
    assert.equal(db.selectValue('SELECT count(*) FROM links WHERE src NOT IN (SELECT id FROM notes)'), 0, where);
    // Throws if the full-text index disagrees with the notes table.
    db.exec(`INSERT INTO notes_fts(notes_fts, rank) VALUES ('integrity-check', 1)`);
  }

  for (let i = 0; i < steps; i++) {
    const r = rand();
    const existing = ids();
    if (r < 0.3 || existing.length === 0) {
      e.create(pick(TITLES), body());
      check(`create #${i}`);
    } else if (r < 0.6) {
      e.saveBody(pick(existing), body());
      check(`save #${i}`);
    } else if (r < 0.85) {
      const id = pick(existing);
      const oldKey = titleKey(e.get(id)!.title);
      const before = new Map(existing.map((x) => [x, [...extract(e.get(x)!.body).links.keys()].sort()]));
      const res = e.rename(id, pick(TITLES));
      if ('note' in res) {
        const newKey = titleKey(res.note.title);
        for (const x of existing) {
          // Every link to the old title now points at the new one; nothing else changes.
          const expected = [...new Set(before.get(x)!.map((k) => (k === oldKey ? newKey : k)))].sort();
          assert.deepEqual([...extract(e.get(x)!.body).links.keys()].sort(), expected, `seed=${seed} rename #${i} note ${x}`);
        }
      } else {
        assert.match(res.error, /already exists/, `seed=${seed} rename #${i}`);
      }
      check(`rename #${i}`);
    } else {
      e.remove(pick(existing));
      check(`remove #${i}`);
    }
  }
}

for (const seed of [1, 2, 3, 4, 5]) {
  test(`random operations keep tags, links and search in sync (seed ${seed})`, () => run(seed, 400));
}
