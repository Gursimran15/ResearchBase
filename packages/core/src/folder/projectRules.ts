import { GROUP_SCOPE, type Op, type Pack } from '@researchbase/domain/folder/types';
import type { RightsBasis } from '@researchbase/domain/types';
import { INTERNAL_READING_BASES } from '@researchbase/domain/sharing/rights';
import type { ReplicaView } from './replica';

/**
 * Internal Research Group Reading in a folder group (D-235, ADR 0063 §4), as this computer reads the folder now.
 *
 * Both live in record kinds of their own, which ResearchBase 1.0.0-rc.6 skips (its link reads only the synchronized
 * kinds, its files only `file-version`): an older computer neither lists such a file nor rewrites its grant as an
 * ordinary one when it edits the version's record (R7-1-01).
 *
 * - **The project's option** is the record `reading-<project>` of kind `reading-rule`, in the project's scope (a
 *   restricted project's own, else the group's). It is on only when every head of that record says so and was written by
 *   a device of a person who is now an owner or an administrator of the group and not removed (R7-1-02). Anyone who
 *   writes may write a record; only they decide about the project's files. A member who writes the record, two heads
 *   that disagree, or an administrator who loses the role all leave it off until an owner or administrator writes it
 *   again. Renaming the project does not touch it.
 * - **A grant for internal reading** is a record of kind `reading-grant` of its own, written once by the person who
 *   shared and confirmed (`by`), in the scope of the version's record. It counts only when every head of it was written
 *   by a device of that person (R7-1-03), so the record proves who confirmed. Withdrawing it deletes it.
 *
 * Without a server each computer applies this for itself; a computer altered to ignore it is not stopped (K-109).
 */

export const READING_RULE = 'reading-rule';
export const READING_GRANT = 'reading-grant';
export const readingRuleId = (projectId: string) => `reading-${projectId}`;

type Ops = ReadonlyMap<string, { op: Op; pack: Pack }>;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const BASES: readonly string[] = INTERNAL_READING_BASES;

/** The carried body of every head of a record, with the person key and person id of its writer; null when any is missing or deleted. */
function headsOf(v: ReplicaView, ops: Ops, heads: readonly string[], kind: string): { body: Record<string, unknown>; personKey: string; person: string }[] | null {
  const charter = v.state!.charter;
  const out: { body: Record<string, unknown>; personKey: string; person: string }[] = [];
  for (const h of heads) {
    const made = ops.get(h);
    const b = made?.op.body;
    if (!made || made.op.deleted === true || !isObject(b) || b.kind !== kind || !isObject(b.body)) return null;
    const device = charter.devices.get(made.pack.device);
    if (!device) return null;
    out.push({ body: b.body, personKey: device.personKey, person: device.person });
  }
  return out.length ? out : null;
}

/** Whether a record of this scope may speak for this project: a restricted project's in its own scope, another's in the group's (R6-3-03). */
function fits(v: ReplicaView, scope: string, projectId: string): boolean {
  return v.state!.charter.projects.has(projectId) ? scope === projectId : scope === GROUP_SCOPE;
}

export function internalReadingProjects(v: ReplicaView, ops: Ops): Set<string> {
  const out = new Set<string>();
  const charter = v.state!.charter;
  for (const [key, r] of v.state!.records) {
    const cut = key.indexOf('/');
    const [scope, id] = [key.slice(0, cut), key.slice(cut + 1)];
    if (!id.startsWith('reading-') || r.shown.deleted) continue;
    const projectId = id.slice('reading-'.length);
    if (!fits(v, scope, projectId)) continue;
    const heads = headsOf(v, ops, r.heads, READING_RULE);
    if (!heads) continue;
    const decided = heads.every(({ body, person }) => {
      const p = charter.persons.get(person);
      return body.projectId === projectId && body.on === true && !!p && !p.removed && (p.owner || p.admin);
    });
    if (decided) out.add(projectId);
  }
  return out;
}

/** A grant for internal reading as the folder holds it; `holds` is computed against the project's option now. */
export interface ReadingGrant { id: string; scope: string; heads: string[]; workId: string; versionId: string; projectId: string; basis: RightsBasis; licence: string; by: string; at: string }

/** Every grant for internal reading this computer can read and that its sharer wrote, whether or not its project's option is on. */
export function readingGrants(v: ReplicaView, ops: Ops, reads: ReadonlySet<string>): ReadingGrant[] {
  const out: ReadingGrant[] = [];
  for (const [key, r] of [...v.state!.records].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const cut = key.indexOf('/');
    const [scope, id] = [key.slice(0, cut), key.slice(cut + 1)];
    if (!reads.has(scope) || r.shown.deleted || !ID.test(id)) continue;
    const heads = headsOf(v, ops, r.heads, READING_GRANT);
    if (!heads) continue;
    const b = heads[0]!.body;
    if (!ID.test(String(b.workId)) || !ID.test(String(b.versionId)) || !ID.test(String(b.projectId)) || !BASES.includes(String(b.basis)) || typeof b.by !== 'string' || typeof b.at !== 'string') continue;
    if (!fits(v, scope, String(b.projectId))) continue;
    // Written by the person it names, every head of it: an edit by anyone else leaves no grant (R7-1-03).
    if (!heads.every((h) => h.personKey === b.by && JSON.stringify(h.body) === JSON.stringify(b))) continue;
    out.push({
      id, scope, heads: [...r.heads], workId: String(b.workId), versionId: String(b.versionId), projectId: String(b.projectId), basis: b.basis as RightsBasis,
      licence: typeof b.licence === 'string' ? b.licence.slice(0, 200) : '', by: b.by, at: b.at,
    });
  }
  return out;
}
