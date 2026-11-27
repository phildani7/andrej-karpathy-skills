# Test plan

## What could go wrong, worst first

| # | Risk | Why it matters | Main defense |
|---|---|---|---|
| R1 | **Lost writes**: keystrokes, renames or imports that never reach disk | Users lose notes | E2E reload tests, autosave timing |
| R2 | **Index drift**: tags, links or the search index no longer match note text | Quiet corruption: wrong backlinks, missing search hits | Randomized invariant test, FTS integrity check |
| R3 | **Broken links** after a rename or delete | The core promise of "linked" | Unit and E2E rename tests |
| R4 | **Search errors or wrong results** on odd input | Typing `"` or `(` must never crash | Unit and E2E odd-input tests |
| R5 | **Slowdowns at scale** | The core promise of "high speed" | Bench with budgets |
| R6 | **Storage edge cases**: second tab, no OPFS (private windows) | A blocked or blank app | E2E multi-tab test, manual checks |
| R7 | **UI flow bugs**: autocomplete, navigation races, mobile | Daily friction | E2E |
| R8 | **Script injection** through note content | Imported notes come from anywhere | E2E XSS test (React text only, no `innerHTML`) |

## Test layers

| Layer | Tool | Runs in | Command |
|---|---|---|---|
| Engine unit tests | `node:test` | Node, in-memory SQLite (same WASM build as the browser) | `npm test` |
| Randomized invariants | `node:test` with a seeded random number generator | Node | `npm test` |
| End to end | Playwright | Chromium, production build, real OPFS, fresh storage per test | `npm run test:e2e` (first run builds the app) |
| Performance | `scripts/bench.ts` with budgets | Node, 100k notes | `npm run bench` |
| Manual | Checklist below | Firefox, Safari, private windows, phones | — |

### Randomized invariant test

The test runs thousands of random create, save, rename and delete operations over a small pool of titles. The pool is small so names collide often, and it includes regex characters, accents and case variants. After every operation it checks that:

1. `tags` holds exactly the tags parsed from each note's text.
2. `links` holds exactly the links parsed from each note's text.
3. The FTS index matches the `notes` table (`integrity-check` with rank 1).
4. Every title is clean and its key is `titleKey(title)`.
5. No tag or link rows point at a deleted note.
6. Every rename replaces the old target with the new one in all linking notes, and changes nothing else in their links.
7. `links(id).backlinks` agrees with backlinks computed from scratch.

A failure prints the seed, so the run can be reproduced.

## Coverage

✅ automated · 🟡 manual · ⬜ not covered

| Area | Cases | Layer |
|---|---|---|
| Parsing | Tags: nested, unicode, case, trailing punctuation, numbers ignored, headings/URL fragments/`##` ignored. Links: alias, heading, whitespace, embeds, empty | ✅ unit |
| Titles | Cleaned of `[]#\|`, unique case-insensitively, empty → Untitled | ✅ unit |
| Links | Resolve by title, open links resolve once created, self-links not in backlinks, duplicates merged, backlink context line | ✅ unit + E2E |
| Rename | Rewrites `[[x]]`, `[[x\|a]]` and `[[x#h]]`; regex characters in titles; case-only rename; duplicates rejected; FTS follows the new title | ✅ unit + invariants + E2E |
| Rename race | Edit the title, click another note: the other note stays open and the rename still applies | ✅ E2E |
| Delete | Removes the note's tags, links and search entry; inbound links become open links; cancel keeps the note | ✅ unit + E2E |
| Search | Prefix, accents, title boost, snippets, `#tag` filters (AND, nested, case), ranked and keyset pagination, broad fallback label, odd input, SQL-like input | ✅ unit + E2E |
| Autosave | Survives reload after save, and after reloading immediately after typing | ✅ E2E |
| Autocomplete | `[[` suggestions, arrow keys, Tab/Enter, Escape, no self-suggestion, caret lands after `]]` | ✅ E2E |
| Ctrl/⌘-click | Follows a resolved link, creates an open one | ✅ E2E |
| Import / export | JSON round trip into fresh storage, `.md` files, duplicate titles numbered, bad JSON shows an error | ✅ unit + E2E |
| Multi-tab | Second tab waits, then takes over when the first closes | ✅ E2E |
| Seeding / pagination | `?seed=` then scroll the whole list: every note once; the URL is cleaned so a reload doesn't re-seed | ✅ E2E |
| Mobile layout | List and note take turns via the back button | ✅ E2E (Chromium phone viewport) |
| XSS | `<img onerror>` and `<script>` in title, body and snippets render as text | ✅ E2E |
| Scale | 100k notes against per-operation budgets | ✅ bench |
| Firefox, Safari | Whole E2E suite | 🟡 not run here (only Chromium installed): `npx playwright install firefox webkit && npm run test:e2e -- --browser=all` |
| No OPFS | Private window in Firefox/Safari shows the warning banner and still works in memory | 🟡 manual |
| Storage eviction / quota | `navigator.storage.persist()` asked; behavior when the disk is full | ⬜ |
| Concurrent edits across devices | No sync exists | ⬜ out of scope |

## Manual checklist (before a release)

- [ ] Firefox, Safari and Chrome on a phone: create, link, tag, search, reload, everything persists.
- [ ] A private window in Firefox and in Safari: warning banner shown, app still usable, Export works.
- [ ] Import a real Obsidian vault (select all `.md` files): counts match and links resolve.
- [ ] Open with `?seed=100000`, then search while typing quickly: input never stutters.
- [ ] Keyboard only: Ctrl/⌘ K, Tab through the sidebar, `[[` and arrow keys, Enter.

## Results (latest run)

| Suite | Result |
|---|---|
| Engine unit tests | 21/21 pass |
| Randomized invariants | 5 seeds × 400 operations, all pass |
| E2E (Chromium, production build, OPFS) | 17/17 pass; 3 repeated runs with 4 workers had no flaky failures |
| Bench at 100k notes | All 14 operations within budget; import 42 s (budget 120 s) |

### Do the tests catch real bugs?

Each bug below was put into the code on purpose, the suite was run, and the bug was taken out again.

| Injected bug | Caught by |
|---|---|
| Rename rewrites link text but doesn't re-index tags/links | Invariants (4 of 5 seeds) |
| Rename ignores `[[Title#heading]]` links | Invariants (4 of 5 seeds) |
| Search index not updated when a note changes | Invariants (5 of 5 seeds) |
| Tag parser accepts `#123` | Unit test (the invariant test shares the parser, so it can't catch parser bugs) |
| No save when the page is hidden or reloaded | E2E "survive a reload" |
| No guard when you switch notes mid-rename | E2E "keeps that note open" |
| Rename response overwrites text typed right after it | E2E "never overwritten" (5 of 5 runs) |
| 1-character search does a prefix scan | Bench (116 ms vs 2 ms budget, exit code 1) |

### Bugs found

- **This round:** none in the app. Four first-run failures were mistakes in the tests' own expectations, fixed in the tests.
- **Earlier e2e scripts** found two real typing races (rename overwriting text, autocomplete caret placement). Both are fixed and now have regression tests.

### Not verified yet

Firefox and Safari, the no-OPFS private-window fallback, and storage-quota behavior. See the manual checklist.
