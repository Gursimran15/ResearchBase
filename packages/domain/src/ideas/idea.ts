import type { Id, Idea, IdeaField, IsoDate } from '../types';

/** The template of an idea, in the order it is shown (REQ-IDEA-02). */
export const IDEA_FIELDS: readonly { field: IdeaField; label: string; hint: string }[] = [
  { field: 'problem', label: 'Problem', hint: 'What is wrong or unknown, in one or two sentences.' },
  { field: 'motivation', label: 'Motivation', hint: 'Why it matters, and to whom.' },
  { field: 'literature', label: 'Existing literature', hint: 'What is known already, and from which papers.' },
  { field: 'gap', label: 'Gap in existing work', hint: 'What the papers you read leave open. Cite them.' },
  { field: 'hypothesis', label: 'Hypothesis', hint: 'A claim that could turn out false.' },
  { field: 'novelty', label: 'Novelty', hint: 'Why this has not been done. Provisional until you checked it against a literature search.' },
  { field: 'merit', label: 'Intellectual merit', hint: 'What we would learn even if it fails.' },
  { field: 'impact', label: 'Broader impact', hint: 'Who would be better off if it works.' },
  { field: 'feasibility', label: 'Feasibility', hint: 'Data, tools, time and skills it needs, and what is missing.' },
  { field: 'evaluation', label: 'Evaluation plan', hint: 'How we would know it worked: metrics, baselines, datasets.' },
  { field: 'risks', label: 'Risks', hint: 'What could make it fail, and the fallback.' },
  { field: 'venues', label: 'Possible venues', hint: 'Where results would fit.' },
  { field: 'people', label: 'People who take part', hint: 'Who works on it with you, and on what.' },
];

export const emptyFields = (): Record<IdeaField, string> => Object.fromEntries(IDEA_FIELDS.map(({ field }) => [field, ''])) as Record<IdeaField, string>;

/** More papers than these cannot be compared in one request, nor read in one list. */
export const IDEA_PAPERS = 100;
/** Papers and nuggets that are put to an idea or taken away: only these are named, never the whole list. */
export interface IdeaLinks { papers?: { add?: Id[]; remove?: Id[] }; nuggets?: { add?: Id[]; remove?: Id[] } }
export function linkedAfter(i: Pick<Idea, 'linkedWorkIds' | 'nuggetIds'>, c: IdeaLinks): Required<Pick<Idea, 'linkedWorkIds' | 'nuggetIds'>> {
  const after = (had: readonly Id[], x: { add?: Id[]; remove?: Id[] } = {}) => [...new Set([...had.filter((id) => !x.remove?.includes(id)), ...(x.add ?? [])])];
  return { linkedWorkIds: after(i.linkedWorkIds, c.papers), nuggetIds: after(i.nuggetIds ?? [], c.nuggets) };
}

/** What says what the idea is. A check of its novelty was about these words and no others. */
const CLAIM: readonly IdeaField[] = ['problem', 'literature', 'gap', 'hypothesis', 'novelty'];

/**
 * Whether the novelty counts as checked after a change (REQ-IDEA-04): only a person says so, and it holds for the words
 * that were there. A change that says so itself is about the words it brings.
 */
export function noveltyAfter(was: Idea | undefined, now: Pick<Idea, 'title' | 'fields'>, said: boolean | undefined, at: IsoDate): Pick<Idea, 'noveltyVerified' | 'noveltyCheckedAt'> {
  const same = !!was && was.title === now.title && CLAIM.every((f) => (was.fields[f] ?? '') === (now.fields[f] ?? ''));
  const held = !!was?.noveltyVerified && same;
  // A whole record that is written back says what it said before: that is no new check.
  const anew = said === true && !was?.noveltyVerified;
  if (said === false || (!held && !anew)) return { noveltyVerified: false };
  return { noveltyVerified: true, ...(anew ? { noveltyCheckedAt: at } : was?.noveltyCheckedAt ? { noveltyCheckedAt: was.noveltyCheckedAt } : {}) };
}
