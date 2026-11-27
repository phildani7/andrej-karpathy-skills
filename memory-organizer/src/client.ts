// Typed promise wrapper around the database worker.
import type { Engine } from './engine.ts';
import type { Status } from './worker.ts';

type Async<T> = { [K in keyof T]: T[K] extends (...a: infer A) => infer R ? (...a: A) => Promise<R> : never };
export type Api = Async<Engine & { seed(n: number): number }>;

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let nextId = 0;
let onStatus: (s: Status) => void = () => {};
let lastStatus: Status | null = null;

worker.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === 'status') return onStatus((lastStatus = msg.status));
  const p = pending.get(msg.id)!;
  pending.delete(msg.id);
  if ('error' in msg) p.reject(new Error(msg.error));
  else p.resolve(msg.result);
};

export const api = new Proxy({} as Api, {
  get: (_, method: string) => (...args: unknown[]) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, method, args });
    }),
});

export function watchStatus(cb: (s: Status) => void) {
  onStatus = cb;
  if (lastStatus) cb(lastStatus);
}
