import fs from 'node:fs';
import path from 'node:path';
import type { ZoteroApplyOptions, ZoteroPlanView } from '@researchbase/domain/biblio/zoteroView';
import type { ZoteroLine } from '@researchbase/domain/biblio/zoteroReport';
import type { Annotation, Id, RegionAnchor, TextAnchor } from '@researchbase/domain/types';
import { buildPdf, textBlock } from '../fixtures/pdf';
import { StandInZotero } from '../fixtures/zotero';
import { pdfjsPackageDir } from '../pdf/extract';
import { InProcessExtractor } from '../pdf/inProcess';
import { tempDir } from '../testing';
import { proposalsFor } from '@researchbase/domain/library/readDetails';
import { LocalCore } from './localCore';

// The import with files, from a stand-in Zotero with a synthetic library on the disk (ADR 0042, REQ-ZOT-09).
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let zotero: StandInZotero;
let base: string;
const open = async (extractor = true) => {
  core = await LocalCore.open({ dataDir: path.join(t.dir, 'data'), network: { fetch: (url, init) => fetch(url, init as RequestInit) }, zoteroBase: base, ...(extractor ? { extractor: new InProcessExtractor(pdfjsPackageDir()) } : {}) });
};
beforeEach(async () => {
  t = tempDir();
  zotero = new StandInZotero(path.join(t.dir, 'zotero'));
  base = await zotero.start();
  await open();
});
afterEach(async () => { core.close(); await zotero.stop(); t.cleanup(); });

/** A page with a title, an author and three lines to mark, at known places. */
const pdf = (title: string, by = 'Ana Ruiz', ...more: string[]) => buildPdf([{ content: [
  textBlock('F2', 20, 72, 720, 24, [title]), textBlock('F1', 12, 72, 690, 14, [by]), textBlock('F1', 10, 72, 640, 14, ['Abstract', 'Caches admit what they expect to serve again.', 'Nothing else is kept, whatever the load may be.', ...more]),
].join('\n') }]);
const LINE: number[] = [72, 624, 140, 636];

const ALL: ZoteroApplyOptions = { tags: true, notes: true, marks: true, supplements: true, files: { stored: true, linked: [] }, destination: { projectId: null, collectionId: null } };
const look = (collectionKeys: string[] | null = null) => core.planZotero({ library: 'users/0', collectionKeys });
const bring = async (o: Partial<ZoteroApplyOptions> = {}, decide: (v: ZoteroPlanView) => Parameters<LocalCore['applyZotero']>[1] = () => []) => {
  const v = await look();
  const r = await core.applyZotero(v.planId, decide(v), { ...ALL, ...o });
  await core.whenTextReady();
  const report = core.zoteroReport(r.reportId!);
  // Whatever happened: one line for every entry of Zotero, and the sums add up to them.
  expect(report.lines).toBe(report.entries);
  expect(Object.values(report.sums).flatMap((x) => Object.values(x)).reduce((a, b) => a + b, 0)).toBe(zotero.entries.length);
  const line = (key: string): ZoteroLine => report.rows.find((x) => x.key === key)!;
  return { r, report, line };
};
const named = (title: string) => core.getSnapshot().works.filter((w) => w.work.title === title);
const marksOf = (id: Id): Annotation[] => core.ownAnnotations([id]);
const files = () => { const dir = path.join(t.dir, 'data', 'workspaces', core.getSnapshot().workspaces[0]!.id, 'files'); return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length : -1; };

