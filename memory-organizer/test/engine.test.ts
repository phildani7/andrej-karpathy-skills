import { test } from 'node:test';
import assert from 'node:assert/strict';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { createEngine, extract } from '../src/engine.ts';

const sqlite3 = await sqlite3InitModule();
function fresh() {
  let t = 1000;
  return createEngine(new sqlite3.oo1.DB(':memory:'), () => t++);
}
const titlesOf = (p: { items: { title: string }[] }) => p.items.map((i) => i.title);

test('extract: tags are case-insensitive, nested, and skip numbers/mid-word #', () => {
  const { tags, links } = extract('#Idea and #idea #area/work/ x#no #123 #v2 (#paren\n#ok-1 [[Note#Sec]]');
  assert.deepEqual(tags.sort(), ['area/work', 'idea', 'ok-1', 'v2']);
  assert.deepEqual([...links.keys()], ['note']);
});

test('extract: links with alias, heading and whitespace normalize to one key', () => {
  const { links } = extract('[[Big  Idea]] [[ big idea |alias]] [[Big Idea#h]] [[Other]] [[]]');
  assert.deepEqual([...links.entries()], [['big idea', 'Big  Idea'], ['other', 'Other']]);
});

test('create gives unique, cleaned titles', () => {
  const e = fresh();
  const a = e.create('Plan');
  const b = e.create('plan');
  const c = e.create('  [[x|y]]  ');
  assert.equal(e.get(a)!.title, 'Plan');
  assert.equal(e.get(b)!.title, 'plan 2');
  assert.equal(e.get(c)!.title, 'x y');
});

test('links: outgoing resolve by title, unresolved kept, backlinks show context', () => {
  const e = fresh();
  const hub = e.create('Hub');
  const a = e.create('A', 'intro\nsee [[hub]] for more\n[[Missing]]');
  e.create('B', '[[HUB|the hub]]');
  const out = e.links(a).outgoing;
  assert.deepEqual(out, [{ label: 'hub', id: hub }, { label: 'Missing', id: null }]);
  const back = e.links(hub).backlinks;
  assert.deepEqual(back.map((b) => b.title).sort(), ['A', 'B']);
  assert.equal(back.find((b) => b.title === 'A')!.context, 'see [[hub]] for more');
  // Creating the missing note resolves the dangling link with no re-save.
  const missing = e.create('missing');
  assert.equal(e.links(a).outgoing.find((l) => l.label === 'Missing')!.id, missing);
});

test('rename rewrites inbound links (alias + heading preserved) and rejects clashes', () => {
  const e = fresh();
  const target = e.create('Old Name', 'self link [[old name]]');
  const other = e.create('Other', 'x [[Old  Name|alias]] y [[old name#Part]] z [[Old Names]]');
  e.create('Taken');
  assert.deepEqual(e.rename(target, 'taken'), { error: 'A note named “taken” already exists' });
  const res = e.rename(target, 'New Name');
  assert.ok('note' in res);
  assert.equal(res.note.body, 'self link [[New Name]]');
  assert.equal(e.get(other)!.body, 'x [[New Name|alias]] y [[New Name#Part]] z [[Old Names]]');
  assert.deepEqual(e.links(target).backlinks.map((b) => b.id), [other]);
  // Case-only rename keeps links as-is (they still resolve).
  e.rename(target, 'new name');
  assert.equal(e.get(other)!.body, 'x [[New Name|alias]] y [[New Name#Part]] z [[Old Names]]');
});

test('query: prefix full-text, diacritics, title boost, #tag filter incl. nested', () => {
  const e = fresh();
  e.create('Café notes', 'about espresso #drinks/coffee');
  e.create('Tea', 'green tea, mentions cafe once #drinks');
  e.create('Unrelated', 'nothing here #misc');
  assert.deepEqual(titlesOf(e.query('cafe')), ['Café notes', 'Tea']); // title match ranks first
  assert.deepEqual(titlesOf(e.query('espr')), ['Café notes']);
  assert.deepEqual(titlesOf(e.query('#drinks')).sort(), ['Café notes', 'Tea']);
  assert.deepEqual(titlesOf(e.query('#drinks/coffee')), ['Café notes']);
  assert.deepEqual(titlesOf(e.query('#drinks green')), ['Tea']);
  assert.match(e.query('espresso').items[0].snippet!, /\u0002espresso\u0003/);
});

