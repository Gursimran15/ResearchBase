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
 * Internal Research Group Reading between two whole cores on one shared folder (D-235, ADR 0063, TC-SHR-09): the owner
 * turns it on; a member's PDF under an institutional licence is shared on both confirmations; the other computer lists
 * it as for internal reading, reads it in ResearchBase and is refused a copy to save (R7-1-04); turned off, it is no
 * longer listed or given on either computer, and back when it is on again.
 */
const made: string[] = [];
const open: LocalCore[] = [];
afterEach(() => {
  for (const c of open.splice(0)) c.close();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

async function two() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-reading-'));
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
  return { a, b, ws, project, both, shared };
}


describe('internal reading between two computers of a folder group', () => {
  it('shares on both confirmations, reads on the other computer, refuses a copy to save, and follows the option', async () => {
    const { a, b, ws, project, both } = await two();
    const bytes = syntheticPdf([['Caches under licence', 'A synthetic study read inside one project.']]);
    const { workId: mine } = await a.importPdf(bytes, 'licensed.pdf');
    await a.whenTextReady();
    const version = a.getSnapshot().works.find((w) => w.work.id === mine)!.versions[0]!.version.id;
    await a.groupAddPapers(ws, [mine], project, null);
    await both();
    const workId = (await a.groupLibrary(ws)).papers[0]!.id;
    const ask = { workId, projectId: project, kind: 'pdf' as const, label: '', rights: { basis: 'institutional-licence' as const, licence: '', unpublished: false, institutionApproved: false }, confirmed: true };
    // Off: a link only, as before D-235.
    expect(await a.groupShareVersion(ws, version, { ...ask, internalReading: true, publicChecked: true })).toMatchObject({ shared: false });
    await a.folderGroupSetInternalReading(ws, project, true);
    await both();
    expect((await b.groupLibrary(ws)).directory!.projects.find((p) => p.id === project)).toMatchObject({ internalReading: true });
    // On: each confirmation is asked for in turn.
    expect(await a.groupShareVersion(ws, version, ask)).toMatchObject({ shared: false, explanation: expect.stringMatching(/authorized user/) });
    expect(await a.groupShareVersion(ws, version, { ...ask, internalReading: true })).toMatchObject({ shared: false, explanation: expect.stringMatching(/published, accepted or a preprint/) });
    expect(await a.groupShareVersion(ws, version, { ...ask, internalReading: true, publicChecked: true })).toMatchObject({ shared: true, reading: 'internal' });
    await both();
    const [listed] = (await b.groupVersions(ws, workId, true)).versions;
    expect(listed!.grants).toEqual([expect.objectContaining({ projectId: project, reading: 'internal' })]);
    // Read in ResearchBase; not handed out to save.
    const opened = await b.groupOpenVersion(ws, workId, listed!.id);
    expect(Buffer.from(opened.bytes).equals(Buffer.from(bytes))).toBe(true);
    // The window is told, so that it does not print it (R7-2-01).
    expect(opened.internalOnly).toBe(true);
    await expect(b.groupSaveVersion(ws, workId, listed!.id)).rejects.toThrow(/internal reading in its project only/);
    await expect(a.groupSaveVersion(ws, workId, listed!.id)).rejects.toThrow(/internal reading in its project only/);
    // Read here, it is not in what an AI application on this computer may read: that serves one's own papers only (R7-2-06).
    const readHere = await b.groupRead(ws, workId, listed!.id);
    expect(b.serveHost().papers()).toEqual([]);
    expect(b.serveHost().resolve(readHere)).toBeNull();
    // Copied to one's library, it is its details only, never the file or its text.
    expect(await b.groupCopyToLibrary(ws, [workId])).toMatchObject({ added: 1 });
    const copy = b.getSnapshot().works.find((w) => !w.group);
    expect(copy?.versions).toEqual([]);
    expect(b.serveHost().papers().map((p) => p.id)).toEqual([copy!.work.id]);
    expect(b.serveHost().text(copy!.work.id)).toBeNull();
    // Off: neither listed nor given on either computer; on again: back.
    await a.folderGroupSetInternalReading(ws, project, false);
    await both();
    for (const x of [a, b]) expect((await x.groupVersions(ws, workId, true)).versions).toEqual([]);
    await expect(b.groupOpenVersion(ws, workId, listed!.id)).rejects.toThrow();
    await a.folderGroupSetInternalReading(ws, project, true);
    await both();
    expect((await b.groupVersions(ws, workId, true)).versions.map((v) => v.id)).toEqual([listed!.id]);
    // A member cannot turn it off or on.
    await expect(b.folderGroupSetInternalReading(ws, project, false)).rejects.toThrow(/owner or administrator/);
  });

  it('a version shared ordinarily in one project and for internal reading in another is an ordinary file: opened to print and saved (R7-2-06)', async () => {
    const { a, b, ws, project, both } = await two();
    const bytes = syntheticPdf([['Caches in two projects', 'A synthetic study shared twice.']]);
    const { workId: mine } = await a.importPdf(bytes, 'twice.pdf');
    await a.whenTextReady();
    const version = a.getSnapshot().works.find((w) => w.work.id === mine)!.versions[0]!.version.id;
    const other = await a.folderGroupCreateProject(ws, 'Open work');
    await both();
    await a.groupAddPapers(ws, [mine], project, null);
    await a.groupAddPapers(ws, [mine], other, null);
    await a.folderGroupSetInternalReading(ws, project, true);
    await both();
    const workId = (await a.groupLibrary(ws)).papers[0]!.id;
    const rights = { basis: 'institutional-licence' as const, licence: '', unpublished: false, institutionApproved: false };
    expect(await a.groupShareVersion(ws, version, { workId, projectId: project, kind: 'pdf', label: '', rights, confirmed: true, internalReading: true, publicChecked: true })).toMatchObject({ shared: true });
    await both();
    let [listed] = (await b.groupVersions(ws, workId, true)).versions;
    expect((await b.groupOpenVersion(ws, workId, listed!.id)).internalOnly).toBe(true);
    // The same version, shared in the other project on the sharer's own rights.
    expect(await a.groupShareVersion(ws, version, { workId, projectId: other, kind: 'pdf', label: '', rights: { ...rights, basis: 'own-work' }, confirmed: true })).toMatchObject({ shared: true, reading: 'ordinary' });
    await both();
    [listed] = (await b.groupVersions(ws, workId, true)).versions;
    expect(listed!.grants.map((g) => [g.projectId, g.reading ?? 'ordinary']).sort()).toEqual([[project, 'internal'], [other, 'ordinary']].sort());
    expect((await b.groupOpenVersion(ws, workId, listed!.id)).internalOnly).toBe(false);
    expect(Buffer.from((await b.groupSaveVersion(ws, workId, listed!.id)).bytes).equals(Buffer.from(bytes))).toBe(true);
  });

  it('a file for internal reading, opened once, is read again with the shared folder out of reach (R7-2-10)', async () => {
    const { a, b, ws, project, both, shared } = await two();
    const bytes = syntheticPdf([['Caches read offline', 'A synthetic study read without the folder.']]);
    const { workId: mine } = await a.importPdf(bytes, 'offline.pdf');
    await a.whenTextReady();
    const version = a.getSnapshot().works.find((w) => w.work.id === mine)!.versions[0]!.version.id;
    await a.groupAddPapers(ws, [mine], project, null);
    await a.folderGroupSetInternalReading(ws, project, true);
    await both();
    const workId = (await a.groupLibrary(ws)).papers[0]!.id;
    const rights = { basis: 'institutional-licence' as const, licence: '', unpublished: false, institutionApproved: false };
    expect(await a.groupShareVersion(ws, version, { workId, projectId: project, kind: 'pdf', label: '', rights, confirmed: true, internalReading: true, publicChecked: true })).toMatchObject({ shared: true });
    await both();
    const [listed] = (await b.groupVersions(ws, workId, true)).versions;
    expect((await b.groupOpenVersion(ws, workId, listed!.id)).internalOnly).toBe(true);
    // The folder goes out of reach (a drive unplugged, a sync client stopped).
    fs.renameSync(shared, `${shared}-away`);
    const again = await b.groupOpenVersion(ws, workId, listed!.id);
    expect(Buffer.from(again.bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(again.internalOnly).toBe(true);
    await expect(b.groupSaveVersion(ws, workId, listed!.id)).rejects.toThrow(/internal reading in its project only/);
    fs.renameSync(`${shared}-away`, shared);
  });
});
