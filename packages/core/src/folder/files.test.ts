import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ShareFileInput } from '@researchbase/domain/groupFiles';
import type { Work } from '@researchbase/domain/types';
import { APP_MIGRATIONS, migrate } from '../db/migrations';
import { openDatabase, type Db } from '../db/sqlite';
import { syntheticPdf } from '../testing';
import { FolderGroups, type FolderGroupsHost } from './groups';
import { memoryKeys } from './testing/memoryKeys';
import { tempDirs } from './testing/groupKit';

const t = tempDirs();
const closing: (() => void)[] = [];
afterEach(() => {
  for (const c of closing.splice(0)) c();
  t.cleanup();
});

async function computer(tag: string) {
  const data = t.path(`data-${tag}`);
  const app: Db = openDatabase(path.join(data, 'app.db'));
  await migrate(app, APP_MIGRATIONS);
  const keys: FolderGroupsHost['keys'] = Object.assign(memoryKeys(), { available: async () => true, forget: async (_group: string): Promise<void> => undefined });
  const g = new FolderGroups(app, data, { keys, log: () => undefined, manual: true });
  closing.push(() => { g.close(); app.close(); });
  await g.opened;
  return { g, data };
}
const paper = (id: string, title: string): Work => ({
  id, workspaceId: 'mine', entryType: 'article', title, authors: [{ given: 'Ada', family: 'Example' }], year: 2024, venue: 'Journal of Examples', abstract: 'Synthetic.', citationKey: `key-${id}`,
  keyAliases: [], keySource: 'researchbase', status: 'published', tags: [], addedAt: '2026-01-01T00:00:00Z', addedBy: 'me', importedFrom: 'bibtex', hasBody: false, citationCount: null, topics: [],
});
const rights: ShareFileInput['rights'] = { basis: 'open-licence', licence: 'CC BY 4.0', unpublished: false, institutionApproved: false };
const everyFile = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

/** A, the owner; B, a member; C, a reader; one folder; a project with a paper. */
async function group() {
  const shared = t.path('shared');
  const a = await computer('a');
  const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
  const id = made.workspaceId;
  const join = async (tag: string, name: string, role: 'member' | 'reader') => {
    const c = await computer(tag);
    const code = await a.g.invite(id, role);
    const asked = await c.g.join({ folder: shared, code, name });
    await a.g.exchange();
    const r = (await a.g.requests(id)).find((x) => x.name === name)!;
    await a.g.approve(id, r.id, asked.checkCode);
    await c.g.exchange();
    return c;
  };
  const b = await join('b', 'Grace', 'member');
  const c = await join('c', 'Lin', 'reader');
  const project = await a.g.createProject(id, 'Caching');
  await a.g.exchange();
  a.g.workspace(id)!.library.add([paper('mine-1', 'Caches in the small')], project, null);
  await a.g.exchange();
  for (const x of [b, c]) await x.g.exchange();
  const workId = a.g.workspace(id)!.library.view().papers[0]!.id;
  return { shared, a, b, c, id, project, workId };
}

/** A synthetic PDF of the test, with words that must never be readable in the folder. */
function pdfFile(dir: string, words: string): { path: string; sha256: string; size: number; fileName: string; bytes: Uint8Array } {
  const bytes = syntheticPdf([[words, 'A synthetic test document.']]);
  const file = path.join(dir, 'Caches.pdf');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, bytes);
  return { path: file, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, fileName: 'Caches.pdf', bytes };
}

