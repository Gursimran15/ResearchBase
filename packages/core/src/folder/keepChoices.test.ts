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
 * What a computer keeps of one project of a folder group, chosen on it (ADR 0024, M5): as for a group on a server, a
 * project excluded here is let go of at once and comes back when kept again.
 */
const made: string[] = [];
const open: LocalCore[] = [];
afterEach(() => {
  for (const c of open.splice(0)) c.close();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

describe('what this computer keeps of one project of a folder group (ADR 0024, M5)', () => {
  it('a project excluded on this computer: its paper is let go of here at once, refused a new paper, and comes back when kept again; the group\u2019s other project is untouched', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-keep-'));
    made.push(root);
    const shared = path.join(root, 'shared');
    fs.mkdirSync(shared);
    const kept = new Map<string, string>();
    const core = await LocalCore.open({
      dataDir: path.join(root, 'data'), extractor: new InProcessExtractor(pdfjsPackageDir()),
      network: { fetch: async () => { throw new Error('no network in this test'); } },
      host: {
        secrets: { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, delete: async (k) => { kept.delete(k); } },
        openBrowser: async () => false, chooseFolder: async () => shared,
        folderKeys: Object.assign(memoryKeys(), { available: async () => true, forget: async () => undefined }),
      },
    });
    open.push(core);
    const ws = (await core.folderGroupCreate('Reading group', 'Ada'))!.workspaceId;
    const caching = await core.folderGroupCreateProject(ws, 'Caching');
    const margins = await core.folderGroupCreateProject(ws, 'Margins');
    await core.groupExchange();
    const add = async (title: string, project: string) => {
      const { workId } = await core.importPdf(syntheticPdf([[title, 'A synthetic study.']]), `${title}.pdf`);
      await core.whenTextReady();
      await core.groupAddPapers(ws, [workId], project, null);
      return workId;
    };
    await add('Caches in the small', caching);
    const later = await add('Margins of error', margins);
    await core.groupExchange();
    const titles = async () => (await core.groupLibrary(ws)).papers.map((p) => p.title).sort();
    expect(await titles()).toEqual(['Caches in the small', 'Margins of error']);

    await core.groupKeep(ws, { kind: 'project', projectId: caching }, 'excluded');
    expect(await titles()).toEqual(['Margins of error']);
    // Nothing is filed where this computer keeps nothing: it would vanish at once.
    await expect(core.groupAddPapers(ws, [later], caching, null)).rejects.toThrow(/keeps nothing of that project/);
    await core.groupKeep(ws, { kind: 'project', projectId: caching }, null);
    await core.groupExchange();
    expect(await titles()).toEqual(['Caches in the small', 'Margins of error']);
  });

  it('one computer excludes a project, the other keeps it, across exchanges (R6-4g-07): what is written there meanwhile reaches the one that keeps it, and the other when it keeps it again', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-keep-'));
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
    await a.folderGroupApprove(ws, (await a.folderGroupRequests(ws)).find((r) => r.name === 'Grace')!.id, asked.checkCode);
    const both = async () => { for (let i = 0; i < 2; i++) { await a.groupExchange(); await b.groupExchange(); } };
    await both();
    const caching = await a.folderGroupCreateProject(ws, 'Caching');
    await both();
    const add = async (title: string) => {
      const { workId } = await a.importPdf(syntheticPdf([[title, 'A synthetic study.']]), `${title}.pdf`);
      await a.whenTextReady();
      await a.groupAddPapers(ws, [workId], caching, null);
    };
    await add('Caches in the small');
    await both();
    const titles = async (x: LocalCore) => (await x.groupLibrary(ws)).papers.map((p) => p.title).sort();
    expect(await titles(b)).toEqual(['Caches in the small']);

    // Grace's computer keeps nothing of the project; Ada's keeps it and goes on writing there.
    await b.groupKeep(ws, { kind: 'project', projectId: caching }, 'excluded');
    expect(await titles(b)).toEqual([]);
    await add('Caches in the large');
    await both();
    expect(await titles(a)).toEqual(['Caches in the large', 'Caches in the small']);
    expect(await titles(b)).toEqual([]);
    // Kept again: what was written meanwhile arrives.
    await b.groupKeep(ws, { kind: 'project', projectId: caching }, null);
    await both();
    expect(await titles(b)).toEqual(['Caches in the large', 'Caches in the small']);
    expect(await titles(a)).toEqual(['Caches in the large', 'Caches in the small']);
  });
});
