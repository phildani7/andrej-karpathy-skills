// Storage engine: notes live in SQLite; tags, links and the full-text index are
// derived from note bodies on every save, so the body text is the single source of truth.
import type { Database, PreparedStatement, SqlValue } from '@sqlite.org/sqlite-wasm';

export type NoteSummary = { id: number; title: string; updated: number; snippet?: string };
export type Note = { id: number; title: string; body: string; created: number; updated: number; tags: string[] };
export type Links = {
  outgoing: { label: string; id: number | null }[];
  backlinks: { id: number; title: string; context: string }[];
};
export type TagCount = { tag: string; count: number };
/** Opaque pagination cursor: keyset [updated, id] for lists, offset for ranked search. */
export type Cursor = [number, number] | number | null;
/** ranked=false means the match set was too broad to score, so results are newest-first. */
export type Page = { items: NoteSummary[]; cursor: Cursor; ranked: boolean };
export type NoteInput = { title: string; body: string; created?: number; updated?: number };
export type Stats = { notes: number; tags: number; links: number };

const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  title_key TEXT NOT NULL UNIQUE,
  body TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_updated ON notes(updated, id);
CREATE TABLE IF NOT EXISTS tags (
  tag TEXT NOT NULL,
  note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  PRIMARY KEY (tag, note_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tags_note ON tags(note_id);
CREATE TABLE IF NOT EXISTS links (
  src INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  dst_key TEXT NOT NULL,
  label TEXT NOT NULL,
  PRIMARY KEY (src, dst_key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS links_dst ON links(dst_key);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  title, body, content='notes', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2', prefix='2 3'
);
CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
  INSERT INTO notes_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
END;
CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE OF title, body ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
  INSERT INTO notes_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
`;

const TAG_RE = /(?<=^|\s)#([\p{L}\p{N}_\-/]+)/gu;
const LINK_RE = /\[\[([^[\]|#\n]+)(#[^[\]|\n]*)?(\|[^[\]\n]*)?\]\]/g;

/** Normalized form used to resolve [[links]] to titles: case- and whitespace-insensitive. */
export const titleKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** Titles can't contain characters that would break [[link]] syntax. */
export const cleanTitle = (s: string) => s.replace(/[[\]|#\n\r]/g, ' ').replace(/\s+/g, ' ').trim() || 'Untitled';

export function extract(body: string): { tags: string[]; links: Map<string, string> } {
  const tags = new Set<string>();
  for (const m of body.matchAll(TAG_RE)) {
    const tag = m[1].replace(/^\/+|\/+$/g, '').toLowerCase();
    if (tag && !/^\d+$/.test(tag)) tags.add(tag);
  }
  const links = new Map<string, string>();
  for (const m of body.matchAll(LINK_RE)) {
    const label = m[1].trim();
    if (label && !links.has(titleKey(label))) links.set(titleKey(label), label);
  }
  return { tags: [...tags], links };
}

/** Matches [[Title]], [[Title#heading]] and [[Title|alias]] for a given title key. */
function linkPattern(key: string) {
  const words = key.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  return new RegExp(`\\[\\[\\s*${words}\\s*(#[^[\\]|\\n]*)?(\\|[^[\\]\\n]*)?\\]\\]`, 'giu');
}

/** Turns user input into an FTS5 query (every word is a prefix match) plus #tag filters. */
function parseQuery(q: string) {
  const tags: string[] = [];
  const terms: string[] = [];
  for (const tok of q.split(/\s+/)) {
    if (tok.length > 1 && tok.startsWith('#')) tags.push(tok.slice(1).replace(/\/+$/, '').toLowerCase());
    else {
      const t = tok.replace(/"/g, '');
      // Single characters match exactly: a 1-char prefix would touch most of the index.
      if (t) terms.push(t.length > 1 ? `"${t}"*` : `"${t}"`);
    }
  }
  return { tags, match: terms.join(' ') };
}

// Includes nested tags: #project also matches #project/alpha ('0' sorts right after '/').
const TAG_MATCH = `(tag = ? OR (tag > ? AND tag < ?))`;
const tagBind = (t: string) => [t, t + '/', t + '0'];
/** Above this many hits, scoring every match costs more than it's worth (measured: ~1.6µs/hit). */
const BROAD = 2000;
const BM25 = 'bm25(notes_fts, 10.0, 1.0)'; // title hits weigh 10x body hits

export function createEngine(db: Database, now: () => number = Date.now) {
  db.exec(SCHEMA);

  const cache = new Map<string, PreparedStatement>();
  const stmt = (sql: string) => {
    let s = cache.get(sql);
    if (!s) cache.set(sql, (s = db.prepare(sql)));
    return s;
  };
  function all<T>(sql: string, bind: SqlValue[] = []): T[] {
    const s = stmt(sql);
    try {
      if (bind.length) s.bind(bind);
      const out: T[] = [];
      while (s.step()) out.push(s.get({}) as T);
      return out;
    } finally {
      s.reset(true);
    }
  }
  const one = <T>(sql: string, bind: SqlValue[] = []) => all<T>(sql, bind)[0] as T | undefined;
  /** Row count capped at BROAD, so it stays cheap however many rows match. */
  const count = (from: string, bind: SqlValue[]) =>
    one<{ n: number }>(`SELECT count(*) AS n FROM (SELECT 1 FROM ${from} LIMIT ${BROAD})`, bind)!.n;

  function index(id: number, body: string) {
    const { tags, links } = extract(body);
    all('DELETE FROM tags WHERE note_id = ?', [id]);
    all('DELETE FROM links WHERE src = ?', [id]);
    for (const t of tags) all('INSERT INTO tags(tag, note_id) VALUES (?, ?)', [t, id]);
    for (const [k, label] of links) all('INSERT INTO links(src, dst_key, label) VALUES (?, ?, ?)', [id, k, label]);
  }

  function uniqueTitle(title: string) {
    const base = cleanTitle(title);
    let t = base;
    for (let n = 2; one('SELECT 1 FROM notes WHERE title_key = ?', [titleKey(t)]); n++) t = `${base} ${n}`;
    return t;
  }

  function insert({ title, body, created, updated }: NoteInput) {
    const t = uniqueTitle(title);
    const ts = now();
    const row = one<{ id: number }>(
      'INSERT INTO notes(title, title_key, body, created, updated) VALUES (?, ?, ?, ?, ?) RETURNING id',
      [t, titleKey(t), body, created ?? ts, updated ?? created ?? ts],
    )!;
    index(row.id, body);
    return row.id;
  }

  const get = (id: number): Note | null => {
    const n = one<Omit<Note, 'tags'>>('SELECT id, title, body, created, updated FROM notes WHERE id = ?', [id]);
    if (!n) return null;
    const tags = all<{ tag: string }>('SELECT tag FROM tags WHERE note_id = ? ORDER BY tag', [id]).map((r) => r.tag);
    return { ...n, tags };
  };

  return {
    create(title = 'Untitled', body = ''): number {
      return db.transaction(() => insert({ title, body }));
    },

    get,

    /** Saves the body and re-derives tags/links. Returns the note's new tag list. */
    saveBody(id: number, body: string): string[] {
      db.transaction(() => {
        all('UPDATE notes SET body = ?, updated = ? WHERE id = ?', [body, now(), id]);
        index(id, body);
      });
      return get(id)?.tags ?? [];
    },

    /** Renames a note and rewrites every [[link]] pointing at it, like Obsidian's "update links". */
    rename(id: number, title: string): { note: Note } | { error: string } {
      const t = cleanTitle(title);
      const cur = one<{ title_key: string }>('SELECT title_key FROM notes WHERE id = ?', [id]);
      if (!cur) return { error: 'Note not found' };
      const k = titleKey(t);
      if (one('SELECT 1 FROM notes WHERE title_key = ? AND id != ?', [k, id])) {
        return { error: `A note named “${t}” already exists` };
      }
      db.transaction(() => {
        all('UPDATE notes SET title = ?, title_key = ?, updated = ? WHERE id = ?', [t, k, now(), id]);
        if (cur.title_key === k) return;
        const re = linkPattern(cur.title_key);
        const linking = all<{ id: number; body: string }>(
          'SELECT n.id, n.body FROM links l JOIN notes n ON n.id = l.src WHERE l.dst_key = ?',
          [cur.title_key],
        );
        for (const n of linking) {
          const body = n.body.replace(re, (_m, hash = '', alias = '') => `[[${t}${hash}${alias}]]`);
          if (body === n.body) continue;
          all('UPDATE notes SET body = ? WHERE id = ?', [body, n.id]);
          index(n.id, body);
        }
      });
      return { note: get(id)! };
    },

    remove(id: number): void {
      all('DELETE FROM notes WHERE id = ?', [id]);
    },

    /** One entry point for the sidebar: empty query = recent notes; words = ranked full-text; #tags filter both. */
    query(q: string, cursor: Cursor = null, limit = 100): Page {
      const { tags, match } = parseQuery(q);
      const tagArgs = tags.flatMap(tagBind);
      if (match) {
        const offset = typeof cursor === 'number' ? cursor : 0;
        // Explicit bm25() (not FTS5's `rank`) so tag filters run before scoring, not after.
        // `+rowid` keeps the tag filter out of FTS5's planner, so it runs per hit before the join to notes.
        const ranked = tags.length > 0 || count('notes_fts WHERE notes_fts MATCH ?', [match]) < BROAD;
        const where = [
          'notes_fts MATCH ?',
          ...tags.map(() => `+notes_fts.rowid IN (SELECT note_id FROM tags WHERE ${TAG_MATCH})`),
        ];
        const items = all<NoteSummary>(
          `SELECT n.id, n.title, n.updated, snippet(notes_fts, 1, char(2), char(3), '…', 12) AS snippet
           FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid
           WHERE ${where.join(' AND ')} ORDER BY ${ranked ? BM25 : 'notes_fts.rowid DESC'} LIMIT ? OFFSET ?`,
          [match, ...tagArgs, limit, offset],
        );
        return { items, cursor: items.length === limit ? offset + limit : null, ranked };
      }
      // Small tag sets: collect then sort. Big ones: walk recent notes and probe tags (stops at `limit`).
      const big = tags.length > 0 && tags.every((t) => count(`tags WHERE ${TAG_MATCH}`, tagBind(t)) >= BROAD);
      const filters = tags.map(() =>
        big
          ? `EXISTS (SELECT 1 FROM tags WHERE note_id = notes.id AND ${TAG_MATCH})`
          : `id IN (SELECT note_id FROM tags WHERE ${TAG_MATCH})`,
      );
      const keyset = Array.isArray(cursor);
      const where = [...filters, ...(keyset ? ['(updated, id) < (?, ?)'] : [])];
      const items = all<NoteSummary>(
        `SELECT id, title, updated FROM notes ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY updated DESC, id DESC LIMIT ?`,
        [...tagArgs, ...(keyset ? cursor : []), limit],
      );
      const last = items[items.length - 1];
      return { items, cursor: items.length === limit ? [last.updated, last.id] : null, ranked: false };
    },

    /** Title suggestions for [[ autocomplete: word-prefix match anywhere in the title. */
    titles(prefix: string, limit = 8): { id: number; title: string }[] {
      const terms = prefix.split(/\s+/).map((t) => t.replace(/"/g, '')).filter(Boolean);
      if (!terms.length) return all('SELECT id, title FROM notes ORDER BY updated DESC LIMIT ?', [limit]);
      return all(
        `SELECT n.id, n.title FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid
         WHERE notes_fts MATCH ? ORDER BY length(n.title), n.title LIMIT ?`,
        [terms.map((t) => `title:"${t}"*`).join(' '), limit],
      );
    },

    tags(limit = 200): TagCount[] {
      return all('SELECT tag, count(*) AS count FROM tags GROUP BY tag ORDER BY count DESC, tag LIMIT ?', [limit]);
    },

    links(id: number): Links {
      const key = one<{ title_key: string }>('SELECT title_key FROM notes WHERE id = ?', [id])?.title_key;
      if (key === undefined) return { outgoing: [], backlinks: [] };
      const outgoing = all<{ label: string; id: number | null }>(
        `SELECT l.label, n.id FROM links l LEFT JOIN notes n ON n.title_key = l.dst_key
         WHERE l.src = ? ORDER BY n.id IS NULL, l.label`,
        [id],
      );
      const re = linkPattern(key);
      const backlinks = all<{ id: number; title: string; body: string }>(
        `SELECT n.id, n.title, n.body FROM links l JOIN notes n ON n.id = l.src
         WHERE l.dst_key = ? AND n.id != ? ORDER BY n.updated DESC LIMIT 200`,
        [key, id],
      ).map(({ id, title, body }) => {
        const line = body.split('\n').find((l) => re.test(l)) ?? '';
        re.lastIndex = 0;
        return { id, title, context: line.trim().slice(0, 200) };
      });
      return { outgoing, backlinks };
    },

    stats(): Stats {
      return one<Stats>(
        `SELECT (SELECT count(*) FROM notes) AS notes,
                (SELECT count(DISTINCT tag) FROM tags) AS tags,
                (SELECT count(*) FROM links) AS links`,
      )!;
    },

    exportAll(): NoteInput[] {
      return all('SELECT title, body, created, updated FROM notes ORDER BY id');
    },

    /** Bulk insert in one transaction. Clashing titles get a numeric suffix. */
    importNotes(notes: NoteInput[]): number {
      db.transaction(() => notes.forEach(insert));
      db.exec('PRAGMA optimize');
      return notes.length;
    },
  };
}

export type Engine = ReturnType<typeof createEngine>;
