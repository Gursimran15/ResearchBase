import type { AiFragment, Id, ReaderState, TakenWords } from '../types';
import { asWords } from './answer';

/** Shorter words of a model can be the reader's own by chance: they count only where ResearchBase wrote them as the model's. */
const LONG = 20;
/** What is left of a line of a saved answer once the model's and the paper's words are out of it. */
const EMPTY = [/^A \(.*, (not )?checked by me\):\s*$/, /^\s*(In the paper: )?“”( \(.*\))?$/, /^Q:\s*$/];

/** `what` where it stands after `before` and ends its line. */
function afterMark(text: string, before: string, what: string): string {
  let out = text;
  for (let at = out.indexOf(before + what); at >= 0; at = out.indexOf(before + what, at + before.length)) {
    const end = at + before.length + what.length;
    if (end === out.length || out[end] === '\n') out = out.slice(0, at + before.length) + out.slice(end);
  }
  return out;
}

/** The model's words in an answer, also those before the reader changed them, and the passage shown with it. */
export const wordsOfModel = (f: Pick<AiFragment, 'text' | 'quote' | 'meta' | 'about'>): TakenWords[] => [
  { text: f.text, ...(f.quote ? { quote: f.quote.text } : {}) },
  ...(typeof f.meta?.original === 'string' ? [{ text: f.meta.original }] : []),
  ...(typeof f.meta?.why === 'string' ? [{ text: f.meta.why }] : []),
].map((w) => (f.about?.length ? { ...w, about: f.about } : w));

/**
 * The other papers and projects a text of the reader rests on, because words of an answer made with notes about them
 * stand in it (review M35-01). What the reader put into other words is theirs, and is not recognised.
 */
export function restsOn(text: string, said: readonly TakenWords[]): Id[] {
  const out = new Set<Id>();
  const t = text.replace(/\r\n/g, '\n');
  if (!t.trim()) return [];
  for (const w of said) {
    // Words that are nowhere in it are most of them: looked for first, because this is asked of a whole library (review M36-14).
    if (!w.about?.length || w.about.every((id) => out.has(id)) || !formsOf(w).some((f) => t.includes(f))) continue;
    if (ownWords(t, [{ text: w.text }]) !== t) for (const id of w.about) out.add(id);
  }
  return [...out];
}

const forms = new WeakMap<TakenWords, string[]>();
/** The words as a model wrote them, and as they were taken over. */
function formsOf(w: TakenWords): string[] {
  let f = forms.get(w);
  if (!f) forms.set(w, (f = w.text.trim() ? [...new Set([w.text.trim(), asWords(w.text.trim()).trim()])] : []));
  return f;
}

/**
 * A text of the reader without what a model said about the paper and without the passages shown with it (D-46, review
 * M33-02): a note saved from an answer, or a draft taken over. What the reader wrote around or instead of it stays.
 */
export function ownWords(text: string, said: readonly TakenWords[]): string {
  const of = (get: (f: TakenWords) => string | undefined) =>
    [...new Set(said.flatMap((f) => { const t = get(f)?.trim(); return t ? [t, asWords(t).trim()] : []; }))].sort((a, b) => b.length - a.length);
  let t = text.replace(/\r\n/g, '\n');
  for (const q of of((f) => f.quote)) {
    t = t.split(`“${q}”`).join('“”');
    if (q.length >= LONG) t = t.split(q).join('');
  }
  for (const m of of((f) => f.text)) {
    if (t.trim() === m) return '';
    t = afterMark(afterMark(t, ' by me): ', m), 'Q: ', m);
    if (m.length >= LONG) t = t.split(m).join('');
  }
  if (t === text) return text;
  return t.split('\n').filter((l) => !EMPTY.some((e) => e.test(l))).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The same for what stands in a reading state. */
export function ownReading(r: ReaderState, said: readonly TakenWords[]): ReaderState {
  const own = (s: string) => ownWords(s, said);
  const { pass1, pass3 } = r;
  return {
    ...r,
    ...(pass1 ? {
      pass1: {
        ...pass1,
        ...(pass1.fiveCs ? { fiveCs: Object.fromEntries(Object.entries(pass1.fiveCs).map(([k, v]) => [k, { ...v, text: own(v.text) }])) as typeof pass1.fiveCs } : {}),
        ...(pass1.considered ? { considered: Object.fromEntries(Object.entries(pass1.considered).map(([k, v]) => [k, own(v)])) as typeof pass1.considered } : {}),
        ...(pass1.plan ? { plan: pass1.plan.map(own) } : {}),
      },
    } : {}),
    ...(pass3 ? { pass3: { ...pass3, ...(pass3.rebuild ? { rebuild: own(pass3.rebuild) } : {}), ...(pass3.own ? { own: { leftOut: own(pass3.own.leftOut), added: own(pass3.own.added), notChallenged: own(pass3.own.notChallenged) } } : {}) } } : {}),
  };
}
