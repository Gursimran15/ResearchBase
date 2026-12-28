import { asMarkdown } from '@researchbase/domain/wiki/generated';
import { syntheticPdf, tempDir } from '../testing';
import { InProcessExtractor } from '../pdf/inProcess';
import { pdfjsPackageDir } from '../pdf/extract';
import { LocalCore } from './localCore';

// Run 4 W9: the page of a paper or project on the real core. Synthetic papers.
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
beforeEach(async () => { t = tempDir(); core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()) }); });
afterEach(() => { core.close(); t.cleanup(); });

const paper = async (title: string, refs: string[] = []) => (await core.importPdf(syntheticPdf([[title, 'Some words to mark.'], ...(refs.length ? [['References', ...refs]] : [])], { title }), `${title}.pdf`)).workId;
const mark = (workId: string, body: string, category: 'claim' | 'highlight' = 'claim') => {
  const versionId = core.getSnapshot().works.find((w) => w.work.id === workId)!.versions[0]!.version.id;
  return core.addAnnotation({ workId, anchor: { versionId, pieceId: 'page-1', page: 1, start: 0, end: 4, quote: 'Some', prefix: '', suffix: ' words' }, category, body, audience: { kind: 'private' } });
};
const ws = () => core.getSnapshot().workspaces[0]!.id;

describe('the page of a paper (Run 4 W9)', () => {
  it('is there from the import, shows a new mark at once, and is the same when nothing changed', async () => {
    const id = await paper('Moss on Walls');
    const first = await core.generatedPage({ kind: 'paper', id });
    expect(first).toMatchObject({ title: 'Moss on Walls', own: null, of: { kind: 'paper', id } });
    expect(first!.sections.map((s) => s.id)).toEqual(['details', 'reading', 'marks', 'notes', 'related', 'mentions']);
    expect(asMarkdown(first!)).toContain('No marks yet');
    expect(asMarkdown((await core.generatedPage({ kind: 'paper', id }))!)).toBe(asMarkdown(first!));
    await mark(id, 'It holds.');
    const after = (await core.generatedPage({ kind: 'paper', id }))!;
    expect(after.sections.find((s) => s.id === 'marks')!.markdown).toBe('### Claim (1)\n\n- “Some” [[paper:' + id + '#p1|p. 1]]: It holds.');
  });

  it('one’s own text is a page of its own, asked for twice it is the same page, and it is kept byte for byte when the page is made again', async () => {
    const id = await paper('Moss on Walls');
    const input = { title: 'On: Moss on Walls', body: '', tags: [], parentId: null, audience: { kind: 'private' as const }, workspaceId: ws(), about: { kind: 'paper' as const, id } };
    const own = await core.saveWikiPage(input);
    expect(await core.saveWikiPage({ ...input, title: 'Another title' })).toBe(own);
    const text = 'My *own* view, with [[A page]] and  two spaces.\n\nSecond paragraph.';
    await core.saveWikiPage({ ...input, id: own, body: text });
    await mark(id, 'New mark.');
    const page = (await core.generatedPage({ kind: 'paper', id }))!;
    expect(page.own).toBe(own);
    expect(core.getSnapshot().wikiPages.find((p) => p.id === own)).toMatchObject({ body: text, about: { kind: 'paper', id } });
    // Its own page is not among the pages that mention it.
    await core.saveWikiPage({ ...input, id: own, body: `${text}\n[[paper:${id}]]` });
    expect((await core.generatedPage({ kind: 'paper', id }))!.sections.find((s) => s.id === 'mentions')!.markdown).toBe('No page links to this paper yet.');
  });

  it('names the pages that link to it, the papers it cites and those that cite it; a paper not there has no page', async () => {
    const old = await paper('Caches That Learn Slowly');
    await core.updateWork(old, { doi: '10.1234/old' });
    const citing = await paper('A Faster Cache', ['[1] Ruiz, A. Caches That Learn Slowly. doi:10.1234/old']);
    await core.saveWikiPage({ title: 'Caches', body: `See [[paper:${old}]].`, tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws() });
    await core.whenTextReady();
    await core.whenCitationsFound();
    expect((await core.generatedPage({ kind: 'paper', id: old }))!.sections.find((s) => s.id === 'related')!.markdown).toBe(`### Cited by\n\n- [[paper:${citing}|A Faster Cache]]`);
    expect((await core.generatedPage({ kind: 'paper', id: citing }))!.sections.find((s) => s.id === 'related')!.markdown).toBe(`### It cites\n\n- [[paper:${old}|Caches That Learn Slowly]]`);
    expect((await core.generatedPage({ kind: 'paper', id: old }))!.sections.find((s) => s.id === 'mentions')!.markdown).toBe('- [[Caches]]');
    expect(await core.generatedPage({ kind: 'paper', id: 'nothing-here' })).toBeNull();
    await expect(core.saveWikiPage({ title: 'On: nothing', body: '', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws(), about: { kind: 'paper', id: 'nothing-here' } })).rejects.toThrow(/not there any more/);
  });

  it('the page of a project lists its papers with their marks', async () => {
    const id = await paper('Moss on Walls');
    const project = await core.createProject({ workspaceId: ws(), name: 'Walls', description: 'What grows on walls.', visibility: 'private' });
    await core.addToProject([id], project, null);
    await mark(id, 'One.');
    const page = (await core.generatedPage({ kind: 'project', id: project }))!;
    expect(page.title).toBe('Walls');
    expect(page.sections.find((s) => s.id === 'papers')!.markdown).toBe(`### Not read yet (1)\n\n- [[paper:${id}|Moss on Walls]], 1 mark`);
    expect(await core.generatedPage({ kind: 'project', id: 'gone' })).toBeNull();
  });
});

