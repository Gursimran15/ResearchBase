import fs from 'node:fs';
import { GROUP_SCOPE, keyOf } from '@researchbase/domain/folder/types';
import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { FolderEntry, FolderFs } from './folderFs';
import { writeJson } from './groups';
import { pathOf } from './layout';
import { emptyMemory, scan } from './scan';
import { heldKeys, view } from './group';
import { readReplica, replicaRuns } from './replica';
import { joinedGroup, tempDirs } from './testing/groupKit';
import { publish, sealPack, signPack, type Author } from './write';

/**
 * ADR 0062 §15's timing budget (R6-3-09): 50,000 operations in 2,000 packs, applied from scratch within 60 seconds; and
 * a replica that has read what the cache holds does not read it again while nothing has changed.
 */

// Caches count their changes, as the application's do (R6-3b-12).
const t = tempDirs({ counted: true });
afterEach(() => t.cleanup());

describe('the budget of §15 (R6-3-09)', () => {
  it('50,000 operations in 2,000 packs are read, verified and judged from scratch within 60 seconds', async () => {
    const { owner: a } = await joinedGroup(t, []);
    const keys = await heldKeys(a.p, a.r);
    const v = await view(a.p, a.r);
    const me = v.state!.charter.devices.get(a.r.device)!;
    const epoch = v.state!.charter.epochs.get(GROUP_SCOPE)!.current[0]!;
    const key = keys.epochs.get(keyOf(GROUP_SCOPE, epoch))!;
    const author: Author = { group: a.r.group, device: a.r.device, keys: a.r.keys, sign: (text) => a.p.keys.sign(a.r.device, text) };
    let prev: string | null = null;
    for (let i = 0; i < 2000; i++) {
      const ops = Array.from({ length: 25 }, (_, j) => ({ record: `note-${i}-${j}`, body: { kind: 'page', project: null, body: { text: `Synthetic note ${i}.${j}` }, at: '2026-12-29T00:00:00Z' } }));
      const pack = await signPack(author, { scope: GROUP_SCOPE, epoch, prev, seq: i + 1, under: me.admit, ops });
      await publish(a.p.cache, a.p.folder, 'ops', sealPack(key, { scope: GROUP_SCOPE, epoch }, pack.object));
      prev = pack.id;
    }
    // A new port on the same cache: nothing of it was read before.
    const cache: FolderFs = { list: (r) => a.p.cache.list(r), read: (r) => a.p.cache.read(r), write: (r, b, o) => a.p.cache.write(r, b, o), remove: (r) => a.p.cache.remove(r), changes: (place) => a.p.cache.changes!(place) };
    const started = performance.now();
    const read = await readReplica(cache, keys, a.r.group, a.r.found);
    const took = performance.now() - started;
    expect(read.state!.validPacks.size).toBe(2000);
    expect([...read.state!.records.keys()].filter((k) => k.startsWith(`${GROUP_SCOPE}/note-`)).length).toBe(50_000);
    expect(took).toBeLessThan(60_000);
    // Asked again with nothing changed: not read again, and the cache is not listed either (R6-3b-12).
    const runs = replicaRuns.views;
    const again = performance.now();
    await readReplica(cache, keys, a.r.group, a.r.found);
    const hit = performance.now() - again;
    expect(replicaRuns.views).toBe(runs);
    expect(hit).toBeLessThan(100);
    // Recorded for the evidence: the times it took on this computer.
    process.stdout.write(`budget: 2000 packs, 50000 operations read from scratch in ${Math.round(took)} ms; asked again unchanged in ${Math.round(hit)} ms\n`);
    // Vitest keeps a passing test's output to itself: RB_BUDGET_OUT names a file for the numbers when they are wanted.
    if (process.env.RB_BUDGET_OUT) fs.writeFileSync(process.env.RB_BUDGET_OUT, `${Math.round(took)} ${Math.round(hit)}\n`);
  }, 600_000);

  it('a view asked for again with nothing changed is not read again; one new file makes one read', async () => {
    const { owner: a } = await joinedGroup(t, ['member']);
    await view(a.p, a.r);
    const before = { ...replicaRuns };
    for (let i = 0; i < 5; i++) await view(a.p, a.r);
    expect(replicaRuns).toEqual(before);
    const keys = await heldKeys(a.p, a.r);
    const v = await view(a.p, a.r);
    const me = v.state!.charter.devices.get(a.r.device)!;
    const epoch = v.state!.charter.epochs.get(GROUP_SCOPE)!.current[0]!;
    const author: Author = { group: a.r.group, device: a.r.device, keys: a.r.keys, sign: (text) => a.p.keys.sign(a.r.device, text) };
    const pack = await signPack(author, { scope: GROUP_SCOPE, epoch, prev: null, seq: 1, under: me.admit, ops: [] });
    await publish(a.p.cache, a.p.folder, 'ops', sealPack(keys.epochs.get(keyOf(GROUP_SCOPE, epoch))!, { scope: GROUP_SCOPE, epoch }, pack.object));
    await view(a.p, a.r);
    await view(a.p, a.r);
    expect(replicaRuns.views).toBe(before.views + 1);
  });
});

