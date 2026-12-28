import type { HighlightCategory } from '../types';
import file from './method.json' with { type: 'json' };

/**
 * Prompts, the question ladder and the highlight categories (READ-PRIN-05): data, not code. The authors of the method
 * do not claim that their wording or categories are the best, so a reader may replace any of it (TC-RD-12).
 */
export type MethodCategory = Exclude<HighlightCategory, 'note'>;
export type TaskId = keyof (typeof file)['tasks'];
export interface Method {
  source: string;
  rules: string[];
  /** For a search with an agent's help, in place of the rules: it is about no single paper. */
  lookup: string[];
  basis: string;
  /** A category left out is neither asked for nor taken from an answer. */
  categories: Partial<Record<MethodCategory, { label: string; meaning: string }>>;
  ladder: { id: string; ask: string }[];
  tasks: Record<TaskId, string>;
}

export const METHOD: Method = file;

const MAX = 4_000;
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= MAX;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The given parts in place of the built-in ones; a part that cannot be used is named and the built-in one stays. */
export function methodWith(given: unknown): { method: Method; problems: string[] } {
  const method: Method = { ...METHOD, tasks: { ...METHOD.tasks } };
  const problems: string[] = [];
  if (!record(given)) return { method, problems: ['The file does not hold a method.'] };
  for (const [key, v] of Object.entries(given)) {
    if (key === 'source' || key === 'basis') {
      if (text(v)) method[key] = v;
      else problems.push(key);
    } else if (key === 'rules' || key === 'lookup') {
      if (Array.isArray(v) && v.length > 0 && v.length <= 30 && v.every(text)) method[key] = v;
      else problems.push(key);
    } else if (key === 'categories') {
      const known = Object.entries(record(v) ? v : {}).filter(([id, c]) => Object.hasOwn(METHOD.categories, id) && record(c) && text(c.label) && text(c.meaning));
      if (record(v) && known.length && known.length === Object.keys(v).length) {
        method.categories = Object.fromEntries(known.map(([id, c]) => [id, { label: (c as { label: string }).label, meaning: (c as { meaning: string }).meaning }]));
      } else problems.push(key);
    } else if (key === 'ladder') {
      if (Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every((r) => record(r) && text(r.id) && text(r.ask))) method.ladder = v.map((r: { id: string; ask: string }) => ({ id: r.id, ask: r.ask }));
      else problems.push(key);
    } else if (key === 'tasks') {
      if (!record(v)) problems.push(key);
      else for (const [id, t] of Object.entries(v)) {
        if (Object.hasOwn(METHOD.tasks, id) && text(t)) method.tasks[id as TaskId] = t;
        else problems.push(`tasks.${id}`);
      }
    } else problems.push(key);
  }
  return { method, problems };
}
