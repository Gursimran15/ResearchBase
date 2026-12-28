import type { AiFragment, Id } from '../types';

/**
 * Conversations about a paper (REQ-AI-07): the answers of one request are a turn, and turns that follow on one another
 * a thread. Answers from before there were threads are kept together by their question, as they were shown.
 */
type Answer = Pick<AiFragment, 'meta'>;
export const turnOf = (f: Answer): string => String(f.meta?.turn ?? `q:${String(f.meta?.question ?? '')}`);
export const threadOf = (f: Answer): string => String(f.meta?.thread ?? turnOf(f));

export interface Turn<T> { key: string; question: string; answers: T[] }
export interface Thread<T> { key: string; turns: Turn<T>[] }

/** Threads and their turns in the order in which they began. */
export function threadsOf<T extends Answer>(answers: readonly T[]): Thread<T>[] {
  const threads = new Map<string, Map<string, Turn<T>>>();
  for (const f of answers) {
    const turns = threads.get(threadOf(f)) ?? new Map<string, Turn<T>>();
    threads.set(threadOf(f), turns);
    const turn = turns.get(turnOf(f));
    if (turn) turn.answers.push(f);
    else turns.set(turnOf(f), { key: turnOf(f), question: String(f.meta?.question ?? ''), answers: [f] });
  }
  return [...threads].map(([key, turns]) => ({ key, turns: [...turns.values()] }));
}

/** What was said before, the latest turns first to fit, in the order it was said. A turn goes whole or not at all. */
export function earlierText<T extends Answer & { id: Id; text: string }>(turns: readonly Turn<T>[], room: number): { text: string; used: T[]; left: number } {
  const out: string[] = [];
  const used: T[] = [];
  for (const t of [...turns].reverse()) {
    const text = `Question: ${t.question}\n${t.answers.map((a) => `Answer: ${a.text}`).join('\n')}`;
    if (text.length + 2 > room) break;
    room -= text.length + 2;
    out.unshift(text);
    used.push(...t.answers);
  }
  return { text: out.join('\n\n'), used, left: turns.length - out.length };
}
