import { InProcessExtractor } from '../pdf/inProcess';
import { pdfjsPackageDir } from '../pdf/extract';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore } from './localCore';

// Many papers of the library at a time, without a network (READ-TRI-01, READ-TRI-03, TC-RD-05; READ-TRI-04 on the library's own citations).
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
beforeEach(async () => { t = tempDir(); core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()) }); });
afterEach(() => { core.close(); t.cleanup(); });

const NONE = { projectId: null, collectionId: null };
const snap = () => core.getSnapshot();
/** Papers without files, as a conference programme is imported. */
const entries = async (...all: { title: string; abstract?: string; author?: string; venue?: string }[]) => {
  const bib = all.map((e, i) => `@article{k${snap().works.length + i}, title = {${e.title}}, author = {${e.author ?? `Nobody${snap().works.length + i}, Xaver`}}, year = 2025, abstract = {${e.abstract ?? ''}}, journal = {${e.venue ?? ''}}}`).join('\n');
  await core.applyReferences(core.planReferences('a.bib', new TextEncoder().encode(bib)).planId, [], NONE);
  return all.map((e) => snap().works.find((w) => w.work.title === e.title)!.work.id);
};
const withList = async (title: string, refs: string[]) => {
  const { workId } = await core.importPdf(syntheticPdf([[title, 'Some text.', 'References', ...refs]]), `${title}.pdf`, NONE);
  await core.whenTextReady();
  await core.updateWork(workId, { title });
  return workId;
};

describe('triage of papers in the library', () => {
  it('300 papers: each has a reason, and papers far away and some at random are named (TC-RD-05)', async () => {
    const [read] = await entries({ title: 'Eviction by Frequency', abstract: 'Which objects a cache admits.' });
    await core.setReadingStatus([read!], 'read');
    const programme = await entries(...Array.from({ length: 300 }, (_, i) => (i % 30 === 0 ? { title: `Frequency and Eviction, Part ${i}` } : { title: `Birds of Region ${i}` })));
    const v = await core.triage(programme);
    expect(v.ranked).toHaveLength(300);
    expect(v.ranked.every((r) => r.reasons.length > 0)).toBe(true);
    expect(v.ranked.slice(0, 10).every((r) => r.reasons[0]!.includes('“Eviction by Frequency”, which you read'))).toBe(true);
    expect(v).toMatchObject({ cut: 10, asked: { far: 5, below: 5 }, against: { read: 1, projects: 0, problems: 0 }, far: [] });
    expect(v.below).toHaveLength(5);
    expect(v.ranked.slice(0, 10).map((r) => r.workId).some((id) => v.below.includes(id))).toBe(false);
    // Looked at again, the same papers are drawn.
    expect((await core.triage(programme)).below).toEqual(v.below);
    await core.updateSettings({ pass1Defaults: { topFew: 3, outsideInterests: 0, randomBelowCut: 2 } });
    expect(await core.triage(programme)).toMatchObject({ cut: 3, asked: { far: 0, below: 2 } });
  });

  it('follows what the reader reads, keeps and works on, and citations among the papers', async () => {
    const [a, b, far] = await entries({ title: 'Bursty Loads on Flash' }, { title: 'A Short Note on Sieves' }, { title: 'Birds of the Coast' });
    const order = async () => (await core.triage([a!, b!, far!])).ranked;
    expect((await order()).map((r) => r.score)).toEqual([0, 0, 0]);
    await core.createProject({ workspaceId: snap().workspaces[0]!.id, name: 'Thesis', description: 'Flash under bursty loads', visibility: 'private' });
    expect((await order())[0]).toMatchObject({ workId: a, reasons: [expect.stringContaining('your project “Thesis”')] });
    const [other] = await entries({ title: 'Something Read' });
    await core.saveNugget({ workId: other!, kind: 'claim', text: 'Sieves need a short note', quote: '', pieceId: 'page-1', checked: true });
    expect((await order()).find((r) => r.workId === b)!.reasons).toEqual([expect.stringContaining('with “Something Read”, of which you kept a nugget')]);
    // A paper that was read and cites one is a reason; a paper much cited in the library and about nothing known is far.
    await core.updateSettings({ pass1Defaults: { topFew: 1, outsideInterests: 5, randomBelowCut: 0 } });
    const citing = await withList('Reading List of a Reader', ['[1] Birds of the Coast. 2025.']);
    await core.whenCitationsFound();
    expect((await core.triage([a!, b!, far!])).far).toEqual([far]);
    await core.setReadingStatus([citing], 'read');
    expect((await order()).find((r) => r.workId === far)!.reasons).toEqual(['cited by “Reading List of a Reader”, which you read']);
    expect((await core.triage([a!, b!, far!])).far).toEqual([]);
    // Papers that are gone are left out.
    await core.trashWorks([a!]);
    expect((await core.triage([a!, b!])).ranked.map((r) => r.workId)).toEqual([b]);
  });

  it('says how a paper is known, and when a citation rests on details nobody has confirmed (review M41-02)', async () => {
    const { workId: old } = await core.importPdf(syntheticPdf([['Old Sieves of Sand', 'Ada Ruiz', 'Abstract', 'Some text.']], { title: 'Old Sieves of Sand', author: 'Ada Ruiz' }), 'old.pdf', NONE);
    await core.whenTextReady();
    expect(snap().works.find((w) => w.work.id === old)!.work).toMatchObject({ title: 'Old Sieves of Sand', metadataReview: expect.anything() });
    const citing = await withList('A List of Grain', ['[1] A. Ruiz. Old Sieves of Sand. 2025.']);
    await core.whenCitationsFound();
    const why = async () => (await core.triage([old])).ranked[0]!.reasons;
    for (const [status, said] of [['read', 'which you read'], ['reading', 'which you are reading'], ['skimmed', 'which you skimmed'], ['reference', 'which you saved for reference']] as const) {
      await core.setReadingStatus([citing], status);
      expect(await why()).toEqual([`cited by “A List of Grain”, ${said} (by details nobody has confirmed)`]);
    }
    // Once a person has looked at the details, the doubt is gone.
    await core.updateWork(old, { title: 'Old Sieves of Sand' });
    await core.whenCitationsFound();
    expect(await why()).toEqual(['cited by “A List of Grain”, which you saved for reference']);
  });

  it('an area from the papers of the library alone (READ-TRI-04, TC-GRF-06)', async () => {
    const [one, two] = await entries({ title: 'The First Sieve of Them All', author: 'Ruiz, Ada', venue: 'Symposium on Sieves' }, { title: 'A Second Sieve for Objects', author: 'Ruiz, Ada', venue: 'Symposium on Sieves' });
    const refs = ['[1] A. Ruiz. The First Sieve of Them All. 2025.', '[2] A. Ruiz. A Second Sieve for Objects. 2025.'];
    const [x, y] = [await withList('Later Sieves', refs), await withList('Latest Sieves', refs)];
    await core.whenCitationsFound();
    expect(await core.surveyLibrary([x, y])).toEqual({
      shared: expect.arrayContaining([{ id: one, title: 'The First Sieve of Them All', by: 2 }, { id: two, title: 'A Second Sieve for Objects', by: 2 }]) as unknown, waiting: 0,
      authors: [{ id: 'ruiz|a', name: 'Ada Ruiz', papers: 2 }], venues: [{ id: 'symposium on sieves', name: 'Symposium on Sieves', papers: 2 }],
    });
    expect((await core.surveyLibrary([x])).shared).toEqual([]);
  });
});
