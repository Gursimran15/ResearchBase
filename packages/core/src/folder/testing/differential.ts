import { expect } from 'vitest';
import { GROUP_SCOPE, type Op } from '@researchbase/domain/folder/types';
import { SYNC_KINDS, WORK_FIELDS } from '@researchbase/domain/sync/client';
import { view } from '../group';
import type { FolderGroups } from '../groups';

type View = Awaited<ReturnType<typeof view>>;
type Store = {
  get(id: string, o?: { includeDeleted?: boolean }): { meta: { deletedAt: string | null; type: string }; data: unknown } | null;
  list(type: string): { meta: { id: string } }[];
};
type Workspace = { store: Store; link: { records: { hidden: { id: string }[] } } | null };

/**
 * B-7b (R6-1-11): what a computer's workspace holds equals the model's state over the files and keys it holds. Each
 * record the model shows in a scope this computer reads, of the kinds a workspace stores (`SYNC_KINDS`: papers, folders
 * and their papers, and the shared talk), with one head, is in the workspace's store of that kind with every field of
 * the operation shown (the store adds its own: its id, when it was taken in), a paper's travelling fields equal both
 * ways, or not live there when the model shows it deleted; and every record of those kinds live in the store is one the
 * model shows live. Not compared (R6-4g-06): project names and shared files, which are the charter's and the files'
 * own; records with several heads, merged by the link field by field (§8.7), whose being live is asserted and whose
 * bodies are left to the conflict tests; a record held in two readable scopes, shown in one only (the link's `hidden`,
 * taken from the product under test). Gives how many it compared.
 */
export function differential(w: unknown, v: View, reads: ReadonlySet<string>): number {
  const ws = w as Workspace | null;
  expect(ws).not.toBeNull();
  const hidden = new Set((ws!.link?.records.hidden ?? []).map((h) => h.id));
  const ops = new Map<string, Op>();
  for (const raw of v.packs as { id: string; ops?: Op[] }[]) if (raw.ops && v.state!.validPacks.has(raw.id)) raw.ops.forEach((op, i) => ops.set(`${raw.id}:${i}`, op));
  const live = new Set<string>();
  let checked = 0;
  for (const [key, r] of v.state!.records) {
    const scope = key.slice(0, key.indexOf('/'));
    const rid = key.slice(key.indexOf('/') + 1);
    if ((scope !== GROUP_SCOPE && !reads.has(scope)) || hidden.has(rid)) continue;
    const shown = ops.get(r.shown.op)?.body as { kind?: string; body?: unknown } | undefined;
    if (!shown?.kind || !(SYNC_KINDS as readonly string[]).includes(shown.kind)) continue;
    if (!r.shown.deleted) live.add(rid);
    if (r.heads.length !== 1) {
      // Several heads: held live while the model shows it live.
      if (!r.shown.deleted) expect([rid, ws!.store.get(rid) !== null]).toEqual([rid, true]);
      continue;
    }
    const stored = ws!.store.get(rid, { includeDeleted: true });
    if (r.shown.deleted) expect([rid, stored === null || stored.meta.deletedAt !== null]).toEqual([rid, true]);
    else {
      expect([rid, stored?.meta.deletedAt ?? null, stored?.meta.type]).toEqual([rid, null, shown.kind]);
      expect(stored!.data).toMatchObject(shown.body as object);
      // A paper's fields that travel are equal both ways, so a field the store kept and the operation no longer carries
      // shows (R6-4g-06); the store's own fields (tags, when it was added...) are left out.
      if (shown.kind === 'work') expect([rid, travelling(stored!.data)]).toEqual([rid, travelling(shown.body)]);
    }
    checked++;
  }
  for (const kind of SYNC_KINDS) for (const s of ws!.store.list(kind)) if (!hidden.has(s.meta.id)) expect([s.meta.id, live.has(s.meta.id)]).toEqual([s.meta.id, true]);
  return checked;
}

const travelling = (x: unknown): Record<string, unknown> => {
  const o = x as Record<string, unknown>;
  return Object.fromEntries(WORK_FIELDS.filter((f) => o[f] !== undefined && o[f] !== null).map((f) => [f, o[f]]));
};

/** The differential for one computer's `FolderGroups` and one of its groups: its view, its readable scopes, its store. */
export async function differentialOf(g: FolderGroups, workspaceId: string): Promise<number> {
  const l = (g as unknown as { live: Map<string, { ports: Parameters<typeof view>[0]; record: Parameters<typeof view>[1] }> }).live.get(workspaceId)!;
  const v = await view(l.ports, l.record);
  const reads = new Set([...v.state!.charter.readers].filter(([, ds]) => ds.has(l.record.device)).map(([s]) => s));
  return differential(g.workspace(workspaceId), v, reads);
}
