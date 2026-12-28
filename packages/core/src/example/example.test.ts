import { EXAMPLE_NOTE, EXAMPLE_PAPERS } from './papers';
import { examplePdf } from './pdf';
import { InProcessExtractor } from '../pdf/inProcess';
import { pdfjsPackageDir } from '../pdf/extract';
import { tempDir } from '../testing';
import { LocalCore } from '../service/localCore';

let t: ReturnType<typeof tempDir>;
let core: LocalCore;
const open = async () => { core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()) }); };
beforeEach(async () => { t = tempDir(); await open(); });
afterEach(() => { vi.restoreAllMocks(); core.close(); t.cleanup(); });
const now = () => core.getSnapshot();

describe('the example workspace (REQ-REL-03)', () => {
  it('has invented papers only, and every page says so', async () => {
    const extractor = new InProcessExtractor(pdfjsPackageDir());
    for (const p of EXAMPLE_PAPERS) {
      const bytes = examplePdf(p);
      expect(examplePdf(p)).toEqual(bytes);
      // Plain signs only: the standard fonts' encoding is not Unicode.
      // eslint-disable-next-line no-control-regex
      expect(JSON.stringify(p)).toMatch(/^[\x20-\x7e]*$/);
      const { workId } = await core.importPdf(bytes, `${p.key}.pdf`);
      await core.whenTextReady();
      const map = core.readTextMap(now().works.find((w) => w.work.id === workId)!.versions[0]!.version.id)!;
      expect(map.pages.length, p.key).toBeGreaterThan(p.key === 'readers' ? 0 : 1);
      for (const page of map.pages) expect(page.text, p.key).toContain(EXAMPLE_NOTE);
    }
    await extractor.close?.();
  });

  it('shows what the application does: citations, notes, a comparison, knowledge, pages, an idea and a table', async () => {
    await core.addExample();
    await core.whenCitationsFound();
    const s = now();
    expect(s.works).toHaveLength(4);
    const id = (start: string) => s.works.find((w) => w.work.title.startsWith(start))!.work.id;
    const [waiting, groups, paragraphs, readers] = [id('Waiting Pays'), id('When Waiting Hurts'), id('Merging Shared'), id('What People')];
    const { edges } = await core.paperLinks(s.works.map((w) => w.work.id), 'no');
    const cites = edges.filter((e) => e.kind === 'cites').map((e) => [e.from, e.to]);
    expect(cites).toHaveLength(6);
    expect(cites).toEqual(expect.arrayContaining([[paragraphs, waiting], [groups, waiting], [groups, paragraphs], [readers, waiting], [readers, paragraphs], [readers, groups]]));
    expect(s.nuggetLinks.filter((l) => l.nuggetId === null).map((l) => [l.workId, l.target.id, l.relation, !!l.here?.at, !!l.thereAt])).toEqual([[groups, waiting, 'contradicts', true, true]]);
    // Every passage was found in its paper.
    expect(await core.remarks(s.works.map((w) => w.work.id))).toHaveLength(6);
    expect(s.nuggets).toHaveLength(3);
    expect(s.nuggets.every((n) => n.at && n.versionId)).toBe(true);
    // Where it was read last is a page, as the reader keeps it.
    expect(s.works.find((w) => w.work.id === waiting)!.reader!.lastPiece).toBe('page-1');
    expect(s.projects.map((p) => p.name)).toEqual(['Example: shared notebooks']);
    expect([s.ideas.length, s.problems.length, s.tables.length]).toEqual([1, 1, 1]);
    expect(Object.values(s.tables[0]!.cells).flatMap((row) => Object.values(row)).length).toBeGreaterThan(8);
    expect(s.works.map((w) => w.work.metadataReview ?? false)).toEqual([false, false, false, false]);
    expect(s.settings.example).toMatchObject({ projectId: s.projects[0]!.id });
    expect(s.notices.length).toBeLessThanOrEqual(1);
    await expect(core.addExample()).rejects.toThrow('The example is in this library already');
    expect(now().works).toHaveLength(4);
  });

  it('is taken away by one action; papers and pages can be brought back, and it can come again', async () => {
    const own = await core.saveWikiPage({ title: 'Mine', body: '', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: now().workspaces.find((w) => w.kind === 'personal')!.id });
    await core.addExample();
    core.close();
    await open();
    await core.removeExample();
    let s = now();
    expect([s.works, s.projects, s.ideas, s.problems, s.tables].map((l) => l.length)).toEqual([0, 0, 0, 0, 0]);
    expect(s.wikiPages.map((p) => p.id)).toEqual([own]);
    expect(core.trashedWorks()).toHaveLength(4);
    expect(s.settings.example).toBeNull();
    await expect(core.removeExample()).rejects.toThrow('no example');
    await core.addExample();
    s = now();
    expect([s.projects.length, s.works.length]).toEqual([1, 4]);
  });

  it('never writes on a paper or over a page of it that the person kept, and says which is in the way (review M46-B02)', async () => {
    await core.addExample();
    const id = now().works.find((w) => w.work.title.startsWith('Waiting Pays'))!.work.id;
    const page = now().wikiPages.find((p) => p.title === 'Example: waiting')!.id;
    await core.updatePass1(id, { fiveCs: { category: { text: 'My own words', checked: true } } as never });
    await core.removeExample();
    await core.restoreFromTrash(id);
    await core.updateWork(id, { title: 'My title' });
    const all = () => { const s = now(); return JSON.stringify([s.works, s.wikiPages, s.projects, s.nuggets, s.ideas, s.settings.example, core.trashedWorks().length]); };
    let before = all();
    await expect(core.addExample()).rejects.toThrow('“My title” from an earlier example is in your library. Move it to Trash');
    expect(all()).toBe(before);
    expect(now().works[0]!.reader!.pass1.fiveCs.category.text).toBe('My own words');
    // Its settings lost, as when that database was made anew: the same.
    await core.trashWorks([id]);
    await core.restoreWikiPage(page);
    before = all();
    await expect(core.addExample()).rejects.toThrow('The page “Example: waiting” is in your wiki. Delete or rename it');
    expect(all()).toBe(before);
    await core.renameWikiPage(page, 'Mine now');
    await core.addExample();
    expect(now().works).toHaveLength(4);
  });

  it('an idea that the person only marked as checked is theirs too, and a problem they moved to a project of their own (review M46-B09)', async () => {
    await core.addExample();
    const idea = now().ideas[0]!.id;
    const mine = await core.createProject({ workspaceId: now().workspaces.find((w) => w.kind === 'personal')!.id, visibility: 'private', name: 'Mine', description: '' });
    const problem = now().problems[0]!;
    await core.saveProblem({ ...problem, projectId: mine });
    await core.saveIdea({ ...now().ideas[0]!, noveltyVerified: true });
    await core.removeExample();
    expect(now().ideas.map((i) => i.id)).toEqual([idea]);
    expect(now().problems.map((p) => p.id)).toEqual([problem.id]);
  });

  it('what the person changed or added stays', async () => {
    await core.addExample();
    const s = now();
    const p = await core.createProject({ workspaceId: s.workspaces.find((w) => w.kind === 'personal')!.id, visibility: 'private', name: 'Mine', description: '' });
    await core.setIdeaField(s.ideas[0]!.id, 'risks', 'My own risk');
    await core.saveProblem({ id: s.problems[0]!.id, title: 'My own question' });
    await core.changeTable(s.tables[0]!.id, { do: 'title', title: 'My table' } as never);
    const idea = await core.saveIdea({ title: 'My idea', projectId: s.settings.example!.projectId });
    await core.removeExample();
    const after = now();
    expect(after.projects.map((x) => x.id)).toEqual([p]);
    expect(after.ideas.map((i) => i.id).sort()).toEqual([s.ideas[0]!.id, idea].sort());
    expect(after.problems.map((x) => x.title)).toEqual(['My own question']);
    expect(after.tables.map((x) => x.title)).toEqual(['My table']);
  });

  it('what the person took away already is no hindrance', async () => {
    await core.addExample();
    const { example } = now().settings;
    await core.trashWorks([example!.workIds[1]!]);
    await core.deleteWikiPage(example!.pages[0]!);
    await core.deleteProject(example!.projectId!);
    await core.deleteIdea(Object.keys(example!.ideas)[0]!);
    await core.removeExample();
    const s = now();
    expect([s.works, s.projects, s.ideas, s.problems, s.tables, s.wikiPages].map((l) => l.length)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(core.trashedWorks()).toHaveLength(4);
    expect(s.settings.example).toBeNull();
  });

  it('broken off in the middle it is taken away; where the program ended, the next start can do it', async () => {
    vi.spyOn(core, 'saveTable').mockRejectedValueOnce(new Error('no room'));
    await expect(core.addExample()).rejects.toThrow('no room');
    expect([now().works.length, now().projects.length, now().wikiPages.length, now().settings.example]).toEqual([0, 0, 0, null]);
    // As if the power went: nothing after the pages was written, and nothing was cleaned up.
    let go = () => undefined as void;
    const reached = new Promise<void>((ok) => { go = ok; });
    vi.spyOn(core, 'saveProblem').mockImplementationOnce(() => { go(); return new Promise(() => undefined); });
    void core.addExample().catch(() => undefined);
    await reached;
    await expect(core.removeExample()).rejects.toThrow('being added or removed');
    core.close();
    await open();
    expect(now().works).toHaveLength(4);
    await core.removeExample();
    expect([now().works.length, now().projects.length, now().wikiPages.length, now().settings.example]).toEqual([0, 0, 0, null]);
  });

  it('without a readable text it has no notes, and the rest is there', async () => {
    core.close();
    core = await LocalCore.open({ dataDir: t.dir, extractor: { extract: async () => { throw new Error('no text'); }, close: async () => undefined } as never });
    await core.addExample();
    const s = now();
    expect([s.works.length, s.nuggets.length, s.ideas.length, s.tables.length]).toEqual([4, 0, 1, 1]);
  });
});
