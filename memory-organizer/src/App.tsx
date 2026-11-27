import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { api, watchStatus } from './client.ts';
import { titleKey, type Cursor, type Links, type Note, type NoteInput, type NoteSummary, type Stats, type TagCount } from './engine.ts';
import type { Status } from './worker.ts';

const SAVE_DELAY = 300;
type Results = { q: string; items: NoteSummary[]; cursor: Cursor; ranked: boolean; ms: number };
type Suggest = { start: number; items: { id: number; title: string }[]; index: number; top: number; left: number };

export default function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Results>({ q: '', items: [], cursor: null, ranked: false, ms: 0 });
  const [tags, setTags] = useState<TagCount[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [title, setTitle] = useState('');
  const [titleError, setTitleError] = useState('');
  const [body, setBody] = useState('');
  const [dirty, setDirty] = useState(false);
  const [links, setLinks] = useState<Links | null>(null);
  const [suggest, setSuggest] = useState<Suggest | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const sentinelRef = useRef<HTMLLIElement>(null);
  const noteRef = useRef(note);
  noteRef.current = note;
  const qRef = useRef(q);
  qRef.current = q;

  // ---- search: at most one query in flight; only the newest input is rendered ----
  const inflight = useRef(false);
  const wanted = useRef<string | null>(null);
  async function runQuery(query: string) {
    wanted.current = query;
    if (inflight.current) return;
    inflight.current = true;
    while (wanted.current !== null) {
      const next = wanted.current;
      wanted.current = null;
      const t0 = performance.now();
      const page = await api.query(next);
      if (wanted.current === null) setResults({ q: next, ...page, ms: performance.now() - t0 });
    }
    inflight.current = false;
  }

  const loadingMore = useRef(false);
  async function loadMore() {
    const from = results;
    if (!from.cursor || loadingMore.current) return;
    loadingMore.current = true;
    const page = await api.query(from.q, from.cursor);
    loadingMore.current = false;
    setResults((r) => (r === from ? { ...r, items: [...r.items, ...page.items], cursor: page.cursor } : r));
  }

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !results.cursor) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && loadMore(), {
      root: listRef.current,
      rootMargin: '600px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [results]);

  const refreshMeta = () => {
    api.tags().then(setTags);
    api.stats().then(setStats);
  };

  // ---- saving: debounced; flush() before anything that reads the note back ----
  const pendingSave = useRef<{ id: number; body: string } | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  async function flush() {
    clearTimeout(saveTimer.current);
    const p = pendingSave.current;
    if (!p) return;
    pendingSave.current = null;
    const newTags = await api.saveBody(p.id, p.body);
    if (!pendingSave.current) setDirty(false);
    const n = noteRef.current;
    if (n?.id === p.id) {
      api.links(p.id).then(setLinks);
      if (newTags.join() !== n.tags.join()) {
        setNote({ ...n, tags: newTags });
        refreshMeta();
      }
    }
    const now = Date.now();
    setResults((r) => {
      const item = r.items.find((i) => i.id === p.id);
      if (!item) return r;
      const rest = r.items.filter((i) => i.id !== p.id);
      const bumped = { ...item, updated: now };
      return { ...r, items: r.q === '' ? [bumped, ...rest] : r.items.map((i) => (i.id === p.id ? bumped : i)) };
    });
  }

  function changeBody(v: string) {
    setBody(v);
    setDirty(true);
    pendingSave.current = { id: noteRef.current!.id, body: v };
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, SAVE_DELAY);
  }

  async function open(id: number) {
    await flush();
    const [n, l] = await Promise.all([api.get(id), api.links(id)]);
    if (!n) return;
    setNote(n);
    setTitle(n.title);
    setTitleError('');
    setBody(n.body);
    setSuggest(null);
    setLinks(l);
  }

  async function newNote(withTitle?: string) {
    await flush();
    const id = await api.create(withTitle);
    await open(id);
    runQuery(qRef.current);
    refreshMeta();
    requestAnimationFrame(() => {
      if (withTitle) bodyRef.current?.focus();
      else titleRef.current?.select();
    });
  }

  async function commitTitle() {
    const n = noteRef.current;
    if (!n || title === n.title) return setTitleError('');
    await flush();
    const before = (await api.get(n.id))?.body;
    const res = await api.rename(n.id, title);
    setResults((r) => ({ ...r, items: r.items.map((i) => (i.id === n.id && 'note' in res ? { ...i, title: res.note.title } : i)) }));
    if (noteRef.current?.id !== n.id) return; // user already moved to another note
    if ('error' in res) return setTitleError(res.error);
    setTitleError('');
    setNote(res.note);
    setTitle(res.note.title);
    // Only a self-link changes this note's body on rename; never clobber text typed meanwhile.
    if (res.note.body !== before && !pendingSave.current) setBody(res.note.body);
    setLinks(await api.links(n.id));
  }

  async function removeNote() {
    const n = noteRef.current;
    if (!n || !confirm(`Delete “${n.title}”? Links to it will stay as open links.`)) return;
    clearTimeout(saveTimer.current);
    pendingSave.current = null;
    setDirty(false);
    await api.remove(n.id);
    setNote(null);
    setLinks(null);
    setResults((r) => ({ ...r, items: r.items.filter((i) => i.id !== n.id) }));
    refreshMeta();
  }

  async function followLink(label: string) {
    const n = noteRef.current!;
    await flush();
    const l = await api.links(n.id);
    const hit = l.outgoing.find((o) => titleKey(o.label) === titleKey(label));
    if (hit?.id) open(hit.id);
    else newNote(label);
  }

  // ---- [[ autocomplete ----
  async function updateSuggest(ta: HTMLTextAreaElement) {
    const caret = ta.selectionStart;
    const m = /\[\[([^[\]|#\n]*)$/.exec(ta.value.slice(0, caret));
    if (!m || ta.selectionEnd !== caret) return setSuggest(null);
    const items = (await api.titles(m[1])).filter((i) => i.id !== noteRef.current?.id);
    if (ta.selectionStart !== caret) return;
    if (!items.length) return setSuggest(null);
    setSuggest({ start: caret - m[1].length, items, index: 0, ...caretXY(ta, caret) });
  }

  function acceptSuggestion(t: string) {
    const ta = bodyRef.current!;
    const s = suggest!;
    const after = body.slice(ta.selectionStart);
    // Commit synchronously so the caret is placed before the next keystroke lands.
    flushSync(() => {
      changeBody(body.slice(0, s.start) + t + (after.startsWith(']]') ? '' : ']]') + after);
      setSuggest(null);
    });
    const pos = s.start + t.length + 2;
    ta.focus();
    ta.setSelectionRange(pos, pos);
  }

  function onBodyKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!suggest) return;
    const n = suggest.items.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setSuggest({ ...suggest, index: (suggest.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n });
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      acceptSuggestion(suggest.items[suggest.index].title);
    } else if (e.key === 'Escape') {
      setSuggest(null);
    }
  }

  function onBodyClick(e: MouseEvent<HTMLTextAreaElement>) {
    const ta = e.currentTarget;
    if (!(e.ctrlKey || e.metaKey)) return updateSuggest(ta);
    const pos = ta.selectionStart;
    for (const m of body.matchAll(/\[\[([^[\]|#\n]+)[^[\]\n]*\]\]/g)) {
      if (m.index <= pos && pos <= m.index + m[0].length) return followLink(m[1].trim());
    }
  }

  // ---- import / export ----
  async function exportAll() {
    await flush();
    const notes = await api.exportAll();
    const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, notes }, null, 1)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `memory-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importFiles(files: FileList) {
    try {
      const notes: NoteInput[] = [];
      for (const f of files) {
        const text = await f.text();
        if (/\.json$/i.test(f.name)) {
          const data = JSON.parse(text);
          const list: unknown[] = Array.isArray(data) ? data : data.notes;
          notes.push(...(list as NoteInput[]).filter((n) => typeof n?.title === 'string' && typeof n?.body === 'string'));
        } else {
          notes.push({ title: f.name.replace(/\.(md|markdown|txt)$/i, ''), body: text, created: f.lastModified });
        }
      }
      setBusy(`Importing ${notes.length.toLocaleString()} notes…`);
      await api.importNotes(notes);
    } catch (err) {
      alert(`Import failed: ${(err as Error).message}`);
    } finally {
      setBusy(null);
      runQuery(qRef.current);
      refreshMeta();
    }
  }

  // ---- startup ----
  useEffect(() => watchStatus(setStatus), []);
  const ready = status?.state === 'ready';
  useEffect(() => {
    if (!ready) return;
    (async () => {
      const seed = Number(new URLSearchParams(location.search).get('seed'));
      if (seed > 0) {
        history.replaceState(null, '', location.pathname);
        setBusy(`Generating ${seed.toLocaleString()} test notes…`);
        await api.seed(Math.min(seed, 200_000));
        setBusy(null);
      }
      refreshMeta();
      const first = (await api.query('', null, 1)).items[0];
      if (first) open(first.id);
    })();
  }, [ready]);
  useEffect(() => {
    if (ready) runQuery(q);
  }, [q, ready]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    const onHide = () => document.visibilityState === 'hidden' && flush();
    window.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, []);

  const hasText = results.q.split(/\s+/).some((t) => t && !t.startsWith('#'));
  const toggleTag = (t: string) => setQ(q.trim() === `#${t}` ? '' : `#${t}`);

  return (
    <div className={`app${note ? ' has-note' : ''}`}>
      <aside className="sidebar">
        <header className="brand">
          <span className="logo" aria-hidden>◆</span>
          <span className="name">Memory</span>
          <button className="primary" onClick={() => newNote()} disabled={!ready}>
            New
          </button>
        </header>
        <input
          ref={searchRef}
          className="search"
          type="search"
          placeholder="Search, or #tag   Ctrl K"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setQ('')}
          aria-label="Search notes"
        />
        <div className="result-meta" data-q={results.q}>
          {results.items.length.toLocaleString()}
          {results.cursor ? '+' : ''} {results.items.length === 1 ? 'note' : 'notes'} · {results.ms.toFixed(1)} ms
          {hasText && !results.ranked ? ' · newest first, type more to rank' : ''}
        </div>
        {tags.length > 0 && (
          <div className="tags">
            {tags.map((t) => (
              <button key={t.tag} className={`tag${q.trim() === `#${t.tag}` ? ' on' : ''}`} onClick={() => toggleTag(t.tag)}>
                #{t.tag} <span>{t.count}</span>
              </button>
            ))}
          </div>
        )}
        <ul className="list" ref={listRef}>
          {results.items.map((i) => (
            <li key={i.id}>
              <button className={`item${i.id === note?.id ? ' active' : ''}`} onClick={() => open(i.id)}>
                <span className="item-title">{i.title}</span>
                {i.snippet ? <span className="snippet">{highlight(i.snippet)}</span> : <span className="when">{when(i.updated)}</span>}
              </button>
            </li>
          ))}
          {results.cursor && <li ref={sentinelRef} className="more">Loading…</li>}
          {ready && !results.items.length && <li className="none">No notes match.</li>}
        </ul>
        <footer className="foot">
          <span>{stats ? `${stats.notes.toLocaleString()} notes · ${stats.links.toLocaleString()} links` : ''}</span>
          <label className="link-btn">
            Import
            <input
              type="file"
              multiple
              accept=".json,.md,.markdown,.txt"
              hidden
              onChange={(e) => e.target.files?.length && importFiles(e.target.files).then(() => (e.target.value = ''))}
            />
          </label>
          <button className="link-btn" onClick={exportAll}>
            Export
          </button>
        </footer>
      </aside>

      <main className="editor">
        {note ? (
          <>
            <div className="toolbar">
              <button className="back" onClick={() => flush().then(() => setNote(null))}>
                ← Notes
              </button>
              <span className="saved">{dirty ? 'Saving…' : 'Saved'}</span>
              <button className="danger" onClick={removeNote}>
                Delete
              </button>
            </div>
            <input
              ref={titleRef}
              className="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  bodyRef.current?.focus();
                }
              }}
              aria-label="Title"
            />
            {titleError && <div className="error">{titleError}</div>}
            <div className="body-wrap">
              <textarea
                ref={bodyRef}
                className="body"
                value={body}
                placeholder="Write… use [[ to link a note and #tags to organize."
                onChange={(e) => {
                  changeBody(e.target.value);
                  updateSuggest(e.target);
                }}
                onKeyDown={onBodyKeyDown}
                onClick={onBodyClick}
                onBlur={() => setSuggest(null)}
                aria-label="Note text"
              />
              {suggest && (
                <ul className="suggest" style={{ top: suggest.top, left: suggest.left }} role="listbox">
                  {suggest.items.map((s, i) => (
                    <li
                      key={s.id}
                      role="option"
                      aria-selected={i === suggest.index}
                      className={i === suggest.index ? 'on' : ''}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        acceptSuggestion(s.title);
                      }}
                    >
                      {s.title}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : (
          <div className="empty">{ready ? 'Pick a note, or press New.' : ''}</div>
        )}
      </main>

      {note && links && (
        <aside className="panel">
          <section>
            <h3>Tags</h3>
            {note.tags.length ? (
              <div className="tags">
                {note.tags.map((t) => (
                  <button key={t} className="tag" onClick={() => setQ(`#${t}`)}>
                    #{t}
                  </button>
                ))}
              </div>
            ) : (
              <p className="hint">Add #tags anywhere in the text.</p>
            )}
          </section>
          <section>
            <h3>
              Links <span>{links.outgoing.length}</span>
            </h3>
            {links.outgoing.length ? (
              <ul className="refs">
                {links.outgoing.map((l) => (
                  <li key={l.label}>
                    {l.id ? (
                      <button onClick={() => open(l.id!)}>{l.label}</button>
                    ) : (
                      <button className="open-link" onClick={() => newNote(l.label)} title="Create this note">
                        {l.label} <em>+ create</em>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint">Type [[ to link a note.</p>
            )}
          </section>
          <section>
            <h3>
              Backlinks <span>{links.backlinks.length}</span>
            </h3>
            {links.backlinks.length ? (
              <ul className="refs">
                {links.backlinks.map((b) => (
                  <li key={b.id}>
                    <button onClick={() => open(b.id)}>
                      {b.title}
                      <small>{b.context}</small>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint">No notes link here yet.</p>
            )}
          </section>
        </aside>
      )}

      {status?.state === 'waiting' && (
        <div className="overlay">Memory is open in another tab. Close it there and this tab will take over.</div>
      )}
      {busy && <div className="overlay">{busy}</div>}
      {status?.state === 'ready' && !status.persistent && (
        <div className="banner">This browser can’t store notes here (private window?). They’ll be lost when you close the tab — use Export.</div>
      )}
    </div>
  );
}

/** Renders FTS snippet markers (\x02 … \x03) as <mark> without using innerHTML. */
function highlight(s: string) {
  return s.split(/[\u0002\u0003]/).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

function when(ts: number) {
  const d = new Date(ts);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Caret position inside a textarea, measured with an off-screen mirror element. */
function caretXY(ta: HTMLTextAreaElement, pos: number) {
  const cs = getComputedStyle(ta);
  const div = document.createElement('div');
  for (const p of ['font', 'letterSpacing', 'lineHeight', 'padding', 'border', 'boxSizing', 'tabSize', 'width'] as const) {
    div.style[p] = cs[p];
  }
  Object.assign(div.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
  div.textContent = ta.value.slice(0, pos);
  const span = div.appendChild(document.createElement('span'));
  span.textContent = '​';
  document.body.appendChild(div);
  const top = span.offsetTop - ta.scrollTop + parseFloat(cs.lineHeight);
  const left = Math.min(span.offsetLeft - ta.scrollLeft, ta.clientWidth - 240);
  div.remove();
  return { top, left: Math.max(0, left) };
}