describe('a library of Zotero with its files (REQ-ZOT-09, D-107)', () => {
  it('brings the PDF, further files, notes and annotations of a paper, and says what became of every entry', async () => {
    const paper = zotero.item('Sieves of Sand', { tags: [{ tag: 'mine' }, { tag: 'from the web', type: 1 }] });
    const main = zotero.stored('a.pdf', pdf('Sieves of Sand'), paper);
    const extra = zotero.stored('appendix.pdf', pdf('Appendix'), paper);
    const data = zotero.stored('data.csv', Buffer.from('a,b\n1,2\n'), paper, { contentType: 'text/csv' });
    const gone = zotero.stored('gone.pdf', null, paper);
    const web = zotero.link('https://example.org/paper', paper);
    const note = zotero.note('Read again', paper);
    const high = zotero.mark('highlight', main, [LINE], { annotationText: 'Caches admit', annotationComment: 'why?' });
    const area = zotero.mark('image', main, [[100, 300, 200, 400]]);
    const none = zotero.mark('highlight', main, [LINE], {}, 7);
    const lost = zotero.mark('note', gone, [LINE], { annotationComment: 'on a page that is not here' });
    const own = zotero.note('A thought: of [my] own');
    const { r, line, report } = await bring({ ownTags: false });
    expect(r).toMatchObject({ imported: 1, files: 3, notes: 1, pages: 1 });
    const [w] = named('Sieves of Sand');
    expect(w!.versions.map((v) => [v.version.kind, v.version.label, v.version.text?.state])).toEqual([['pdf', 'Original', 'ready'], ['supplement', 'appendix.pdf', 'ready'], ['supplement', 'data.csv', undefined]]);
    expect(Buffer.from((await core.readVersion(w!.versions[2]!.version.id)).bytes).toString()).toBe('a,b\n1,2\n');
    expect(w!.work.tags.map((id) => core.getSnapshot().tags.find((x) => x.id === id)!.name)).toEqual(['mine']);
    const marks = marksOf(w!.work.id);
    expect(marks.map((m) => [(m.anchor as TextAnchor).quote ?? null, m.body, m.colour, m.category]).sort()).toEqual([['Caches admit', 'why?', '#ffd400', 'note'], [null, '', '#ffd400', 'note']].sort());
    expect((marks.find((m) => 'rect' in m.anchor)!.anchor as RegionAnchor).rect.w).toBeCloseTo(100 / 612);
    expect([paper, main, extra, data, note, high, area, own].map((k) => line(k).result)).toEqual(Array(8).fill('new'));
    expect([line(gone), line(web)].map((l) => [l.result, l.file])).toEqual([['failed', 'not-here'], ['left-out', 'link']]);
    expect(line(web).reason).toContain('https://example.org/paper');
    expect([line(none), line(lost)].map((l) => [l.result, l.reason])).toEqual([['failed', 'The PDF here has no such page. Check that it is the same PDF as in Zotero.'], ['left-out', 'Its file is not here.']]);
    expect(line(own).reason).toMatch(/wiki page “A thought: of my own”/);
    expect(report).toMatchObject({ state: 'done', missing: 1 });
    // Only ever asked, never told: Zotero is read.
    expect(zotero.requests.every((q) => q.startsWith('GET '))).toBe(true);
  });

  it('a second import changes nothing, and follows Zotero only where nobody changed it here', async () => {
    const paper = zotero.item('Sieves of Sand');
    const main = zotero.stored('a.pdf', pdf('Sieves of Sand'), paper);
    const [kept, followed, deleted] = ['one', 'two', 'three'].map((x) => zotero.note(x, paper)) as [string, string, string];
    const mark = zotero.mark('highlight', main, [LINE], { annotationText: 'Caches admit', annotationComment: 'old' });
    const own = zotero.note('Own page');
    await bring();
    const before = core.getSnapshot();
    const again = await bring();
    expect(again.r).toMatchObject({ imported: 0, files: 0, notes: 0, marks: 0, pages: 0, updated: 0, skipped: 0 });
    expect(again.report.rows.map((x) => x.result)).toEqual(Array(zotero.entries.length).fill('unchanged'));
    expect(core.getSnapshot().works).toEqual(before.works);
    const id = named('Sieves of Sand')[0]!.work.id;
    const a = marksOf(id)[0]!;
    // Changed here: the page. Deleted here: a mark. Changed in Zotero: everything.
    await core.saveWikiPage({ ...core.getSnapshot().wikiPages[0]!, body: 'Mine now' });
    await core.deleteAnnotation(a.id);
    for (const k of [kept, followed, deleted, own]) Object.assign(zotero.get(k).data, { note: '<p>changed</p>', version: 2 });
    fs.writeFileSync(zotero.get(main).file!, pdf('Sieves of Sand', 'Ana Ruiz', 'A line that was added.'));
    const third = await bring();
    expect([followed, main, mark, own].map((k) => [third.line(k).result, third.line(k).reason])).toEqual([
      ['updated', ''], ['updated', 'The file was changed in Zotero. The earlier one is kept.'], ['left-out', 'You deleted it here.'], ['unchanged', expect.stringMatching(/yours stays/)],
    ]);
    expect(core.paperNotes(id).map((n) => n.body)).toEqual(['changed', 'changed', 'changed']);
    expect(named('Sieves of Sand')[0]!.versions.map((v) => v.version.label)).toEqual(['Original', 'Version 2']);
  });

  it('makes a paper of a PDF without a record, knows it again when it gets one, and reads its details (U-07)', async () => {
    const c = zotero.collection('Reading');
    const lone = zotero.stored('scan_042.pdf', pdf('Sieves of Glass'), undefined, { collections: [c] });
    const { line } = await bring({ destination: { projectId: null, collectionId: null, newProject: 'Zotero' } });
    expect(line(lone)).toMatchObject({ kind: 'paper', result: 'new', file: 'here', folders: ['Reading'] });
    const [w] = named('Sieves of Glass');
    expect(w!.work).toMatchObject({ importedFrom: 'zotero', metadataReview: 'pdf' });
    const snap = core.getSnapshot();
    expect(snap.collections.find((x) => x.name === 'Reading')!.projectId).toBe(snap.projects.find((p) => p.name === 'Zotero')!.id);
    // In Zotero, “Create parent item”.
    const parent = zotero.item('Sieves of Glass: A Study', { collections: [c] });
    zotero.get(lone).data.parentItem = parent;
    const v = await look();
    expect(v.before).toBe(snap.projects.find((p) => p.name === 'Zotero')!.id);
    expect(v.rows).toEqual([expect.objectContaining({ itemKey: parent, kind: 'candidate', suggest: w!.work.id })]);
    await core.applyZotero(v.planId, [{ itemKey: parent, action: 'merge', mergeInto: w!.work.id }], ALL);
    expect(core.getSnapshot().works.map((x) => [x.work.id, x.work.title, x.work.metadataReview, x.versions.length])).toEqual([[w!.work.id, 'Sieves of Glass: A Study', undefined, 1]]);
  });

  it('PDFs first, Zotero afterwards: the same file pairs them, and joining brings the record to the paper (U-06)', async () => {
    const bytes = [pdf('Sieves of Sand'), pdf('Sieves of Glass')] as const;
    for (const [i, b] of bytes.entries()) await core.importPdf(b, `x${i}.pdf`);
    await core.whenTextReady();
    const [a, b] = [zotero.item('Sand, as catalogued', { DOI: '10.1234/sand' }), zotero.item('Glass, as catalogued')];
    const files_ = [zotero.stored('a.pdf', bytes[0], a), zotero.stored('b.pdf', bytes[1], b)];
    const v = await look();
    expect(v.counts).toMatchObject({ new: 2, candidate: 0 });
    // Nothing is read before the folder is allowed.
    expect((await core.compareZotero(v.planId, { stored: false, linked: [] })).counts.candidate).toBe(0);
    const checked = await core.compareZotero(v.planId, { stored: true, linked: [] });
    expect(checked.rows.map((r) => [r.kind, r.matches[0]?.reason, !!r.suggest])).toEqual([['candidate', 'same-file', true], ['candidate', 'same-file', true]]);
    const r = await core.applyZotero(checked.planId, checked.rows.map((x) => ({ itemKey: x.itemKey, action: 'merge' as const, mergeInto: x.suggest! })), ALL);
    expect(r).toMatchObject({ merged: 2, imported: 0, files: 0 });
    expect(core.getSnapshot().works.map((w) => [w.work.title, w.versions.length, w.work.metadataReview]).sort()).toEqual([['Glass, as catalogued', 1, undefined], ['Sand, as catalogued', 1, undefined]]);
    expect(files_.map((k) => core.zoteroReport(r.reportId!).rows.find((x) => x.key === k)!.reason)).toEqual(Array(2).fill('This very file was here already.'));
  });

  it('two records with one title and one file wait for the person; nothing is chosen', async () => {
    const bytes = pdf('Sieves of Sand');
    const { workId } = await core.importPdf(bytes, 'x.pdf');
    await core.whenTextReady();
    for (const k of [zotero.item('Sieves of Sand'), zotero.item('Sieves of Sand')]) zotero.stored('a.pdf', bytes, k);
    const v = await look();
    const c = await core.compareZotero(v.planId, { stored: true, linked: [] });
    expect(c.rows.map((r) => [r.kind, r.suggest])).toEqual([['candidate', undefined], ['candidate', undefined]]);
    const r = await core.applyZotero(c.planId, [], ALL);
    expect(r).toMatchObject({ waiting: 2, imported: 0 });
    expect(core.zoteroReport(r.reportId!).rows.map((x) => [x.kind, x.result, x.workId]).sort()).toEqual([['file', 'waiting', undefined], ['file', 'waiting', undefined], ['paper', 'waiting', workId], ['paper', 'waiting', workId]]);
    // Both as papers of their own: the file is stored once.
    const was = files();
    const v2 = await look();
    await core.applyZotero(v2.planId, v2.rows.map((x) => ({ itemKey: x.itemKey, action: 'import' as const })), ALL);
    expect(core.getSnapshot().works).toHaveLength(3);
    expect(files()).toBe(was);
  });

  it('a paper deleted for good stays away until it is asked for, and its words leave the reports (M51-09)', async () => {
    const paper = zotero.item('A secret title');
    zotero.stored('a.pdf', pdf('A secret title'), paper);
    const note = zotero.note('a secret note', paper);
    const first = await bring();
    const { id } = named('A secret title')[0]!.work;
    await core.trashWorks([id]);
    expect((await bring()).line(paper).reason).toMatch(/in Trash here/);
    await core.eraseWorks([id]);
    const { line } = await bring();
    expect([line(paper).result, line(paper).title, line(note).title]).toEqual(['left-out', '', '']);
    expect(JSON.stringify(core.zoteroReport(first.r.reportId!))).not.toContain('secret');
    const back = await bring({}, (v) => [{ itemKey: v.rows[0]!.itemKey, action: 'import' }]);
    expect(back.line(paper)).toMatchObject({ result: 'new', title: 'A secret title' });
    expect((await look()).rows[0]!.kind).toBe('unchanged');
  });

  it('goes on after a stop and after the program ended, and ends as if nothing had happened', async () => {
    for (let i = 0; i < 60; i++) zotero.stored(`p${i}.pdf`, pdf(`Paper number ${i}`), zotero.item(`Paper number ${i}`));
    const v = await look();
    const running = core.applyZotero(v.planId, [], ALL);
    while (!core.zoteroProgress()?.files) await new Promise((ok) => { setImmediate(ok); });
    await expect(core.applyZotero(v.planId, [], ALL)).rejects.toThrow(/running already/);
    core.stopZotero();
    const r = await running;
    expect(r.stopped).toBe(true);
    const some = core.getSnapshot().works.length;
    expect(some).toBeLessThan(60);
    const report = core.zoteroReport(r.reportId!);
    expect([report.state, report.lines, report.rows.filter((x) => x.kind === 'paper' && x.result === 'new').length]).toEqual(['stopped', 120, some]);
    // The second time the program ends in the middle.
    const w = await look();
    const ended = core.applyZotero(w.planId, [], ALL);
    while ((core.zoteroProgress()?.done ?? 0) < 25) await new Promise((ok) => { setImmediate(ok); });
    core.close();
    await ended.catch(() => undefined);
    await open();
    expect(core.zoteroReports()[0]!.state).toBe('broken');
    const last = await bring();
    expect(core.getSnapshot().works).toHaveLength(60);
    expect(core.getSnapshot().works.every((x) => x.versions.length === 1)).toBe(true);
    expect(last.report.rows.every((x) => x.result === 'new' || x.result === 'unchanged')).toBe(true);
    expect(files()).toBe(60);
  }, 60_000);

  it('places annotations after a later reading, and says so when the text cannot be read', async () => {
    core.close();
    await open(false);
    const key = zotero.stored('a.pdf', pdf('Sieves of Sand'), zotero.item('Sieves of Sand'));
    const mark = zotero.mark('underline', key, [LINE], { annotationText: 'Caches admit' });
    const { r, line } = await bring();
    expect(line(mark).reason).toMatch(/as soon as the text/);
    expect(marksOf(named('Sieves of Sand')[0]!.work.id)).toEqual([]);
    expect((await bring()).report.rows.filter((x) => x.kind === 'mark')).toHaveLength(1);
    expect(r.marks).toBe(1);
  });
});