/** A folder in memory with `n` packs, as a provider's application leaves it: each file listed, stat-ed, unchanged. */
function folderOf(n: number): { fs: FolderFs; rels: string[] } {
  const dirs = new Map<string, FolderEntry[]>();
  const add = (dir: string, e: FolderEntry) => { const l = dirs.get(dir) ?? []; l.push(e); dirs.set(dir, l); };
  const rels: string[] = [];
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  for (let i = 0; i < n; i++) {
    const name = [...randomBytes(52)].map((b) => alphabet[b % 32]).join('');
    const rel = pathOf('ops', name);
    rels.push(rel);
    const [, sub, file] = rel.split('/');
    if (!dirs.has(`ops/${sub}`)) add('ops', { name: sub!, kind: 'folder', size: 0, mtimeMs: 0 });
    add(`ops/${sub}`, { name: file!, kind: 'file', size: 4096, mtimeMs: 1_798_000_000_000 + i });
  }
  add('', { name: 'ops', kind: 'folder', size: 0, mtimeMs: 0 });
  const none = async (): Promise<never> => { throw new Error('nothing is read or written in a look at an unchanged folder'); };
  return { rels, fs: { list: async (rel) => dirs.get(rel) ?? [], read: none, write: none, remove: none } };
}

describe('the cost of one look at a large folder (R6-4-13, ADR 0062 §9 and §15)', () => {
  // §9 expects up to 250,000 packs a year. A look lists and stats every file of the folder and of the cache, and saves
  // what it found in the group's record; nothing unchanged is read. Timed here without the disk's listing (a folder in
  // memory) but with the record's save, flushed and its previous copy kept (R6-4-09), on this computer's disk.
  for (const [n, bound] of [[50_000, 3_000], [250_000, 15_000]] as const) {
    it(`${n.toLocaleString('en')} files: a look at the unchanged folder, and its record saved, within ${bound / 1000} seconds`, async () => {
      const folder = folderOf(n);
      const seen = Object.fromEntries(folder.rels.map((rel, i) => [rel, { size: 4096, mtimeMs: 1_798_000_000_000 + i }]));
      const started = performance.now();
      const r = await scan(folder.fs, folder.fs, { ...emptyMemory(), seen }, { now: 0, random: () => 0 });
      const looked = performance.now() - started;
      expect([r.added.length, r.republish.length, r.copies.length, r.complete]).toEqual([0, 0, 0, true]);
      const file = path.join(t.path('record'), 'record.json');
      const saving = performance.now();
      writeJson(file, { v: 1, memory: r.memory });
      writeJson(file, { v: 1, memory: r.memory });
      const saved = (performance.now() - saving) / 2;
      const size = fs.statSync(file).size;
      if (process.env.RB_BUDGET_LOG) fs.appendFileSync(process.env.RB_BUDGET_LOG, `${JSON.stringify({ n, lookMs: Math.round(looked), saveMs: Math.round(saved), recordBytes: size })}\n`);
      expect(looked + saved).toBeLessThan(bound);
    }, 120_000);
  }
});