describe('one’s own notes and the paper’s notes on its page (review R4-2-03, R4-2-04)', () => {
  const own = (id: string, body: string, title = `On: ${id}`) => core.saveWikiPage({ title, body, tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: ws(), about: { kind: 'paper', id } });
  const note = (workId: string, body: string, origin: object, createdAt: string) => (core as unknown as { put: (t: string, r: object) => void }).put('note', { id: `n-${createdAt}`, workId, body, origin, authorId: 'me', createdAt });

  it('after a merge the kept paper’s page shows the notes written on the other; the other’s page leads to it; undone, each has its own again', async () => {
    const a = await paper('Moss on Walls');
    const b = await paper('Moss on walls (copy)');
    const onB = await own(b, 'Written on the copy.');
    await core.mergeDuplicates(a, b);
    const page = (await core.generatedPage({ kind: 'paper', id: a }))!;
    expect(page.own).toBe(onB);
    expect(page.alsoOwn).toEqual([]);
    // The merged paper's page is the kept one's, so its own page's way back still leads somewhere.
    expect((await core.generatedPage({ kind: 'paper', id: b }))!.of).toEqual({ kind: 'paper', id: a });
    // Writing on the kept paper now opens the notes that are there, and makes no second page.
    expect(await own(a, '')).toBe(onB);
    await core.restoreFromTrash(b);
    expect((await core.generatedPage({ kind: 'paper', id: b }))!.own).toBe(onB);
    // The kept paper has no page of its own again, and writing on it makes a new one (review R4-2b-02).
    expect((await core.generatedPage({ kind: 'paper', id: a }))!.own).toBeFalsy();
    const onA = await own(a, 'Written on the kept one.');
    expect(onA).not.toBe(onB);
    expect((await core.generatedPage({ kind: 'paper', id: a }))!.own).toBe(onA);
    expect((await core.generatedPage({ kind: 'paper', id: b }))!.own).toBe(onB);
  });

  it('both papers with notes: the kept paper’s first, the other’s under it, neither joined into the other', async () => {
    const a = await paper('Moss on Walls');
    const b = await paper('Moss on walls (copy)');
    const onA = await own(a, 'Mine on the first.');
    const onB = await own(b, 'Mine on the copy.');
    await core.mergeDuplicates(a, b);
    const page = (await core.generatedPage({ kind: 'paper', id: a }))!;
    expect([page.own, page.alsoOwn]).toEqual([onA, [onB]]);
    expect(core.getSnapshot().wikiPages.find((p) => p.id === onA)!.body).toBe('Mine on the first.');
    expect(asMarkdown(page)).not.toContain('Mine on the copy.');
    expect(page.sections.find((s) => s.id === 'mentions')!.markdown).toBe('No page links to this paper yet.');
  });

  it('deleted, written anew and restored: both pages are shown, the older first', async () => {
    const a = await paper('Moss on Walls');
    const first = await own(a, 'The first.');
    await core.deleteWikiPage(first);
    const second = await own(a, 'The second.', 'On: Moss, again');
    expect(second).not.toBe(first);
    await core.restoreWikiPage(first);
    const page = (await core.generatedPage({ kind: 'paper', id: a }))!;
    expect([page.own, page.alsoOwn]).toEqual([first, [second]]);
  });

  it('lists the paper’s own notes, from its details, from Zotero and from a merge, escaped, before what was taken from it', async () => {
    const a = await paper('Moss on Walls');
    note(a, 'My note with [1] and *stars*.', { kind: 'user' }, '2026-01-01T00:00:00.000Z');
    note(a, 'A Zotero child note.', { kind: 'zotero', library: 'users/0', itemKey: 'NOTEAAAA' }, '2026-01-02T00:00:00.000Z');
    note(a, '', { kind: 'user' }, '2026-01-03T00:00:00.000Z');
    const notes = (await core.generatedPage({ kind: 'paper', id: a }))!.sections.find((s) => s.id === 'notes')!.markdown;
    expect(notes).toBe('### Notes on the paper\n\n- My note with \\[1\\] and \\*stars\\*.\n- A Zotero child note. (from Zotero)');
    const b = await paper('Moss on walls (copy)');
    expect((await core.generatedPage({ kind: 'paper', id: b }))!.sections.find((s) => s.id === 'notes')!.markdown).toMatch(/^No notes yet\. Notes written in the paper’s details or brought from Zotero/);
  });
});