describe('a Zotero record that says less than its PDF (Run 4 W1.6)', () => {
  it('keeps Zotero’s empty authors, and the PDF’s authors are offered to fill them, not taken over', async () => {
    const paper = zotero.item('Sieves of Sand', { itemType: 'conferencePaper', creators: [], publicationTitle: undefined, proceedingsTitle: 'The 25th ACM Workshop on Synthetic Networks (SynNets ’26)', date: '2026' });
    zotero.stored('a.pdf', pdf('Sieves of Sand', 'Ana Ruiz, Ben Okafor and Chen Li'), paper);
    await bring();
    const [w] = named('Sieves of Sand');
    // Zotero's values stand: no author was invented, the venue is Zotero's.
    expect(w!.work.authors).toEqual([]);
    expect(w!.work.venue).toBe('The 25th ACM Workshop on Synthetic Networks (SynNets ’26)');
    expect(w!.work.fieldSources?.venue).toBe('zotero');
    // What the PDF says is there to be offered, author by author, in order, and it fills an empty field.
    const said = await core.readDetails(w!.work.id);
    expect(said?.authors.map((a) => a.family)).toEqual(['Ruiz', 'Okafor', 'Li']);
    const offered = proposalsFor(w!.work, said!).find((x) => x.field === 'authors');
    expect(offered).toMatchObject({ fills: true });
  });
});