test('query: odd user input never throws', () => {
  const e = fresh();
  e.create('C++ tips', 'use c++ and AND/OR "quotes" (parens) * - NEAR');
  for (const q of ['-', '"', '*', '(', ')', 'AND', 'OR', 'NOT', 'NEAR', 'c++', '"quo', '#', '# #', ':', 'title:x', '^']) {
    assert.doesNotThrow(() => e.query(q), q);
  }
  assert.deepEqual(titlesOf(e.query('c++')), ['C++ tips']);
});

test('query: keyset pagination visits every note once, newest first', () => {
  const e = fresh();
  for (let i = 0; i < 250; i++) e.create(`n${i}`);
  const seen: string[] = [];
  let page = e.query('', null, 100);
  for (;;) {
    seen.push(...titlesOf(page));
    if (!page.cursor) break;
    page = e.query('', page.cursor, 100);
  }
  assert.equal(seen.length, 250);
  assert.equal(new Set(seen).size, 250);
  assert.equal(seen[0], 'n249');
});

test('saveBody re-derives tags; delete cascades tags and links', () => {
  const e = fresh();
  const hub = e.create('Hub');
  const a = e.create('A', '#one [[Hub]]');
  assert.deepEqual(e.saveBody(a, '#two #three [[Hub]]'), ['three', 'two']);
  assert.deepEqual(e.tags().map((t) => t.tag).sort(), ['three', 'two']);
  e.remove(a);
  assert.deepEqual(e.tags(), []);
  assert.deepEqual(e.links(hub).backlinks, []);
  assert.deepEqual(e.stats(), { notes: 1, tags: 0, links: 0 });
});

test('titles autocomplete matches word prefixes anywhere in the title', () => {
  const e = fresh();
  e.create('Weekly review');
  e.create('Project review notes');
  e.create('Reviewing code', 'review in body only should not count? it should not');
  e.create('Body only', 'review');
  assert.deepEqual(e.titles('rev').map((t) => t.title), ['Weekly review', 'Reviewing code', 'Project review notes']);
  assert.deepEqual(e.titles('proj rev').map((t) => t.title), ['Project review notes']);
});

test('export/import round-trips and de-duplicates titles', () => {
  const e = fresh();
  e.create('A', '#t [[B]]');
  e.create('B', 'body');
  const dump = e.exportAll();
  const e2 = fresh();
  e2.create('A');
  assert.equal(e2.importNotes(dump), 2);
  assert.deepEqual(e2.exportAll().map((n) => n.title), ['A', 'A 2', 'B']);
  assert.deepEqual(e2.stats(), { notes: 3, tags: 1, links: 1 });
});

test('broad matches fall back to newest-first; big tags use the scan plan; both paginate', () => {
  const e = fresh();
  e.importNotes(Array.from({ length: 2100 }, (_, i) => ({ title: `n${i}`, body: `common #big ${i % 2 ? '#odd' : ''}` })));
  e.create('Common title', 'common');
  const broad = e.query('common');
  assert.equal(broad.ranked, false);
  assert.equal(broad.items[0].title, 'Common title'); // newest
  assert.equal(e.query('common #odd').ranked, true); // tag filter narrows -> ranked
  for (const q of ['#big', '#odd', 'common']) {
    let page = e.query(q, null, 500);
    const seen = new Set<number>();
    for (;;) {
      page.items.forEach((i) => seen.add(i.id));
      if (!page.cursor) break;
      page = e.query(q, page.cursor, 500);
    }
    assert.equal(seen.size, { '#big': 2100, '#odd': 1050, common: 2101 }[q], q);
  }
});

// ---- edge cases ----

test('extract: unicode tags, trailing punctuation, headings/URLs/## are not tags, embeds are links', () => {
  const { tags, links } = extract('# Heading\n##nope https://x.com/a#frag #café, #日本. #Mixed_Case-1 ![[Embedded Note]] [[ ]]');
  assert.deepEqual(tags.sort(), ['café', 'mixed_case-1', '日本']);
  assert.deepEqual([...links.keys()], ['embedded note']);
});

test('titles: empty becomes Untitled, link syntax characters are stripped', () => {
  const e = fresh();
  assert.equal(e.get(e.create(''))!.title, 'Untitled');
  assert.equal(e.get(e.create('   '))!.title, 'Untitled 2');
  assert.equal(e.get(e.create('a#b|c'))!.title, 'a b c');
});

