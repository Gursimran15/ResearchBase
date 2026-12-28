import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { pdfjsPackageDir } from '../pdf/extract';
import { InProcessExtractor } from '../pdf/inProcess';
import { buildPdf, textBlock } from '../fixtures/pdf';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore, RefusedError } from './localCore';

const NONE = { projectId: null, collectionId: null };
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
const open = async () => { core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()) }); };
beforeEach(async () => { t = tempDir(); await open(); });
afterEach(() => { core.close(); t.cleanup(); });

const work = (id: string) => core.getSnapshot().works.find((w) => w.work.id === id)!;
const PAGE = ['Sieves of Sand', 'Ada Example and Ben Sample', 'Abstract', 'Some text about sand and sieves.', 'https://doi.org/10.1234/sand.7'];
const add = async (name: string, page: string[] = PAGE) => { const r = await core.importPdf(syntheticPdf([page], { title: page[0]! }), name, NONE); await core.whenTextReady(); return r.workId; };

describe('details read from a PDF (U-02 to U-04, REQ-LIB-05)', () => {
  it('come from the page, marked as unchecked, with the DOI', async () => {
    const id = await add('x.pdf');
    expect(work(id).work).toMatchObject({ title: 'Sieves of Sand', authors: [{ given: 'Ada', family: 'Example' }, { given: 'Ben', family: 'Sample' }], doi: '10.1234/sand.7', metadataReview: 'pdf', citationKey: '' });
  });

  it('are read again for unchecked papers only, and what a checked one lacks is offered', async () => {
    const printed = async (title: string, by: string, doi: string) => {
      const lines = Array.from({ length: 20 }, () => 'Some text about sieves, long enough to be the body of a page.');
      const { workId } = await core.importPdf(buildPdf([{ content: [textBlock('F2', 20, 72, 720, 24, [title]), textBlock('F1', 12, 72, 690, 14, [by]), textBlock('F1', 10, 72, 640, 12, ['Abstract', ...lines]), textBlock('F1', 8, 72, 40, 10, [`https://doi.org/${doi}`])].join('\n') }]), 'x.pdf', NONE);
      await core.whenTextReady();
      return workId;
    };
    const [a, b] = [await printed('Sieves of Sand', 'Ada Example and Ben Sample', '10.1234/sand.7'), await printed('Sieves of Glass', 'Cleo Example', '10.1234/glass.8')];
    const file = path.join(t.dir, 'workspaces', core.getSnapshot().workspaces[0]!.id, 'workspace.db');
    core.close();
    // As an earlier version left them: the name of a computer's user, and nothing of what the file says of itself.
    const db = new DatabaseSync(file);
    for (const id of [a, b]) {
      const { data } = db.prepare('select data from record where id = ?').get(id) as { data: string };
      db.prepare('update record set data = ? where id = ?').run(JSON.stringify({ ...JSON.parse(data) as object, title: 'scan 0042', authors: [{ given: 'Windows', family: 'User' }], doi: undefined }), id);
    }
    db.exec('update text_map set info = null');
    db.close();
    await open();
    await core.updateWork(b, { title: 'Sieves of Glass, corrected' });
    expect(await core.readDetailsAgain([a, b, a])).toEqual({ changed: [a], same: 0, noText: 0, checked: 1 });
    expect(work(a).work).toMatchObject({ title: 'Sieves of Sand', authors: [{ family: 'Example' }, { family: 'Sample' }], doi: '10.1234/sand.7', metadataReview: 'pdf' });
    expect(work(b).work).toMatchObject({ title: 'Sieves of Glass, corrected', authors: [{ given: 'Windows', family: 'User' }] });
    expect(await core.readDetails(b)).toMatchObject({ doi: '10.1234/glass.8', authors: [{ given: 'Cleo', family: 'Example' }] });
    expect(await core.readDetailsAgain([a])).toMatchObject({ changed: [], same: 1 });
  });

  it('use what the file says of itself also for a text that 1.0.0-rc.1 read, and leave the text alone', async () => {
    const file = syntheticPdf([['Sieves of Sand', 'Abstract', 'Some text.']], { title: 'Sieves of Sand' });
    const { workId } = await core.importPdf(file, 'x.pdf', NONE);
    await core.whenTextReady();
    const db = () => new DatabaseSync(path.join(t.dir, 'workspaces', core.getSnapshot().workspaces[0]!.id, 'workspace.db'));
    const at = db();
    const before = at.prepare('select map, info from text_map').get() as { map: Uint8Array; info: string };
    expect(before.info).toContain('Sieves of Sand');
    at.exec('update text_map set info = null');
    at.close();
    await core.readDetailsAgain([workId]);
    const after = db();
    expect(after.prepare('select map, info from text_map').get()).toEqual(before);
    after.close();
  });

  it('never change a key that is in use', async () => {
    const id = await add('a.pdf');
    await core.persistProposedKeys({ [id]: 'mine2020' });
    await core.readDetailsAgain([id]);
    expect(work(id).work.citationKey).toBe('mine2020');
  });
});

