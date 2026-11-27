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
