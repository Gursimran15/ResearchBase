import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KEEP_DEFAULTS } from '@researchbase/domain/groupKeeping';
import { InProcessExtractor } from '../pdf/inProcess';
import { pdfjsPackageDir } from '../pdf/extract';
import { LocalCore } from '../service/localCore';
import { syntheticPdf } from '../testing';
import { memoryKeys } from './testing/memoryKeys';

/**
 * What a computer keeps of its groups by default, as its Settings say (ADR 0024), holds for a group in a shared folder
 * as for one on a server (M5): when the group is opened, and when the defaults change while it is open.
 */
const made: string[] = [];
const open: LocalCore[] = [];
afterEach(() => {
  for (const c of open.splice(0)) c.close();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

describe('the computer\u2019s keeping defaults in a folder group (ADR 0024, M5)', () => {
  it('a change of the defaults applies to an open folder group at once, and again when the group is opened after a restart', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-keep-'));
    made.push(root);
    const shared = path.join(root, 'shared');
    fs.mkdirSync(shared);
    const home = path.join(root, 'data');
    const keys = Object.assign(memoryKeys(), { available: async () => true, forget: async () => undefined });
    const kept = new Map<string, string>();
    const start = async () => {
      const core = await LocalCore.open({
        dataDir: home, extractor: new InProcessExtractor(pdfjsPackageDir()),
        network: { fetch: async () => { throw new Error('no network in this test'); } },
        host: {
          secrets: { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, delete: async (k) => { kept.delete(k); } },
          openBrowser: async () => false, chooseFolder: async () => shared, folderKeys: keys,
        },
      });
      open.push(core);
      return core;
    };
    let core = await start();
    const ws = (await core.folderGroupCreate('Reading group', 'Ada'))!.workspaceId;
    const project = await core.folderGroupCreateProject(ws, 'Caching');
    const { workId } = await core.importPdf(syntheticPdf([['Caches in the small', 'A synthetic study.']]), 'caches.pdf');
    await core.whenTextReady();
    // The project reaches the workspace with the look after it was made.
    await core.groupExchange();
    await core.groupAddPapers(ws, [workId], project, null);
    await core.groupExchange();
    const residency = async () => (await core.groupLibrary(ws)).papers.map((p) => p.keep?.residency);
    expect(await residency()).toEqual([KEEP_DEFAULTS.all]);
    expect(KEEP_DEFAULTS.all).not.toBe('offline');

    // Without the group's words by default: a page is let go of on this computer at once, as in a group on a server;
    // wanted again, it comes back from the folder at the next look.
    await core.groupSharedChange(ws, { do: 'write-page', projectId: project, workId: null, title: 'Reading plan', text: 'Caches first.', handout: false });
    await core.groupExchange();
    const pages = async () => (await core.groupShared(ws, { projectId: project })).map((s) => ('title' in s ? s.title : s.kind));
    expect(await pages()).toEqual(['Reading plan']);
    await core.groupKeepDefaults({ ...KEEP_DEFAULTS, words: false });
    expect(await pages()).toEqual([]);
    await core.groupKeepDefaults(KEEP_DEFAULTS);
    await core.groupExchange();
    expect(await pages()).toEqual(['Reading plan']);

    await core.groupKeepDefaults({ ...KEEP_DEFAULTS, all: 'offline' });
    expect(await residency()).toEqual(['offline']);
    // After a restart, the group opens with the defaults Settings keep.
    core.close();
    open.splice(open.indexOf(core), 1);
    core = await start();
    await core.groupExchange();
    expect(await residency()).toEqual(['offline']);
  });
});
