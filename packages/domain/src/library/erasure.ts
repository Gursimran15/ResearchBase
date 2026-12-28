import type { Id } from '../types';

/**
 * Deleting papers for good (U-14): what goes with them, and what has to stay for papers that are kept. Pure, so that
 * the number shown before and what is deleted after come from one place.
 */
export interface ErasureInput {
  /** Asked for; only papers in Trash count. */
  ids: readonly Id[];
  trashed: ReadonlySet<Id>;
  /** Everything of the library that names a paper by `workId`, also what is deleted already. */
  parts: readonly { id: Id; type: string; workId: Id | null }[];
  versions: readonly { id: Id; workId: Id; fileHash: string }[];
  merges: readonly { id: Id; keepId: Id; mergeId: Id }[];
  /** Links that nuggets of any paper make to another paper. */
  links: readonly { id: Id; workId: Id; targetId: Id }[];
}
export interface Erasure {
  works: Id[];
  /** Records that go with them, the papers' own included. */
  records: Id[];
  /** Files that no other paper uses. */
  files: string[];
  /** What a person wrote or marked, for the question before. */
  notes: number;
  nuggets: number;
  problems: number;
  versions: number;
  /** Papers whose merge cannot be undone afterwards; what came from them into the kept paper stays there. */
  merged: Id[];
  /** Papers that had been merged into one that goes: their files went there, so they go too. */
  along: Id[];
}

const WRITTEN = new Set(['annotation', 'note', 'nugget-link']);

export function planErasure(i: ErasureInput): Erasure {
  const asked = new Set(i.ids.filter((id) => i.trashed.has(id)));
  const going = new Set(asked);
  for (const id of going) for (const m of i.merges) if (m.keepId === id && i.trashed.has(m.mergeId)) going.add(m.mergeId);
  const works = [...going];
  const parts = i.parts.filter((p) => p.workId !== null && going.has(p.workId));
  const versions = i.versions.filter((v) => going.has(v.workId));
  const links = i.links.filter((l) => going.has(l.targetId) && !going.has(l.workId));
  const count = (type: string) => parts.filter((p) => p.type === type).length;
  const kept = new Set(i.versions.filter((v) => !going.has(v.workId)).map((v) => v.fileHash));
  const merges = i.merges.filter((m) => going.has(m.mergeId) || going.has(m.keepId));
  return {
    works,
    records: [...new Set([...works, ...parts.map((p) => p.id), ...versions.map((v) => v.id), ...links.map((l) => l.id), ...merges.map((m) => m.id)])],
    files: [...new Set(versions.map((v) => v.fileHash))].filter((h) => !kept.has(h)),
    notes: parts.filter((p) => WRITTEN.has(p.type)).length + links.length,
    nuggets: count('nugget'),
    problems: count('problem'),
    versions: versions.length,
    merged: i.merges.filter((m) => going.has(m.mergeId) && !going.has(m.keepId)).map((m) => m.mergeId),
    along: works.filter((id) => !asked.has(id)),
  };
}