describe('which files are read (ADR 0042)', () => {
  it('linked files only from a folder that was shown and allowed; nothing that lies elsewhere or is not what it says', async () => {
    const mine = path.join(t.dir, 'Papers');
    const other = path.join(t.dir, 'Private');
    for (const d of [mine, other]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(mine, 'good.pdf'), pdf('Good'));
    fs.writeFileSync(path.join(mine, 'fake.pdf'), 'not a PDF at all');
    fs.writeFileSync(path.join(mine, 'empty.pdf'), '');
    fs.writeFileSync(path.join(other, 'secret.pdf'), pdf('Secret'));
    fs.symlinkSync(other, path.join(mine, 'out'), 'junction');
    const paper = zotero.item('Paper');
    const key = (at: string) => zotero.linked(at, paper);
    const [good, fake, empty, out, moved, away] = [key(path.join(mine, 'good.pdf')), key(path.join(mine, 'fake.pdf')), key(path.join(mine, 'empty.pdf')), key(path.join(mine, 'out', 'secret.pdf')), key(path.join(mine, 'moved.pdf')), key('file://server/share/x.pdf')];
    const claimed = zotero.stored('x.pdf', null, paper);
    zotero.get(claimed).file = path.join(other, 'secret.pdf');
    const v = await look();
    const folder = v.folders.linked.find((x) => x.path.endsWith('/Papers'))!;
    await expect(core.applyZotero(v.planId, [], { ...ALL, files: { stored: true, linked: [other.replace(/\\/g, '/')] } })).rejects.toThrow(/not shown/);
    await expect(core.compareZotero(v.planId, { stored: true, linked: ['C:/'] })).rejects.toThrow(/not shown/);
    expect(core.getSnapshot().works).toHaveLength(0);
    const { line } = await bring();
    expect(line(good)).toMatchObject({ result: 'left-out', reason: 'You did not allow ResearchBase to read its folder.' });
    const then = await bring({ files: { stored: true, linked: [folder.path] } });
    expect([good, fake, empty, out, moved, away, claimed].map((k) => [then.line(k).result, then.line(k).file])).toEqual([
      ['new', 'here'], ['failed', 'unreadable'], ['failed', 'refused'], ['failed', 'refused'], ['failed', 'moved'], ['failed', 'refused'], ['failed', 'refused'],
    ]);
    expect(then.line(out).reason).toMatch(/leads out of the folder/);
    expect(named('Paper')[0]!.versions.map((x) => x.version.fileName)).toEqual(['good.pdf']);
  });

  it('a linked file at the top of a drive is not read, and no drive is asked for (M52-03)', async () => {
    const mine = path.join(t.dir, 'Papers');
    fs.mkdirSync(mine);
    fs.writeFileSync(path.join(mine, 'good.pdf'), pdf('Good'));
    const paper = zotero.item('Paper');
    const [good, top] = [zotero.linked(path.join(mine, 'good.pdf'), paper), zotero.linked(path.join(path.parse(t.dir).root, 'researchbase-no-such-file.pdf'), paper)];
    const v = await look();
    expect(v.folders.linked).toEqual([{ path: mine.replace(/\\/g, '/'), files: 1 }]);
    const { line } = await bring({ files: { stored: true, linked: v.folders.linked.map((f) => f.path) } });
    expect(line(good)).toMatchObject({ result: 'new', file: 'here' });
    expect(line(top)).toMatchObject({ result: 'failed', file: 'refused', reason: expect.stringMatching(/top of a drive/) });
  });

  it('files copied before the program ended, whose papers were not written, go at the next start (M52-06)', async () => {
    const files = () => (core['personal'].db.prepare('select hash from file').all() as { hash: string }[]).map((x) => x.hash);
    zotero.stored('a.pdf', pdf('Sieves of Sand'), zotero.item('Sieves of Sand'));
    const v = await look();
    const { personal } = core as unknown as { personal: { db: { prepare(q: string): { get(): unknown } } } };
    let closed = false;
    const copied = () => personal.db.prepare("select value from meta where key = 'copied-files'").get();
    const was = core['change'].bind(core);
    // The first change after a file was copied would write its paper: the program ends right there.
    core['change'] = ((fn: () => unknown) => { if (!closed && copied()) { closed = true; core.close(); throw new Error('ended'); } return was(fn as never); }) as never;
    await core.applyZotero(v.planId, [], ALL).catch(() => undefined);
    expect(closed).toBe(true);
    await open();
    expect([files(), core.getSnapshot().works]).toEqual([[], []]);
    await bring();
    expect(core.getSnapshot().works).toHaveLength(1);
    expect(files()).toHaveLength(1);
    expect(core['personal'].db.prepare("select 1 from meta where key = 'copied-files'").get()).toBeUndefined();
  });

  it('no file at all when the answers do not name Zotero', async () => {
    zotero.named = false;
    zotero.stored('a.pdf', pdf('Sieves of Sand'), zotero.item('Sieves of Sand'));
    const v = await look();
    expect(v.folders).toEqual({ stored: null, linked: [] });
    const { report } = await bring();
    expect(report.rows.map((x) => x.file).filter(Boolean)).toEqual(['not-here']);
    expect(named('Sieves of Sand')[0]!.versions).toHaveLength(0);
  });

  it('1,200 papers in four levels of folders, several folders for some, with every kind of attachment: all accounted for, and the second import changes nothing', async () => {
    core.close();
    await open(false);
    const levels = [zotero.collection('One')];
    for (const name of ['Two', 'Three', 'Four']) levels.push(zotero.collection(name, levels.at(-1)!));
    let want = 0;
    for (let i = 0; i < 1200; i++) {
      const k = zotero.item(`Paper number ${i}`, { collections: i % 7 ? [levels[i % 4]!] : [levels[0]!, levels[3]!] });
      if (i % 3 === 0) { zotero.stored(`p${i}.pdf`, pdf(`Paper number ${i}`), k); want++; }
      if (i % 3 === 1) zotero.stored(`p${i}.pdf`, null, k);
      if (i % 5 === 0) zotero.note(`note ${i}`, k);
      if (i % 11 === 0) zotero.link('https://example.org/x', k);
    }
    const v = await look();
    const { projectId } = { projectId: await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'All', description: '', visibility: 'private' }) };
    const r = await core.applyZotero(v.planId, [], { ...ALL, destination: { projectId, collectionId: null } });
    expect(r).toMatchObject({ imported: 1200, files: want, folders: 4 });
    const report = core.zoteroReport(r.reportId!);
    expect([report.lines, report.missing]).toEqual([zotero.entries.length, 400]);
    const snap = core.getSnapshot();
    expect(snap.collections.find((c) => c.name === 'Four')!.parentId).toBe(snap.collections.find((c) => c.name === 'Three')!.id);
    expect(snap.works.filter((w) => w.collectionIds.length === 2)).toHaveLength(Math.ceil(1200 / 7));
    const again = await core.planZotero({ library: 'users/0', collectionKeys: null });
    expect(await core.applyZotero(again.planId, [], { ...ALL, destination: { projectId, collectionId: null } })).toMatchObject({ imported: 0, files: 0, folders: 0, notes: 0, updated: 0 });
    expect(core.getSnapshot().works).toEqual(snap.works);
  }, 180_000);
});
