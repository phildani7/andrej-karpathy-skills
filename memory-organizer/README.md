# Memory: a fast, linked, tagged note store

A local-first note organizer: `[[wikilinks]]` with backlinks, `#nested/tags`, and ranked full-text search. It stays fast at 100,000 notes and runs entirely in the browser on SQLite + FTS5, stored in the Origin Private File System. It deploys to Vercel as a static site.

See **[RESEARCH.md](RESEARCH.md)** for the research behind the design and the benchmarks.

## Features

- **Links:** type `[[` to autocomplete note titles. `[[Title|alias]]` and `[[Title#heading]]` also work. Ctrl/⌘ + click a link to follow it. Links to notes that don't exist yet can be created in one click. Renaming a note rewrites every link to it.
- **Backlinks:** every note shows the notes linking to it, with the line of context.
- **Tags:** write `#tag` anywhere. Nested `#area/sub` tags roll up into `#area`. A tag cloud with counts sits in the sidebar.
- **Search** (Ctrl/⌘ K): prefix matching on every word, accent-insensitive, title hits ranked first, highlighted snippets. Mix in tags: `#project budget`.
- **Storage:** autosaves. Export everything as JSON. Import that JSON or a set of `.md` files, such as an Obsidian vault.
- **Scale test:** open the app with `?seed=10000` (up to 200,000) to generate test notes.

## Run

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # engine unit tests + randomized invariant tests (node:test)
npm run test:e2e   # browser tests (Playwright, Chromium, real OPFS); `npx playwright install chromium` first if needed
npm run bench      # 100k-note benchmark with per-operation budgets; exits 1 on a regression
npm run build      # type-check + production build into dist/
```

Requires Node 22.18+ (tests and the bench script run TypeScript directly).

## Deploy to Vercel

The app is in the `memory-organizer/` folder of this repository.

1. In Vercel: **Add New → Project**, import the repository.
2. Set **Root Directory** to `memory-organizer`. Framework, build command and output directory come from `vercel.json`.
3. Deploy.

Or from this folder, with the CLI: `npx vercel --prod`.

No server, database, environment variables or special headers are needed. The `opfs-sahpool` storage backend works without COOP/COEP headers.

## Layout

| File | Role |
|---|---|
| `src/engine.ts` | Schema, link/tag parsing, save/rename/delete, search, backlinks. Plain synchronous SQLite, so it's testable in Node. |
| `src/worker.ts` | Opens SQLite on OPFS in a Web Worker, holds the single-tab lock, dispatches calls. |
| `src/client.ts` | Typed promise proxy to the worker (`api.query(...)`, `api.links(id)`, …). |
| `src/App.tsx` | UI: sidebar (search, tags, infinite list), editor with `[[` autocomplete, links/backlinks panel. |
| `src/seed.ts` | Deterministic synthetic notes for benchmarks and `?seed=`. |
| `test/engine.test.ts` | Engine tests: parsing, link resolution, rename rewriting, ranking, tag filters, pagination, import/export. |
| `test/invariants.test.ts` | Random operation sequences; checks tags/links/search never drift from note text. |
| `e2e/app.spec.ts` | Browser tests for every user flow; see [TESTING.md](TESTING.md) for the plan and coverage. |

## Using the engine in another app

`createEngine(db)` takes any `@sqlite.org/sqlite-wasm` database and returns the full API: `create`, `get`, `saveBody`, `rename`, `remove`, `query`, `titles`, `tags`, `links`, `stats`, `exportAll` and `importNotes`. Copy `engine.ts` and wrap it in a worker, as `worker.ts` does.
