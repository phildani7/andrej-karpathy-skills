// First-run notes, so a fresh install shows linking, tagging and search in action.
import type { NoteInput } from './engine.ts';

const t = Date.now();
export const WELCOME: NoteInput[] = [
  {
    title: 'Linking notes',
    body: `Type [[ in the editor to link another note — suggestions appear as you type.

- [[Note title]] links by title (case-insensitive).
- [[Note title|shown text]] and [[Note title#Heading]] work too.
- Linking a title that doesn't exist yet is fine: it shows as an open link in the panel, click it to create the note.
- Renaming a note rewrites every link that points at it.
- Ctrl/⌘ + click a link in the editor, like [[Tags and search]], to jump to it.

The panel on the right lists this note's outgoing links and every note linking back here. #guide`,
    created: t - 3000,
  },
  {
    title: 'Tags and search',
    body: `Put a tag anywhere in a note by writing # and a word, like #guide. Nested tags like #guide/search are matched by their parent too: filtering by guide shows this note.

The search box (Ctrl/⌘ + K) searches titles and text as you type:
- every word is a prefix, so "rev" finds "review"
- accents don't matter: "cafe" finds "café"
- mix in tags: "#guide links" finds notes tagged guide that mention links
- title matches rank above body matches

See [[Linking notes]] for links.`,
    created: t - 2000,
  },
  {
    title: 'Welcome to Memory',
    body: `A fast, local-first place for notes that link to each other and carry tags.

Start here:
- [[Linking notes]]
- [[Tags and search]]
- [[Your data]]

Press "New" to write your first note. #guide`,
    created: t,
  },
  {
    title: 'Your data',
    body: `Notes are stored in a SQLite database inside this browser (Origin Private File System). Nothing is sent to a server.

- Export downloads every note as JSON — keep a backup.
- Import accepts that JSON or a set of Markdown (.md) files, e.g. an Obsidian vault: each file becomes a note titled by its file name.
- Clearing this site's data in the browser deletes the notes.

Want to see it at scale? Open this page with ?seed=10000 added to the address to generate 10,000 test notes. #guide`,
    created: t - 1000,
  },
];
