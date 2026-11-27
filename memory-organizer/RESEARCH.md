# Research and design decisions

**Goal:** a fast store for notes that is persistent, linked (`[[wikilinks]]` with backlinks) and tagged (`#tags`). It should stay fast as the collection grows, work as the core of a note-taking app, and ship as a static front-end on Vercel.

## What existing tools do

| Tool | Storage | Links | Tags |
|---|---|---|---|
| Obsidian | Plain Markdown files in a local "vault" | `[[Note name]]` resolved by file name; backlinks panel derived from content | Inline `#tag` or front-matter |
| Logseq | Was Markdown/Org files; moving to a **SQLite database** for performance and queries (the file-based version was reportedly split off as "Logseq OG" in 2026) | Block-level references | Inline |
| Notion (web) | Server data cached in **WASM SQLite in the browser** to speed up the web app | Page mentions | Properties |

Common pattern: **the note text is the source of truth.** The link and tag indexes are derived from it and can be rebuilt. This project follows that pattern.

## Storage: where notes live in the browser

| Option | Fit |
|---|---|
| localStorage | ~5 MB, blocks the main thread. Not suitable. |
| IndexedDB (+ Dexie) | Good key/value store. A multiEntry `*tags` index works well for tags. **No full-text search**, so a separate in-memory search index has to be rebuilt on every page load. That cost grows with the collection. |
| **SQLite WASM + OPFS** | Relational tables plus **FTS5**, with indexes **persisted on disk**, so nothing is rebuilt at startup. Runs in a Web Worker. The `opfs-sahpool` VFS needs **no COOP/COEP headers**, so plain static hosting works. |

**Decision:** official `@sqlite.org/sqlite-wasm` (SQLite 3.54), `opfs-sahpool` VFS, dedicated Web Worker.

Trade-off: `opfs-sahpool` allows one connection, so only one tab owns the database. Other tabs wait on a Web Lock and take over when the owner closes.

## Search

FlexSearch, MiniSearch and Orama are in-memory JavaScript indexes. FlexSearch's own benchmarks show it fastest; independent comparisons are thin. All three rebuild or deserialize the whole index on every page load and keep it in RAM.

**FTS5** keeps the inverted index on disk, updates it through triggers on every save, ranks with BM25, and supports:
- `prefix='2 3'` indexes, for fast search as you type
- `unicode61 remove_diacritics 2`, so `cafe` finds `café`

**Decision:** FTS5. Title hits are weighted 10× body hits.

## Link and tag model

- **Links:** `[[Title]]`, `[[Title|alias]]` and `[[Title#heading]]` resolve by case- and whitespace-insensitive title. Links to notes that don't exist yet are kept and resolve as soon as a note with that title is created. Renaming a note rewrites every inbound link, the way Obsidian's "update links" does.
- **Tags:** `#tag` and nested `#area/sub`. Case-insensitive. Purely numeric tags like `#123` are ignored. Filtering `#area` includes `#area/*`.
- **Tables:** `links(src, dst_key)` and `tags(tag, note_id)` are `WITHOUT ROWID` tables indexed in both directions. Backlinks, outgoing links, notes-by-tag and tags-by-note are all index lookups.

## Measured at 100,000 notes

Synthetic data: 60–200 words per note, 300 tags (a third nested), about 150k links skewed toward hub notes. Run with `npm run bench`, an in-memory engine in Node:

| Operation | p50 |
|---|---|
| Recent notes, first page | 0.56 ms |
| Next page (keyset pagination) | ~0.5 ms |
| Full-text, common word | 4.1 ms |
| Full-text, 1–2 characters | 0.14–2.5 ms |
| Full-text, two words | 13 ms |
| Tag filter / nested tag filter | 1.3 / 0.8 ms |
| Tag + broad text prefix (slowest path) | 52 ms |
| `[[` autocomplete | 3.9 ms |
| Open hub note with links + backlinks | 9 ms |
| Save (re-index tags, links, FTS) | 0.36 ms |

In **Chromium with OPFS** (production build, end to end through the worker):

| Operation | Time |
|---|---|
| Reload to first list render | 250–340 ms |
| Search round trip | 1–13 ms |
| Tag + broad text | ~59 ms |
| Click a note to rendered note | 6–12 ms |

### Tuning applied (each one measured)

- **1-character terms match exactly.** A 1-character prefix touches most of the index: 83 ms → 0.2 ms.
- **Very broad matches (≥ 2,000 hits) are listed newest-first instead of BM25-scored.** A capped `count(*)` detects them cheaply. Scoring every hit cost about 1.6 µs each, so `pr` dropped from 159 ms to 2.5 ms. The UI says "newest first, type more to rank".
- **Explicit `bm25()` instead of FTS5's `ORDER BY rank`.** `rank` scores every hit before the tag filter runs. Together with a `+rowid` tag filter, which keeps the filter out of FTS5's planner so it applies before the join, tag + text went from 158 ms to 52 ms.
- **Tag-only filters choose their plan from a capped count.** Small tags collect their notes and sort them. Big tags walk the recent-notes index and probe each note. Nested `#area`: 63 ms → 0.8 ms.
- **Keyset pagination**, never `OFFSET`, for note lists.
- **At most one search in flight.** Only the newest keystroke's query is sent, so typing never queues work behind a slow query.

## Known limits

- **Local-first, no sync.** Notes live in this browser's storage for this site. Clearing site data deletes them, so use Export for backups. Adding sync later means a server and conflict handling (for example CRDTs).
- **One tab at a time** owns the database (see the `opfs-sahpool` trade-off above).
- **Private windows** in some browsers have no OPFS. The app falls back to an in-memory database and shows a warning.
- **Bulk import** runs at about 2,300 notes/s. A 5k-note vault takes about 2 s; generating 100k test notes takes about 45 s.
- **Tag + broad 4+ letter prefix** is the slowest query (~50 ms at 100k). Its floor is about 24 ms, just merging the doclists of every term with that prefix.
- The editor is plain text with `[[`/`#` syntax, like Obsidian's source mode. There is no rich-text rendering yet.

## Sources

- [SQLite WASM persistence (OPFS, opfs-sahpool)](https://sqlite.org/wasm/doc/trunk/persistence.md)
- [Chrome: SQLite Wasm backed by OPFS](https://developer.chrome.com/blog/sqlite-wasm-in-the-browser-backed-by-the-origin-private-file-system)
- [Notion: speeding up the browser app with WASM SQLite](https://www.notion.com/blog/how-we-sped-up-notion-in-the-browser-with-wasm-sqlite)
- [RxDB: localStorage vs IndexedDB vs OPFS vs WASM-SQLite](https://rxdb.info/articles/localstorage-indexeddb-cookies-opfs-sqlite-wasm.html)
- [PowerSync: SQLite persistence on the web](https://powersync.com/blog/sqlite-persistence-on-the-web)
- [FlexSearch benchmarks (vendor-run)](https://github.com/nextapps-de/flexsearch)
- [Fuse.js vs FlexSearch vs Orama (2026)](https://www.pkgpulse.com/guides/fusejs-vs-flexsearch-vs-orama-client-side-search-2026)
- [Dexie MultiEntry indexes](https://dexie.org/docs/MultiEntry-Index)
- [Logseq (database migration)](https://en.wikipedia.org/wiki/Logseq)
- [Obsidian vs Logseq](https://itsfoss.com/comparison/obsidian-vs-logseq/)
- [Vercel: Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite)
