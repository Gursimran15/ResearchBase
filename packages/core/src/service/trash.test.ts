import fs from 'node:fs';
import path from 'node:path';
import type { Id } from '@researchbase/domain/types';
import { InProcessExtractor } from '../pdf/inProcess';
import { pdfjsPackageDir } from '../pdf/extract';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore } from './localCore';

// Trash (U-14): many at once, undo, and deleting for good, after which nothing of a paper is left on the disk.
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let tick = 0;
const open = async () => { core = await LocalCore.open({ dataDir: t.dir, now: () => new Date(Date.UTC(2026, 11, 20, 9, 0, tick++)).toISOString(), extractor: new InProcessExtractor(pdfjsPackageDir()) }); };
beforeEach(async () => { t = tempDir('rb-trash-'); tick = 0; await open(); });
afterEach(() => { core.close(); t.cleanup(); });

const view = (id: Id) => core.getSnapshot().works.find((w) => w.work.id === id);
const pdfOf = (title: string, text: string) => syntheticPdf([[title, 'Abstract', text]], { title });
async function paper(title: string, text = 'Synthetic text.'): Promise<Id> {
  const { workId } = await core.importPdf(pdfOf(title, text), `${title}.pdf`);
  await vi.waitFor(() => expect(view(workId)!.versions[0]!.version.text?.state).toBe('ready'));
  return workId;
}
async function references(n: number): Promise<Id[]> {
  const bib = Array.from({ length: n }, (_, i) => `@article{k${i}, title={Synthetic paper number ${i}}, author={Example, Ada}, year=2020, journal={Journal of Examples}}`).join('\n');
  const plan = core.planReferences('a.bib', new TextEncoder().encode(bib));
  await core.applyReferences(plan.planId, plan.items.map((i) => ({ index: i.index, action: 'import' as const })), { projectId: null, collectionId: null });
  return core.getSnapshot().works.map((w) => w.work.id);
}
const project = () => core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'P', description: '', visibility: 'private' });
/** Names of the files of the library in which any of the words stands as it is, backups left out. */
function where(...words: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'backups') walk(p); }
      else { const b = fs.readFileSync(p); if (words.some((w) => b.includes(w) || b.includes(w.toLowerCase()))) out.push(path.relative(t.dir, p)); }
    }
  };
  walk(t.dir);
  return out;
}
const stored = (): string[] => (core['personal'].db.prepare('select hash from file order by hash').all() as { hash: string }[]).map((r) => r.hash);
const onDisk = (hash: string) => fs.existsSync(core['personal'].files.pathOf(hash));

describe('several papers at once', () => {
  it('200 papers come back with their folders, tags and reading state in one step, and the notice of the removal can take it back', async () => {
    const ids = await references(200);
    const p = await project();
    const folder = await core.createCollection(p, null, 'Folder');
    await core.addToProject(ids, p, folder);
    await core.setTags(ids.slice(0, 50), ['kept']);
    await core.setReadingStatus(ids.slice(0, 20), 'reading');
    const before = JSON.stringify(core.getSnapshot().works);
    await core.trashWorks(ids);
    expect(core.getSnapshot().works).toEqual([]);
    const undo = core.getSnapshot().notices.at(-1)!.undo!;
    expect(undo.trashed).toEqual(ids);
    await core.restoreWorks(undo.trashed);
    expect(JSON.stringify(core.getSnapshot().works)).toBe(before);
    expect(core.getSnapshot().notices.at(-1)!.text).toBe('Restored 200 papers from Trash.');
  });

  it('all or none: one that is not in Trash stops the others too', async () => {
    const [a, b] = await references(2);
    await core.trashWorks([a!]);
    await expect(core.restoreWorks([a!, b!])).rejects.toThrow('not in Trash');
    expect(core.trashedWorks().map((w) => w.id)).toEqual([a]);
  });
});

