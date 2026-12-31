import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { InProcessExtractor } from '../pdf/inProcess';
import { pdfjsPackageDir } from '../pdf/extract';
import { LocalCore } from '../service/localCore';
import { syntheticPdf } from '../testing';
import { memoryKeys } from './testing/memoryKeys';

/**
 * A paper's several files through a shared folder (RUN6 goal §5, M5): a preprint and its published version, shared by one
 * computer under one paper of the group, listed with their labels on another, opened there with the bytes that were
 * shared, and withdrawn one by one. A file is shared with the kind it has in the person's own library (a supplement comes
 * from a Zotero import); a supplement through the folder is `files.test.ts`'s. Two whole cores on one folder, which stands for
 * a folder the provider keeps in step at once (the delays and faults of a provider are `scenario.test.ts`'s).
 */
const made: string[] = [];
const open: LocalCore[] = [];
afterEach(() => {
  for (const c of open.splice(0)) c.close();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});
const RIGHTS = { basis: 'own-work' as const, licence: '', unpublished: false, institutionApproved: false };

async function two() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-versions-'));
  made.push(root);
  const shared = path.join(root, 'shared');
  fs.mkdirSync(shared);
  const start = async (who: string) => {
    const kept = new Map<string, string>();
    const core = await LocalCore.open({
      dataDir: path.join(root, `data-${who}`), extractor: new InProcessExtractor(pdfjsPackageDir()),
      network: { fetch: async () => { throw new Error('no network in this test'); } },
      host: {
        secrets: { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, delete: async (k) => { kept.delete(k); } },
        openBrowser: async () => false, chooseFolder: async () => shared,
        folderKeys: Object.assign(memoryKeys(), { available: async () => true, forget: async () => undefined }),
      },
    });
    open.push(core);
    return core;
  };
  const a = await start('a');
  const b = await start('b');
  const ws = (await a.folderGroupCreate('Reading group', 'Ada'))!.workspaceId;
  const asked = (await b.folderGroupJoin(await a.folderGroupInvite(ws, 'member'), 'Grace'))!;
  const request = (await a.folderGroupRequests(ws)).find((r) => r.name === 'Grace')!;
  await a.folderGroupApprove(ws, request.id, asked.checkCode);
  const both = async () => { for (let i = 0; i < 2; i++) { await a.groupExchange(); await b.groupExchange(); } };
  await both();
  const project = await a.folderGroupCreateProject(ws, 'Caching');
  await both();
  return { a, b, ws, project, both };
}

describe('a paper\u2019s several files through a shared folder (M5)', () => {
  it('a preprint and its published version: listed with their labels on the other computer, opened with the bytes shared, withdrawn one by one', async () => {
    const { a, b, ws, project, both } = await two();
    /** A PDF of Ada's own, made for the test, and the version of it in her library. */
    const own = async (text: string) => {
      const bytes = syntheticPdf([[text, 'A synthetic study of caches.']]);
      const { workId } = await a.importPdf(bytes, `${text}.pdf`);
      await a.whenTextReady();
      return { workId, bytes, version: a.getSnapshot().works.find((w) => w.work.id === workId)!.versions[0]!.version.id };
    };
    const preprint = await own('Caches preprint');
    await a.groupAddPapers(ws, [preprint.workId], project, null);
    await both();
    const workId = (await a.groupLibrary(ws)).papers[0]!.id;
    const published = await own('Caches published');
    for (const [v, label] of [[preprint.version, 'Preprint'], [published.version, 'Published version']] as const) {
      expect(await a.groupShareVersion(ws, v, { workId, projectId: project, kind: 'pdf', label, rights: RIGHTS, confirmed: true })).toMatchObject({ shared: true });
    }
    await both();
    const listed = (await b.groupVersions(ws, workId, true)).versions;
    expect(listed.map((v) => [v.kind, v.label]).sort()).toEqual([['pdf', 'Preprint'], ['pdf', 'Published version']]);
    // Each opens on Grace's computer with the bytes Ada shared.
    for (const [label, bytes] of [['Preprint', preprint.bytes], ['Published version', published.bytes]] as const) {
      const v = listed.find((x) => x.label === label)!;
      const opened = await b.groupOpenVersion(ws, workId, v.id);
      expect(Buffer.from(opened.bytes).equals(Buffer.from(bytes))).toBe(true);
    }
    // Ada withdraws the preprint: it is no longer listed or given; the others stay.
    const grant = (await a.groupVersions(ws, workId, true)).versions.find((v) => v.label === 'Preprint')!.grants[0]!;
    expect(grant.canWithdraw).toBe(true);
    await a.groupWithdrawGrant(ws, grant.id);
    await both();
    expect((await b.groupVersions(ws, workId, true)).versions.map((v) => v.label)).toEqual(['Published version']);
    // Grace did not share it, and cannot withdraw it: the window offers her nothing, and the core refuses (R6-4g-07).
    const left = (await b.groupVersions(ws, workId, true)).versions.flatMap((v) => v.grants);
    expect(left).toHaveLength(1);
    expect(left[0]!.canWithdraw).toBe(false);
    await expect(b.groupWithdrawGrant(ws, left[0]!.id)).rejects.toThrow(/Only the person who shared this file/);
    await both();
    expect((await a.groupVersions(ws, workId, true)).versions.map((v) => v.label)).toEqual(['Published version']);
  });
});
