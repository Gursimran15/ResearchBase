import type { OptionalDetails } from '@researchbase/domain/biblio/fields';
import { createHash } from 'node:crypto';
import { ownReading, ownWords, wordsOfModel } from '@researchbase/domain/ai/own';
import { keptAfterAccessEnds, type Overlay } from '@researchbase/domain/sync/overlays';
import type { AiFragment, Annotation, Id, Nugget, NuggetLink, OpenProblem, ReaderState, TakenWords, Work } from '@researchbase/domain/types';
import type { PaperNote } from '@researchbase/domain/biblio/zoteroView';

/**
 * A paper of a group that the person read here (B-08, ADR 0023). It is a record of the personal library's database, which
 * is never exchanged, and holds what their notes are about: the citation and the versions, without the file or its text.
 */
export interface GroupPaperRecord {
  id: Id;
  title: string;
  groupId: Id;
  memberId: Id;
  workId: Id;
  groupName: string;
  citation: Pick<Work, 'title' | 'authors' | 'year' | 'venue' | 'entryType' | 'status' | 'citationKey'> & OptionalDetails;
  versions: { id: Id; label: string; fileName: string; size: number; pages: number; read: number; truncatedAfter: number | null; openedAt: string }[];
}

/**
 * One for each paper and membership: what an earlier membership wrote goes with it, also when the same person joins again.
 * Not the group's own identifier, which its server chose and which may be in the personal library already.
 */
export function groupPaperId(workspaceId: string, memberId: string, workId: string): Id {
  return `gp_${createHash('sha256').update(JSON.stringify([workspaceId, memberId, workId])).digest('hex').slice(0, 40)}`;
}

/** What the reader answered themselves to a question about the paper; what a model wrote about it is the group's content. */
function ownAnswer(f: AiFragment, had: Set<string>): string {
  const own = typeof f.meta?.answer === 'string' ? f.meta.answer.trim() : '';
  const key = JSON.stringify([f.meta?.questionId, own]);
  if (had.has(key)) return '';
  had.add(key);
  return own;
}

type About = { type: string; data: unknown };
/** A record about the paper with only the reader's own words in it: what came from a model or the paper is the group's (review M33-02). */
function ofReader({ type, data }: About, answers: readonly TakenWords[]): unknown {
  const said = [...answers, ...((data as { taken?: TakenWords[] }).taken ?? [])];
  const own = (s: string) => ownWords(s, said);
  if (type === 'reader') return ownReading(data as ReaderState, said);
  if (type === 'note') return { ...(data as PaperNote), body: own((data as PaperNote).body) };
  if (type === 'nugget') {
    const n = data as Nugget;
    // Kept without a word of their own, its text is the passage.
    return { ...n, text: ownWords(n.text, n.quote ? [...said, { text: n.quote }] : said) };
  }
  if (type === 'nugget-link') return { ...(data as NuggetLink), text: own((data as NuggetLink).text), remark: own((data as NuggetLink).remark) };
  if (type === 'problem') return { ...(data as OpenProblem), title: own((data as OpenProblem).title), whyItMatters: own((data as OpenProblem).whyItMatters) };
  const a = data as Annotation;
  return { ...a, body: own(a.body), replies: a.replies.map((r) => ({ ...r, body: own(r.body) })) };
}

/** Whether an open problem is in the reader's own words only. */
export function allOwn(p: OpenProblem, answers: readonly AiFragment[]): boolean {
  const x: About = { type: 'problem', data: p };
  return !p.model && JSON.stringify(ofReader(x, answers.flatMap(wordsOfModel))) === JSON.stringify(p);
}

/** What the reader said in a record they kept in Pass 3; passages of the paper and of the other side are not theirs. */
function keptText({ type, data }: About): string {
  if (type === 'nugget') return (data as Nugget).text;
  if (type === 'nugget-link') return [(data as NuggetLink).text, (data as NuggetLink).remark].filter(Boolean).join('\n\n');
  const p = data as OpenProblem;
  return [p.title, p.whyItMatters].filter(Boolean).join('\n\n');
}

/** The record with the words of an answer that still stand in it remembered, before the answer is removed; null when there are none. */
export function remembering(x: About, f: AiFragment): unknown {
  const words = wordsOfModel(f);
  if (JSON.stringify(ofReader(x, words)) === JSON.stringify(ofReader(x, []))) return null;
  const was = x.data as { taken?: TakenWords[] };
  return { ...was, taken: [...(was.taken ?? []), ...words] };
}

/**
 * The same for the rules of other papers: an answer made with notes about them is removed, and what the reader took over
 * from it still goes nowhere they forbid (review M35-01). Null when nothing of it stands there.
 */
export function rememberingRests(x: About, f: AiFragment): unknown {
  if (!f.about?.length) return null;
  const { taken, ...data } = x.data as { taken?: TakenWords[] };
  const stands = (w: TakenWords) => JSON.stringify(ofReader({ type: x.type, data }, [w])) !== JSON.stringify(ofReader({ type: x.type, data }, []));
  const words = wordsOfModel(f).map(({ text, about }): TakenWords => ({ text, about })).filter(stands);
  const term = String(f.meta?.bgId);
  if (f.kind === 'background' && x.type === 'reader' && (x.data as ReaderState).pass1.background[term]) words.push({ text: '', term, about: f.about });
  return words.length ? { ...data, taken: [...(taken ?? []), ...words] } : null;
}

/** The person's own words about a paper whose access ended, each with where it was written. */
export function keptNotes(p: GroupPaperRecord, about: readonly About[], ownerId: Id): string[] {
  // One answer stands beside each remark a model made about it, and is kept once.
  const answers = new Set<string>();
  const said = about.filter((x) => x.type === 'ai').flatMap((x) => wordsOfModel(x.data as AiFragment));
  const overlays = about.map((x): Overlay => {
    const { type } = x;
    const data = type === 'ai' ? x.data : ofReader(x, said);
    if (type === 'annotation') return { kind: 'annotation', workspaceId: p.groupId, annotation: data as Annotation };
    if (type === 'ai') return { kind: 'note', workspaceId: p.groupId, workId: p.workId, body: ownAnswer(data as AiFragment, answers), createdAt: (data as AiFragment).createdAt };
    if (type === 'nugget' || type === 'nugget-link' || type === 'problem') return { kind: 'note', workspaceId: p.groupId, workId: p.workId, body: keptText({ type, data }), createdAt: '' };
    if (type === 'reader') return { kind: 'reader', workspaceId: p.groupId, reader: data as ReaderState };
    return { kind: 'note', workspaceId: p.groupId, workId: p.workId, body: (data as PaperNote).body, createdAt: (data as PaperNote).createdAt };
  });
  return keptAfterAccessEnds(overlays, ownerId, 'keep-text', p.citation, p.groupName).map((k) => `${k.from}\n\n${k.body}`);
}