describe('correcting many papers at once', () => {
  it('saves all as checked, or none, and says which one was wrong', async () => {
    const [a, b] = [await add('a.pdf'), await add('b.pdf', ['Sieves of Glass', 'Cleo Example', 'Abstract', 'Other text.'])];
    await expect(core.saveDetails([{ workId: a, patch: { title: 'One', year: 2020 } }, { workId: b, patch: { year: 99999 } }])).rejects.toThrow(/Sieves of Glass.*Nothing was saved/);
    expect(work(a).work).toMatchObject({ title: 'Sieves of Sand', metadataReview: 'pdf' });
    await core.saveDetails([{ workId: a, patch: { title: 'Sieves of Sand', year: 2020 } }, { workId: b, patch: { title: 'Sieves of Glass', entryType: 'incollection', publisher: 'Example Press', editors: [{ given: 'Jan', family: 'Berg' }] } }]);
    expect([work(a).work, work(b).work].map((w) => [w.metadataReview, w.year, w.publisher])).toEqual([[undefined, 2020, undefined], [undefined, null, 'Example Press']]);
    expect(work(a).work.citationKey).toBe('example2020sieves');
  });
});

describe('a PDF on the wrong paper (U-33)', () => {
  it('becomes a paper of its own, in the same places, with what was written on its pages, and is as closed as the other was', async () => {
    const project = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'P', description: '', visibility: 'private' });
    const id = await add('a.pdf');
    await core.addToProject([id], project, null);
    await core.updateWork(id, { title: 'The Record', status: 'unpublished' });
    const v = work(id).versions[0]!.version.id;
    const note = await core.addAnnotation({ workId: id, anchor: { versionId: v, pieceId: 'page-1', quote: 'Sieves', prefix: '', suffix: ' of Sand', start: 0, end: 6, page: 1 }, category: 'claim', body: 'mine', audience: { kind: 'private' } });
    const bytes = fs.readdirSync(t.dir, { recursive: true }).filter((f) => String(f).includes('sha256')).length;
    const other = await core.takeOffPdf(v);
    expect(work(id)).toMatchObject({ work: { title: 'The Record' }, versions: [] });
    expect(work(other)).toMatchObject({ work: { title: 'Sieves of Sand', status: 'unpublished', metadataReview: 'pdf' }, versions: [{ version: { id: v } }], projectIds: [project] });
    core.focusWorks([other]);
    expect(core.getSnapshot().annotations.find((a) => a.id === note)).toMatchObject({ workId: other, body: 'mine' });
    expect(fs.readdirSync(t.dir, { recursive: true }).filter((f) => String(f).includes('sha256')).length).toBe(bytes);
    // The two can be put together again, with nothing lost.
    await core.mergeDuplicates(id, other);
    expect(work(id).versions).toHaveLength(1);
    expect(work(id).work.status).toBe('unpublished');
    await expect(core.takeOffPdf('nothing')).rejects.toBeInstanceOf(RefusedError);
  });
});

describe('tags (U-33)', () => {
  it('are taken off one paper, renamed, joined by name, and deleted everywhere, also in Trash', async () => {
    const [a, b] = [await add('a.pdf'), await add('b.pdf', ['Sieves of Glass', 'Cleo Example', 'Abstract', 'Other text.'])];
    await core.setTags([a, b], ['sand', 'glass']);
    const tag = (name: string) => core.getSnapshot().tags.find((x) => x.name === name)?.id;
    const names = (id: string) => work(id).work.tags.map((x) => core.getSnapshot().tags.find((y) => y.id === x)!.name).sort();
    await core.removeTag([a], tag('sand')!);
    expect([names(a), names(b)]).toEqual([['glass'], ['glass', 'sand']]);
    await core.renameTag(tag('sand')!, 'Quartz');
    expect(names(b)).toEqual(['Quartz', 'glass']);
    await expect(core.renameTag(tag('Quartz')!, '  ')).rejects.toBeInstanceOf(RefusedError);
    // The same name with other capitals is renamed, and the name of another tag joins the two.
    await core.renameTag(tag('Quartz')!, 'quartz');
    await core.renameTag(tag('quartz')!, 'GLASS');
    expect(core.getSnapshot().tags).toHaveLength(1);
    expect([names(a), names(b)]).toEqual([['glass'], ['glass']]);
    await core.trashWorks([b]);
    await core.deleteTag(tag('glass')!);
    await core.restoreFromTrash(b);
    expect([names(a), names(b), core.getSnapshot().tags]).toEqual([[], [], []]);
  });
});
