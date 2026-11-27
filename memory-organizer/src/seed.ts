// Deterministic synthetic notes for scale testing (?seed=N in the app, and the bench script).
import type { NoteInput } from './engine.ts';

const WORDS = `idea meeting project research draft review plan design launch budget roadmap customer feedback
interview metric growth retention churn pricing hiring onboarding architecture database cache index query latency
throughput memory storage sync offline mobile desktop browser server deploy release bug fix test benchmark
paper book chapter quote summary insight question answer hypothesis experiment result analysis chart table
garden recipe travel health workout sleep habit journal reflection goal quarter week today tomorrow inbox
archive reference contact team partner vendor contract invoice tax legal policy security privacy audit
model training dataset prompt agent embedding vector graph link tag search ranking filter sort page cursor`.split(/\s+/);

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generate(count: number, seed = 42): NoteInput[] {
  const rand = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  // A larger vocabulary than WORDS so the index sees realistic term diversity.
  const vocab = [...WORDS, ...Array.from({ length: 5000 }, (_, i) => pick(WORDS).slice(0, 4) + i.toString(36))];
  const tags = Array.from({ length: 300 }, (_, i) => (i % 3 === 0 ? `area/${pick(WORDS)}${i}` : `${pick(WORDS)}${i}`));
  const titles: string[] = [];
  const start = Date.UTC(2024, 0, 1);
  return Array.from({ length: count }, (_, i) => {
    const title = `${pick(WORDS)} ${pick(WORDS)} ${i}`;
    const lines: string[] = [];
    const words = 60 + Math.floor(rand() * 140);
    for (let w = 0; w < words; w += 12) lines.push(Array.from({ length: 12 }, () => pick(vocab)).join(' '));
    for (let k = Math.floor(rand() * 4); k > 0; k--) lines.push(`#${pick(tags)}`);
    for (let k = Math.floor(rand() * 4); k > 0 && titles.length; k--) {
      // Skew links toward a few hub notes, like real knowledge bases.
      const target = rand() < 0.3 ? titles[Math.floor(rand() * Math.min(20, titles.length))] : pick(titles);
      lines.push(`See [[${target}]]`);
    }
    titles.push(title);
    const created = start + i * 60_000;
    return { title, body: lines.join('\n'), created, updated: created };
  });
}
