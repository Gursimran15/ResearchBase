import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nodeFolderFs, type FolderFs } from '../folderFs';
import { approve, completeJoin, createGroup, invite, pendingRequests, requestToJoin, view, writePack, type GroupRecord, type Ports } from '../group';
import { emptyLinkState, FolderLink, linkKey, type LinkState } from '../link';
import { applyScan, scan } from '../scan';
import { memoryKeys } from './memoryKeys';

/** Cheap check codes for tests; the application uses the full cost. */
export const FAST = { N: 2 ** 10, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };

/** Temporary folders for a test, removed by `cleanup`. */
/** `counted`: caches (tags starting with `cache`) count their changes, as the application's do (R6-3b-12). */
export function tempDirs(o: { counted?: boolean } = {}) {
  const dirs: string[] = [];
  return {
    dir(tag: string): FolderFs {
      const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `rb-${tag}-`)));
      dirs.push(d);
      return nodeFolderFs(d, { onlyWriter: !!o.counted && tag.startsWith('cache') });
    },
    path(tag: string): string {
      const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `rb-${tag}-`)));
      dirs.push(d);
      return d;
    },
    cleanup() {
      for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
    },
  };
}

/** One computer of a folder group: its ports and its record, kept up to date by the helpers. */
export interface Computer {
  p: Ports;
  r: GroupRecord;
}

/** A scan of the folder into a computer's cache, publishing what it decided, as the application's loop does. */
export async function syncOnce(c: Computer): Promise<void> {
  const s = await scan(c.p.folder, c.p.cache, c.r.memory, { now: Date.now(), random: () => 0, founding: undefined });
  await applyScan(c.p.folder, c.p.cache, s);
  c.r = { ...c.r, memory: s.memory };
}

/** A group founded on A, with each further computer joined under the role given, every replica up to date. */
export async function joinedGroup(t: ReturnType<typeof tempDirs>, roles: readonly ('member' | 'reader')[], folder: FolderFs = t.dir('shared')): Promise<{ folder: FolderFs; owner: Computer; others: Computer[]; recoveryCode: string }> {
  const a: Ports = { keys: memoryKeys(), folder, cache: t.dir('cache-a') };
  const made = await createGroup(a, { groupName: 'Reading group', personName: 'Ada' });
  const owner: Computer = { p: a, r: made.record };
  const others: Computer[] = [];
  for (const [i, role] of roles.entries()) {
    const p: Ports = { keys: memoryKeys(), folder, cache: t.dir(`cache-${i}`) };
    const inv = await invite(a, owner.r, role);
    owner.r = inv.record;
    const joined = await requestToJoin(p, inv.code, `Person ${i + 1}`, FAST);
    const c: Computer = { p, r: joined.record };
    await syncOnce(c);
    await syncOnce(owner);
    const pending = (await pendingRequests(a, owner.r)).find((x) => x.device === c.r.device)!;
    owner.r = await approve(a, owner.r, pending, await joined.checkCode, FAST);
    await syncOnce(c);
    c.r = (await completeJoin(p, c.r)).record;
    others.push(c);
  }
  for (const c of [owner, ...others]) await syncOnce(c);
  return { folder, owner, others, recoveryCode: made.recoveryCode };
}

/** A folder link for a computer, its state kept in memory. */
export async function linkFor(c: Computer, workspaceId = 'ws-folder'): Promise<{ link: FolderLink; verify: (text: string, signature: string) => Promise<boolean>; state: () => LinkState }> {
  let saved: LinkState | null = null;
  const key = await linkKey();
  const link = new FolderLink({
    workspaceId,
    device: c.r.device,
    view: () => view(c.p, c.r),
    write: async (ops, scope) => {
      const w = await writePack(c.p, c.r, ops, scope);
      c.r = w.record;
      return w.id;
    },
    load: () => saved,
    save: (s) => { saved = s; },
  }, key);
  return { link, verify: key.verify, state: () => saved ?? emptyLinkState() };
}
