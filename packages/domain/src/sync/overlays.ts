import type { Annotation, Author, Id, ReaderState } from '../types';

/**
 * Private overlays on shared documents (BACKLOG B-08): a member's private annotations, private notes and reading
 * progress on a paper of a group workspace.
 *
 * Where they live: in the member's personal database on this device, keyed by the shared paper and version, never in
 * the group workspace's database and never in its outbox. So nothing private can reach the server or the wire by
 * synchronization (TC-SHR-03), and a revocation lock on the workspace's database does not touch them. Personal
 * workspaces never reach the server (SECURITY "Projects and visibility"), so a member's second device does not see
 * them in v0.2; a server-stored, end-to-end encrypted private audience would be an owner decision (Q-15).
 *
 * Sharing a private annotation is one explicit action: a new shared annotation is written to the workspace with the
 * chosen project audience (authorized by `authorizeShareAnnotation`), and the private overlay is removed.
 */

/** A private overlay, as stored in the personal database. */
export type Overlay =
  | { kind: 'annotation'; workspaceId: Id; annotation: Annotation }
  | { kind: 'reader'; workspaceId: Id; reader: ReaderState }
  | { kind: 'note'; workspaceId: Id; workId: Id; body: string; createdAt: string };

/** Where a record about a group workspace's paper is stored. */
export function overlayHome(record: { type: 'annotation'; audience: Annotation['audience'] } | { type: 'reader' } | { type: 'note'; private: boolean }): 'personal' | 'workspace' {
  switch (record.type) {
    case 'annotation':
      return record.audience.kind === 'private' ? 'personal' : 'workspace';
    case 'reader':
      // Reading progress is always private (REQ-RDR-09: per reader).
      return 'personal';
    case 'note':
      return record.private ? 'personal' : 'workspace';
  }
}

/** Whether a change may be queued for the group server: never for a record whose home is the personal database. */
export function mayQueue(record: Parameters<typeof overlayHome>[0]): boolean {
  return overlayHome(record) === 'workspace';
}

/** The bibliographic facts of a paper kept beside a member's own text when access ends. */
export interface KeptCitation {
  title: string;
  authors: Author[];
  year: number | null;
  doi?: string;
}

/** A member's own text kept after access to a shared paper ended (D-46, B-08). */
export interface KeptNote {
  body: string;
  citation: KeptCitation;
  /** Where it was written, for the member's own record: the workspace's name and the kind of overlay. */
  from: string;
}

/** The labels of a reader's own first-pass and third-pass writing, as kept (review M11-04). */
const FIVE_C_LABEL = { category: 'Category', context: 'Context', correctness: 'Correctness', contributions: 'Contributions', clarity: 'Clarity' } as const;
const CONSIDERED_LABEL = { credentials: 'Credentials', audience: 'Audience', overt: 'Overt aims', covert: 'Covert aims' } as const;

/** The text a reader wrote in their reading state: the five Cs, what they considered, their plan, their rebuild and its comparison. */
export function readerText(r: ReaderState): string {
  const parts: string[] = [];
  for (const [k, label] of Object.entries(FIVE_C_LABEL) as [keyof typeof FIVE_C_LABEL, string][]) {
    const text = r.pass1?.fiveCs?.[k]?.text?.trim();
    if (text) parts.push(`${label}: ${text}`);
  }
  for (const [k, label] of Object.entries(CONSIDERED_LABEL) as [keyof typeof CONSIDERED_LABEL, string][]) {
    const text = r.pass1?.considered?.[k]?.trim();
    if (text) parts.push(`${label}: ${text}`);
  }
  const plan = (r.pass1?.plan ?? []).map((s) => s.trim()).filter(Boolean);
  if (plan.length) parts.push(`Plan:\n${plan.map((s) => `- ${s}`).join('\n')}`);
  const rebuild = r.pass3?.rebuild?.trim();
  if (rebuild) parts.push(`Rebuilt from memory:\n${rebuild}`);
  for (const [k, label] of [['leftOut', 'Left out of the rebuild'], ['added', 'Added in the rebuild'], ['notChallenged', 'Not challenged']] as const) {
    const text = r.pass3?.own?.[k]?.trim();
    if (text) parts.push(`${label}:\n${text}`);
  }
  return parts.join('\n\n');
}

/**
 * What remains of a member's private overlays on a paper when their access to it ends (D-46). With the project's
 * policy `keep-text`, the text they wrote themselves is kept in their personal library with the paper's citation:
 * an annotation's body and their replies, a note, and the writing in their reading state (the five Cs, what they
 * considered, their plan, and their third-pass rebuild; review M11-04). Quotations, their context and positions,
 * region rectangles, reading progress (piece states, last position, background marks, chosen neighbours) and anything
 * written by others are dropped, because they reproduce or describe the shared document. With `discard`, nothing is
 * kept. Empty texts are not kept.
 */
export function keptAfterAccessEnds(overlays: readonly Overlay[], memberId: Id, policy: 'keep-text' | 'discard', citation: KeptCitation, workspaceName: string): KeptNote[] {
  if (policy === 'discard') return [];
  const out: KeptNote[] = [];
  for (const o of overlays) {
    if (o.kind === 'annotation') {
      if (o.annotation.authorId !== memberId) continue;
      const own = [o.annotation.body, ...o.annotation.replies.filter((r) => r.authorId === memberId).map((r) => r.body)].map((s) => s.trim()).filter(Boolean);
      if (own.length) out.push({ body: own.join('\n\n'), citation, from: `Your annotation in ${workspaceName}` });
    } else if (o.kind === 'note') {
      const body = o.body.trim();
      if (body) out.push({ body, citation, from: `Your note in ${workspaceName}` });
    } else if (o.kind === 'reader' && o.reader.readerId === memberId) {
      const body = readerText(o.reader);
      if (body) out.push({ body, citation, from: `Your reading notes in ${workspaceName}` });
    }
  }
  return out;
}