test('rename: titles with regex characters, repeated links, unknown id', () => {
  const e = fresh();
  const t = e.create('C++ (draft) $1.0?');
  const r = e.create('Ref', '[[C++ (draft) $1.0?]] and again [[c++  (DRAFT) $1.0?|x]] but not [[C++ (draft) $1.0]]');
  e.rename(t, 'Cpp');
  assert.equal(e.get(r)!.body, '[[Cpp]] and again [[Cpp|x]] but not [[C++ (draft) $1.0]]');
  assert.deepEqual(e.rename(9999, 'x'), { error: 'Note not found' });
  assert.doesNotThrow(() => e.remove(9999));
});

test('search index follows saves, renames and deletes', () => {
  const e = fresh();
  const id = e.create('Zebra facts', 'stripes');
  assert.deepEqual(titlesOf(e.query('zebra')), ['Zebra facts']);
  e.rename(id, 'Horse facts');
  assert.deepEqual(titlesOf(e.query('zebra')), []);
  assert.deepEqual(titlesOf(e.query('horse')), ['Horse facts']);
  e.saveBody(id, 'gallops');
  assert.deepEqual(titlesOf(e.query('stripes')), []);
  assert.deepEqual(titlesOf(e.query('gallops')), ['Horse facts']);
  e.remove(id);
  assert.deepEqual(titlesOf(e.query('horse')), []);
});

test('query: multiple tags AND, case-insensitive, unknown tag, SQL-looking input', () => {
  const e = fresh();
  e.create('Both', '#a #b');
  e.create('Only A', '#a');
  assert.deepEqual(titlesOf(e.query('#A #b')), ['Both']);
  assert.deepEqual(e.query('#missing'), { items: [], cursor: null, ranked: false });
  assert.deepEqual(titlesOf(e.query(`'; DROP TABLE notes; --`)), []);
  assert.equal(e.stats().notes, 2);
});

test('query: ranked results paginate by offset with no repeats', () => {
  const e = fresh();
  for (let i = 0; i < 150; i++) e.create(`n${i}`, `alpha ${'beta '.repeat(i % 7)}`);
  const first = e.query('alpha', null, 100);
  assert.equal(first.ranked, true);
  const second = e.query('alpha', first.cursor, 100);
  const ids = [...first.items, ...second.items].map((i) => i.id);
  assert.equal(ids.length, 150);
  assert.equal(new Set(ids).size, 150);
  assert.equal(second.cursor, null);
});

test('links: self-links are not backlinks, duplicate links collapse, context is the linking line', () => {
  const e = fresh();
  const a = e.create('A', 'me [[A]]\n[[B]] once\n[[b]] twice');
  const b = e.create('B');
  assert.deepEqual(e.links(a).outgoing, [{ label: 'A', id: a }, { label: 'B', id: b }]);
  assert.deepEqual(e.links(a).backlinks, []);
  assert.deepEqual(e.links(b).backlinks, [{ id: a, title: 'A', context: '[[B]] once' }]);
});

test('saveBody bumps updated time and drops removed tags; titles() handles empty and quoted input', () => {
  const e = fresh();
  const id = e.create('N', '#x');
  const before = e.get(id)!.updated;
  e.saveBody(id, 'no tags now');
  assert.ok(e.get(id)!.updated > before);
  assert.deepEqual(e.get(id)!.tags, []);
  assert.deepEqual(e.titles('').map((t) => t.title), ['N']);
  assert.doesNotThrow(() => e.titles('"'));
});

test('import keeps timestamps; empty import is a no-op; schema setup is safe to re-run', () => {
  const db = new sqlite3.oo1.DB(':memory:');
  const e = createEngine(db);
  assert.equal(e.importNotes([]), 0);
  e.importNotes([{ title: 'Old', body: '#t', created: 5, updated: 7 }]);
  assert.deepEqual(e.exportAll(), [{ title: 'Old', body: '#t', created: 5, updated: 7 }]);
  const again = createEngine(db); // what happens on every app start
  assert.deepEqual(again.stats(), { notes: 1, tags: 1, links: 0 });
  assert.deepEqual(titlesOf(again.query('old')), ['Old']);
});
