import { NO_FILTER } from '@researchbase/domain/library/savedSearch';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore } from './localCore';

let t: ReturnType<typeof tempDir>;
let core: LocalCore;
beforeEach(async () => { t = tempDir(); core = await LocalCore.open({ dataDir: t.dir }); });
afterEach(() => { core.close(); t.cleanup(); });

const paper = async (title: string) => (await core.importPdf(syntheticPdf([[title, 'Some words to mark.']], { title }), `${title}.pdf`)).workId;
const annotate = (workId: string, body: string) => {
  const versionId = core.getSnapshot().works.find((w) => w.work.id === workId)!.versions[0]!.version.id;
  return core.addAnnotation({ workId, anchor: { versionId, pieceId: 'page-1', page: 1, start: 0, end: 4, quote: 'Some', prefix: '', suffix: ' words' }, category: 'claim', body, audience: { kind: 'private' } });
};

describe('what a person wrote, for an export (REQ-GEN-10)', () => {
  it('gives every live record of the library, and of chosen papers only what is about them', async () => {
    const ws = core.getSnapshot().workspaces[0]!.id;
    const [a, b, gone] = [await paper('First'), await paper('Second'), await paper('Third')];
    await annotate(a, 'on the first');
    await annotate(b, 'on the second');
    await annotate(gone, 'on the one in Trash');
    await core.setReadingStatus([a, b, gone], 'read');
    await core.saveNugget({ workId: b, kind: 'claim', text: 'collected', quote: '', pieceId: 'page-1', checked: true });
    const project = await core.createProject({ workspaceId: ws, name: 'Thesis', description: '', visibility: 'private' });
    const folder = await core.createCollection(project, null, 'Reading');
    await core.addToProject([a, b, gone], project, folder);
    await core.saveWikiPage({ title: 'Page', body: 'Text', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws });
    await core.saveIdea({ title: 'Idea' });
    await core.saveProblem({ title: 'Problem' });
    await core.saveSearch({ name: 'Search', filter: { ...NO_FILTER, text: 'x' } });
    await core.setTags([a], ['mine']);
    await core.setTags([b], ['other']);
    await core.trashWorks([gone]);

    const all = core.writtenRecords(null);
    expect(all.annotations.map((x) => x.body).sort()).toEqual(['on the first', 'on the second']);
    expect(new Set(all.readers.map((x) => x.workId))).toEqual(new Set([a, b]));
    expect(all.memberships.map((m) => [m.workId, m.collectionId]).sort()).toEqual([[a, folder], [b, folder]].sort());
    expect(new Set(all.versions.map((v) => v.workId))).toEqual(new Set([a, b]));
    expect(all).toMatchObject({ projects: [{ name: 'Thesis' }], collections: [{ name: 'Papers' }, { name: 'Reading' }], pages: [{ title: 'Page' }], ideas: [{ title: 'Idea' }], problems: [{ title: 'Problem' }], savedSearches: [{ name: 'Search' }], nuggets: [{ text: 'collected' }], groupPapers: [] });

    expect(all.tags.map((x) => x.name).sort()).toEqual(['mine', 'other']);

    const some = core.writtenRecords([a, gone]);
    expect(some.tags.map((x) => x.name)).toEqual(['mine']);
    expect(some.annotations.map((x) => x.body)).toEqual(['on the first']);
    expect(some.readers.map((x) => x.workId)).toEqual([a]);
    expect(some.versions.map((v) => v.workId)).toEqual([a]);
    expect(some).toMatchObject({ projects: [], collections: [], memberships: [], pages: [], ideas: [], problems: [], savedSearches: [], nuggets: [], groupPapers: [] });
  });
});
