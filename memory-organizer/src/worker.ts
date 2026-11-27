// Owns the database. Runs off the main thread so queries never block typing or scrolling.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { createEngine, type Engine } from './engine.ts';
import { generate } from './seed.ts';
import { WELCOME } from './welcome.ts';

export type Status = { state: 'waiting' } | { state: 'ready'; persistent: boolean };

const post = (msg: unknown) => (self as unknown as { postMessage(m: unknown): void }).postMessage(msg);

/** The OPFS pool VFS allows one connection, so one tab owns the DB; others wait for it to close. */
function acquireLock(): Promise<void> {
  if (!navigator.locks) return Promise.resolve();
  return new Promise((resolve) => {
    const hold = () => (resolve(), new Promise<never>(() => {}));
    navigator.locks.request('memory-organizer-db', { ifAvailable: true }, (lock) => {
      if (lock) return hold();
      post({ type: 'status', status: { state: 'waiting' } satisfies Status });
      navigator.locks.request('memory-organizer-db', hold);
    });
  });
}

async function open(): Promise<Engine> {
  await acquireLock();
  const sqlite3 = await sqlite3InitModule();
  let engine: Engine;
  let persistent = true;
  try {
    const pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'memory-organizer' });
    const db = new pool.OpfsSAHPoolDb('/memory.sqlite3');
    db.exec('PRAGMA cache_size = -32000'); // 32 MB page cache
    engine = createEngine(db);
  } catch (err) {
    console.warn('OPFS unavailable; notes will not persist', err);
    persistent = false;
    engine = createEngine(new sqlite3.oo1.DB(':memory:'));
  }
  if (engine.stats().notes === 0) engine.importNotes(WELCOME);
  post({ type: 'status', status: { state: 'ready', persistent } satisfies Status });
  return engine;
}

const ready = open();
const extra = {
  seed: (e: Engine, n: number) => e.importNotes(generate(n, Date.now())),
};

self.onmessage = async (ev: MessageEvent<{ id: number; method: string; args: unknown[] }>) => {
  const { id, method, args } = ev.data;
  try {
    const engine = await ready;
    const result =
      method in extra
        ? (extra as Record<string, (e: Engine, ...a: unknown[]) => unknown>)[method](engine, ...args)
        : (engine as unknown as Record<string, (...a: unknown[]) => unknown>)[method](...args);
    post({ id, result });
  } catch (err) {
    post({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