describe('papers\u2019 files through the group folder (D-183)', () => {
  it('a supplement beside a PDF (M5): shared as such, listed with its kind, label and name on the others\u2019 computers, opened with its bytes, never read as a PDF', async () => {
    const { a, b, c, id, project, workId } = await group();
    const f = pdfFile(t.path('own'), 'Zyxquokka lemma');
    await a.g.workspace(id)!.filed((files) => files.share(f, { workId, projectId: project, kind: 'pdf', label: 'Preprint', rights, confirmed: true }));
    // A table of data, not a PDF.
    const bytes = new TextEncoder().encode('size,misses\n64,12\n128,7\n');
    const file = path.join(t.path('own'), 'misses.csv');
    fs.writeFileSync(file, bytes);
    const data = { path: file, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, fileName: 'misses.csv' };
    expect(await a.g.workspace(id)!.filed((files) => files.share(data, { workId, projectId: project, kind: 'supplement', label: 'Measurements', rights, confirmed: true }))).toMatchObject({ shared: true });
    await a.g.exchange();
    for (const x of [b, c]) {
      await x.g.exchange();
      const listed = (await x.g.workspace(id)!.filed((files) => files.versions(workId))).versions;
      expect(listed.map((v) => [v.kind, v.label, v.fileName]).sort()).toEqual([['pdf', 'Preprint', 'Caches.pdf'], ['supplement', 'Measurements', 'misses.csv']]);
      const supplement = listed.find((v) => v.kind === 'supplement')!;
      const opened = await x.g.workspace(id)!.filed((files) => files.open(workId, supplement.id));
      expect([opened.fileName, Buffer.from(opened.bytes).equals(Buffer.from(bytes))]).toEqual(['misses.csv', true]);
      // Saved as a copy, never opened in the reader as a PDF.
      await expect(x.g.workspace(id)!.filed((files) => files.text(workId, supplement.id, async () => { throw new Error('a supplement is never given to the PDF reader'); }))).rejects.toThrow(/Only a PDF can be read here/);
    }
  });

  it('A shares a PDF with a project; B and the reader C open it; it is sealed in files/, and nothing of it is readable there', async () => {
    const { shared, a, b, c, id, project, workId } = await group();
    const f = pdfFile(t.path('own'), 'Zyxquokka lemma');
    const share = await a.g.workspace(id)!.filed((files) => files.share(f, { workId, projectId: project, kind: 'pdf', label: 'Preprint', rights, confirmed: true }));
    expect(share).toMatchObject({ shared: true });
    const sealed = everyFile(shared).filter((n) => n.endsWith('.rbf'));
    expect(sealed).toHaveLength(1);
    // Sealed, padded to 64 KB, the plain header naming only scope and epoch.
    expect(fs.statSync(sealed[0]!).size % 65_536).toBe(7 + Buffer.from(fs.readFileSync(sealed[0]!)).readUInt16BE(5) + 12 + 16);
    for (const file of everyFile(shared)) {
      const bytes = fs.readFileSync(file);
      expect([file, bytes.includes(Buffer.from('Zyxquokka')) || bytes.includes(Buffer.from(f.sha256))]).toEqual([file, false]);
    }

    for (const x of [b, c]) {
      await x.g.exchange();
      const listed = await x.g.workspace(id)!.filed((files) => files.versions(workId));
      expect(listed.versions.map((v) => [v.fileName, v.size, v.sha256, v.grants.map((g) => g.projectId)])).toEqual([['Caches.pdf', f.size, f.sha256, [project]]]);
      const opened = await x.g.workspace(id)!.filed((files) => files.open(workId, listed.versions[0]!.id));
      expect(Buffer.from(opened.bytes).equals(Buffer.from(f.bytes))).toBe(true);
    }
    // Sharing the same file again adds nothing.
    await a.g.workspace(id)!.filed((files) => files.share(f, { workId, projectId: project, kind: 'pdf', label: 'Preprint', rights, confirmed: true }));
    expect(everyFile(shared).filter((n) => n.endsWith('.rbf'))).toHaveLength(1);
  });

  it('only the sharer or an owner withdraws; a withdrawn file is no longer listed or given; a reader cannot share', async () => {
    const { a, b, c, id, project, workId } = await group();
    const f = pdfFile(t.path('own'), 'Zyxwithdrawn words');
    await a.g.workspace(id)!.filed((files) => files.share(f, { workId, projectId: project, kind: 'pdf', label: '', rights, confirmed: true }));
    await b.g.exchange();
    const seen = await b.g.workspace(id)!.filed((files) => files.versions(workId));
    const grant = seen.versions[0]!.grants[0]!;
    expect(grant.canWithdraw).toBe(false);
    await expect(b.g.workspace(id)!.filed((files) => files.withdraw(grant.id))).rejects.toThrow(/Only the person who shared this file/);

    const fc = pdfFile(t.path('reader'), 'Zyxreader words');
    await expect(c.g.workspace(id)!.filed((files) => files.share(fc, { workId, projectId: project, kind: 'pdf', label: '', rights, confirmed: true }))).rejects.toThrow();

    await a.g.workspace(id)!.filed((files) => files.withdraw(grant.id));
    await b.g.exchange();
    expect((await b.g.workspace(id)!.filed((files) => files.versions(workId))).versions).toEqual([]);
    await expect(b.g.workspace(id)!.filed((files) => files.open(workId, seen.versions[0]!.id))).rejects.toThrow();
  });

  it('in a restricted project (§6.2) a file is sealed under the project\u2019s key: its members open it, others neither see nor open it', async () => {
    const { shared, a, b, c, id, project, workId } = await group();
    const keyOf = async (name: string) => (await a.g.people(id)).find((p) => p.name === name)!.key;
    const quiet = await a.g.restrictProject(id, 'Quiet results');
    await a.g.addProjectMember(id, quiet, await keyOf('Grace'));
    await a.g.exchange();
    const f = pdfFile(t.path('own'), 'Zyxquiet words');
    // Shared first with the open project, then with the restricted one: sealed again under the project's key.
    await a.g.workspace(id)!.filed((files) => files.share(f, { workId, projectId: project, kind: 'pdf', label: '', rights, confirmed: true }));
    await a.g.workspace(id)!.filed((files) => files.share(f, { workId, projectId: quiet, kind: 'pdf', label: '', rights, confirmed: true }));
    expect(everyFile(shared).filter((n) => n.endsWith('.rbf'))).toHaveLength(2);
    for (const file of everyFile(shared)) expect([file, fs.readFileSync(file).includes(Buffer.from('Zyxquiet'))]).toEqual([file, false]);

    await b.g.exchange();
    await c.g.exchange();
    const onB = await b.g.workspace(id)!.filed((files) => files.versions(workId));
    expect(onB.versions.map((v) => v.grants.map((g) => g.projectId).sort())).toEqual([[project, quiet].sort()]);
    // Lin, not in the project, sees the open project's grant alone.
    const onC = await c.g.workspace(id)!.filed((files) => files.versions(workId));
    expect(onC.versions.map((v) => v.grants.map((g) => g.projectId))).toEqual([[project]]);
    for (const x of [b, c]) {
      const listed = await x.g.workspace(id)!.filed((files) => files.versions(workId));
      const opened = await x.g.workspace(id)!.filed((files) => files.open(workId, listed.versions[0]!.id));
      expect(Buffer.from(opened.bytes).equals(Buffer.from(f.bytes))).toBe(true);
    }
    // Withdrawn from the open project, the file is the restricted project's alone: Lin no longer sees or opens it.
    const open = onB.versions[0]!.grants.find((g) => g.projectId === project)!;
    await a.g.workspace(id)!.filed((files) => files.withdraw(open.id));
    await b.g.exchange();
    await c.g.exchange();
    expect((await c.g.workspace(id)!.filed((files) => files.versions(workId))).versions).toEqual([]);
    await expect(c.g.workspace(id)!.filed((files) => files.open(workId, onB.versions[0]!.id))).rejects.toThrow();
    const stillB = await b.g.workspace(id)!.filed((files) => files.open(workId, onB.versions[0]!.id));
    expect(Buffer.from(stillB.bytes).equals(Buffer.from(f.bytes))).toBe(true);
    // Lin cannot share in a project she is not in.
    const fc = pdfFile(t.path('lin'), 'Zyxlin words');
    await expect(c.g.workspace(id)!.filed((files) => files.share(fc, { workId, projectId: quiet, kind: 'pdf', label: '', rights, confirmed: true }))).rejects.toThrow();
  });

  it('a sealed file replaced by other bytes in the folder is never given out', async () => {
    const { shared, a, b, id, project, workId } = await group();
    const f = pdfFile(t.path('own'), 'Zyxtampered words');
    await a.g.workspace(id)!.filed((files) => files.share(f, { workId, projectId: project, kind: 'pdf', label: '', rights, confirmed: true }));
    const sealed = everyFile(shared).find((n) => n.endsWith('.rbf'))!;
    const bytes = fs.readFileSync(sealed);
    bytes.writeUInt8(bytes.readUInt8(bytes.length - 100) ^ 1, bytes.length - 100);
    fs.writeFileSync(sealed, bytes);
    await b.g.exchange();
    const listed = await b.g.workspace(id)!.filed((files) => files.versions(workId));
    await expect(b.g.workspace(id)!.filed((files) => files.open(workId, listed.versions[0]!.id))).rejects.toThrow(/not arrived|not the one/);
  });
});