describe('deleting for good', () => {
  it('leaves no title, text, note, search entry or file of the paper, says before what goes, and touches nothing else', async () => {
    const gone = await paper('Xylophonic quasicaches', 'An unheard zirconium result.');
    const stays = await paper('Plain caches', 'Another synthetic text.');
    const version = view(gone)!.versions[0]!.version;
    await core.addAnnotation({ workId: gone, category: 'claim', body: 'My wolframite remark', audience: { kind: 'private' }, anchor: { versionId: version.id, pieceId: 'page-1', quote: 'Xylophonic', prefix: '', suffix: ' quasicaches', start: 0, end: 10, page: 1 } } as never);
    await core.updatePass1(gone, { fiveCs: { category: { text: 'A molybdenum thought', checked: false } } } as never);
    const words = ['Xylophonic', 'zirconium', 'wolframite', 'molybdenum'];
    const p = await project();
    await core.addToProject([gone, stays], p, null);
    const table = await core.saveTable({ title: 'T', projectId: p, workIds: [gone, stays], columns: [{ id: 'c', label: 'C' }] });
    const idea = await core.saveIdea({ title: 'An idea', linkedWorkIds: [gone, stays] });
    await core.trashWorks([gone]);
    // The test sees what it looks for while it is there.
    expect(where(...words).length).toBeGreaterThan(0);
    expect(onDisk(version.fileHash)).toBe(true);

    expect(await core.previewErasure([gone, stays])).toMatchObject({ papers: 1, notes: 1, files: 1, merged: 0, along: 0 });
    await core.eraseWorks([gone]);
    expect(where(...words)).toEqual([]);
    expect(onDisk(version.fileHash)).toBe(false);
    expect(core.trashedWorks()).toEqual([]);
    expect(core.searchIds('zirconium')).toEqual([]);
    const db = core['personal'].db;
    for (const id of [gone, version.id]) {
      for (const q of ["select count(*) n from record where id = ? or json_extract(data, '$.workId') = ?", 'select count(*) n from text_map where version_id = ? or version_id = ?', 'select count(*) n from work_fts_row where work_id = ? or work_id = ?', 'select count(*) n from activity where target_id = ? or target_id = ?']) {
        expect((db.prepare(q).get(id, id) as { n: number }).n, q).toBe(0);
      }
    }
    // The other paper, the table and the idea are whole.
    expect(core.searchIds('synthetic')).toEqual([stays]);
    expect((await core.readVersion(view(stays)!.versions[0]!.version.id)).bytes.length).toBeGreaterThan(500);
    const snap = core.getSnapshot();
    expect(snap.tables.find((x) => x.id === table)!.workIds).toEqual([stays]);
    expect(snap.ideas.find((x) => x.id === idea)!.linkedWorkIds).toEqual([stays]);
    await expect(core.eraseWorks([gone])).rejects.toThrow('not in Trash any more');
    await expect(core.eraseWorks([stays])).rejects.toThrow('not in Trash any more');
    expect(view(stays)).toBeDefined();
  });

  it('keeps a file that another paper uses, and deletes it with the last one', async () => {
    const a = await paper('One file', 'Shared text.');
    await core.trashWorks([a]);
    const b = await paper('One file', 'Shared text.');
    expect(b).not.toBe(a);
    const [hash] = stored();
    expect(await core.previewErasure([a])).toMatchObject({ papers: 1, files: 0 });
    await core.eraseWorks([a]);
    expect(onDisk(hash!)).toBe(true);
    expect((await core.readVersion(view(b)!.versions[0]!.version.id)).bytes.length).toBeGreaterThan(500);
    await core.trashWorks([b]);
    await core.eraseWorks([b]);
    expect([onDisk(hash!), stored()]).toEqual([false, []]);
  });

  it('a merged paper deleted for good leaves the kept one whole; the kept one takes along what was merged into it', async () => {
    const [keep, other] = [await paper('The kept paper'), await paper('The other paper', 'Other words.')];
    await core.mergeDuplicates(keep, other);
    expect(view(keep)!.versions).toHaveLength(2);
    expect(await core.previewErasure([other])).toMatchObject({ papers: 1, files: 0, merged: 1 });
    await core.eraseWorks([other]);
    expect(view(keep)!.versions).toHaveLength(2);
    for (const v of view(keep)!.versions) expect((await core.readVersion(v.version.id)).bytes.length).toBeGreaterThan(500);

    const third = await paper('A third paper', 'Third words.');
    await core.mergeDuplicates(keep, third);
    await core.trashWorks([keep]);
    expect(await core.previewErasure([keep])).toMatchObject({ papers: 2, files: 3, along: 1 });
    await core.eraseWorks([keep]);
    expect([core.trashedWorks(), stored()]).toEqual([[], []]);
  });

  it('is finished at the next start when a file could not be removed', async () => {
    const a = await paper('Held by another program');
    const [hash] = stored();
    await core.trashWorks([a]);
    vi.spyOn(core['personal'].files, 'discard').mockImplementation(() => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
    await core.eraseWorks([a]);
    expect(onDisk(hash!)).toBe(true);
    core.close();
    await open();
    expect([onDisk(hash!), stored()]).toEqual([false, []]);
    await vi.waitFor(() => expect(core['personal'].db.prepare("select 1 from meta where key = 'erase-files'").get()).toBeUndefined());
  });

  it('nothing is deleted by itself, unless the person chose a period: then what is older goes at the next start', async () => {
    const [old, recent] = [await paper('Long in Trash'), await paper('Lately in Trash')];
    const start = tick;
    await core.trashWorks([old]);
    const day = 86_400;
    tick = start + 40 * day;
    core.close(); await open();
    expect(core.trashedWorks().map((w) => w.id)).toEqual([old]);
    await core.trashWorks([recent]);
    await core.updateSettings({ trashDays: 30 });
    expect(core.trashedWorks()).toHaveLength(2);
    core.close(); await open();
    expect(core.trashedWorks().map((w) => w.id)).toEqual([recent]);
    expect(core.getSnapshot().notices.map((n) => n.text).join()).toContain('Deleted 1 paper for good, longer than 30 days in Trash');
    await vi.waitFor(() => expect(stored()).toHaveLength(1));
  });

  it('a backup made before still holds the paper', async () => {
    const a = await paper('In the backup');
    const { dir } = await core.runBackup();
    await core.trashWorks([a]);
    await core.eraseWorks([a]);
    expect(fs.readFileSync(path.join(dir, 'workspace.db')).includes('In the backup')).toBe(true);
    expect(core.getSnapshot().notices.at(-1)!.text).toContain('Backups made before still hold it');
  });
});

describe('merges and Trash (M51-02, M51-06, M51-07)', () => {
  const bib = async (key: string, title: string, year = 2019): Promise<Id> => {
    const before = new Set(core.getSnapshot().works.map((w) => w.work.id));
    const plan = core.planReferences('a.bib', new TextEncoder().encode(`@inproceedings{${key}, title={${title}}, author={Example, Ada}, year=${year}, booktitle={Proceedings of Tests}, pages={1--9}}`));
    await core.applyReferences(plan.planId, plan.items.map((i) => ({ index: i.index, action: 'import' as const })), { projectId: null, collectionId: null });
    return core.getSnapshot().works.find((w) => !before.has(w.work.id))!.work.id;
  };
  const both = (ids: Id[]) => structuredClone(ids.map((id) => ({ work: view(id)!.work, versions: view(id)!.versions })));

  it.each([
    ['together, the merged one named first', (keep: Id, other: Id) => [[other, keep]]], ['together, the kept one named first', (keep: Id, other: Id) => [[keep, other]]],
    ['the merged one alone, then the kept one', (keep: Id, other: Id) => [[other], [keep]]], ['the kept one alone, then the merged one', (keep: Id, other: Id) => [[keep], [other]]],
  ] as const)('restored %s: both papers are as they were before the merge', async (_how, steps) => {
    for (const first of ['pdf', 'bib']) {
      const [a, b] = first === 'pdf' ? [await paper(`Cache ${first}`), await bib(`example2019${first}`, `Cache ${first}`)] : [await bib(`example2019${first}`, `Cache ${first}`), await paper(`Cache ${first}`)];
      for (const [keep, other] of [[a, b], [b, a]] as const) {
        const before = both([keep, other]);
        await core.mergeDuplicates(keep, other, { status: 'other', citationKey: 'other' });
        await core.trashWorks([keep]);
        for (const ids of steps(keep, other)) await core.restoreWorks([...ids]);
        expect(both([keep, other])).toEqual(before);
        expect(core.getSnapshot().sharedKeys).toEqual([]);
      }
    }
  });

  it.each([[[0, 1]], [[1, 0]], [[0], [1]], [[1], [0]]])('of two merges in a row, restored in the order %j %j: every paper is as it was', async (...steps) => {
    const ids = [await paper('First cache'), await bib('b2019', 'Second cache'), await bib('c2019', 'Third cache')] as const;
    const before = both([...ids]);
    await core.mergeDuplicates(ids[1], ids[0]);
    await core.mergeDuplicates(ids[2], ids[1]);
    for (const step of steps) {
      await core.restoreWorks((step as number[]).map((i) => ids[i]!));
      // Its file is with the paper it came with at once, whatever else is still merged.
      if ((step as number[]).includes(0)) expect(both([ids[0]])).toEqual([before[0]]);
    }
    expect(both([...ids])).toEqual(before);
    expect(core.getSnapshot().sharedKeys).toEqual([]);
  });

  it('of two merges in a row with the last kept paper in Trash, a restored paper has its key alone again (M52-06)', async () => {
    const ids = [await bib('a2019', 'First cache'), await bib('b2019', 'Second cache'), await bib('c2019', 'Third cache')] as const;
    await core.mergeDuplicates(ids[1], ids[0]);
    await core.mergeDuplicates(ids[2], ids[1]);
    await core.trashWorks([ids[2]]);
    await core.restoreWorks([ids[0]]);
    expect(core.trashedWorks().map((w) => w.id)).toContain(ids[2]);
    await core.restoreWorks([ids[2]]);
    expect(view(ids[2])!.work.keyAliases).not.toContain('a2019');
    expect([view(ids[0])!.work.citationKey, core.getSnapshot().sharedKeys]).toEqual(['a2019', []]);
  });

  it('a note made from the other paper’s passes goes with the merge, and stays once the person has changed it', async () => {
    for (const changed of [false, true]) {
      const [keep, other] = [await paper(`Kept ${changed}`), await bib(`p${changed}`, `Other ${changed}`)];
      for (const id of [keep, other]) { await core.setMode(id, 'pass1'); await core.updatePass1(id, { fiveCs: { category: { text: `Of ${id}.`, checked: false } } }); }
      await core.mergeDuplicates(keep, other);
      const [note] = core.paperNotes(keep);
      if (changed) core['personal'].records.put('note', { ...core['personal'].records.get<object>(note!.id)!.data, body: 'My own words now.' }, { id: note!.id, ownerId: core.getSnapshot().me.id });
      await core.restoreWorks([other]);
      expect(core.paperNotes(keep).map((n) => n.body)).toEqual(changed ? ['My own words now.'] : []);
    }
  });

  it('nuggets and open problems are named before they go, and an idea that used them stays without them', async () => {
    const [a, b] = [await paper('Goes'), await paper('Stays')];
    const { records } = core['personal'];
    const ownerId = core.getSnapshot().me.id;
    const at = '2026-12-20T09:00:00.000Z';
    records.put('nugget', { id: 'n-a', workId: a }, { id: 'n-a', ownerId });
    records.put('nugget', { id: 'n-b', workId: b }, { id: 'n-b', ownerId });
    records.put('nugget-link', { id: 'l', workId: b, nuggetId: 'n-b', target: { kind: 'work', id: a }, remark: 'Says the opposite.' }, { id: 'l', ownerId });
    records.put('problem', { id: 'p-a', workId: a, projectId: null }, { id: 'p-a', ownerId });
    records.put('idea', { id: 'i', title: 'Mine', status: 'proposed', projectId: null, ownerId, contributors: [], fromProblemId: 'p-a', linkedWorkIds: [b], nuggetIds: ['n-a', 'n-b'], fields: {}, noveltyVerified: false, updatedAt: at }, { id: 'i', ownerId });
    await core.trashWorks([a]);
    expect(await core.previewErasure([a])).toMatchObject({ papers: 1, notes: 1, nuggets: 1, problems: 1 });
    await core.eraseWorks([a]);
    expect(records.get('i')!.data).toMatchObject({ fromProblemId: null, linkedWorkIds: [b], nuggetIds: ['n-b'] });
    for (const id of ['n-a', 'l', 'p-a']) expect(records.get(id, { includeDeleted: true })).toBeNull();
    expect(records.get('n-b')).not.toBeNull();
  });

  it('what a period would delete is said before, and a failure of it never keeps the library from opening (M51-08)', async () => {
    const old = await paper('Long in Trash');
    await core.trashWorks([old]);
    tick += 40 * 86_400;
    expect([await core.previewTrashPeriod(30), await core.previewTrashPeriod(90)]).toEqual([{ papers: 1, merged: 0 }, { papers: 0, merged: 0 }]);
    await core.updateSettings({ trashDays: 30 });
    core.close();
    const broken = vi.spyOn(LocalCore.prototype as unknown as { eraseRecords: () => void }, 'eraseRecords').mockImplementation(() => { throw new Error('a fault'); });
    await open();
    expect(core.trashedWorks()).toHaveLength(1);
    broken.mockRestore();
    core.close(); await open();
    expect(core.trashedWorks()).toEqual([]);
  });

  it('a key of a paper in Trash is taken: the paper can come back', async () => {
    const [a, b] = [await bib('smith2020deep', 'One'), await bib('other2020', 'Two')];
    await core.trashWorks([a]);
    await expect(core.updateWork(b, { citationKey: 'Smith2020Deep' })).rejects.toThrow('already means another paper in Trash: “One”');
  });

  it('an import that brings a key another paper had earlier is a question to the person (M51-05)', async () => {
    const a = await bib('smith2020deep', 'One');
    await core.updateWork(a, { citationKey: 'smith2021deep' });
    const b = await bib('smith2020deep', 'Two');
    expect(core.getSnapshot().sharedKeys).toEqual([{ key: 'smith2020deep', workIds: [a, b], same: true }]);
    await core.settleSharedKey('smith2020deep', a);
    expect(core.getSnapshot().sharedKeys).toEqual([]);
    expect([view(a)!.work.keyAliases, view(b)!.work.citationKey]).toEqual([['smith2020deep'], 'smith2020deepa']);
  });
});
