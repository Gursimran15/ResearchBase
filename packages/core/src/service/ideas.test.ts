import fs from 'node:fs';
import path from 'node:path';
import { writtenFiles } from '@researchbase/domain/biblio/written';
import type { TableInput } from '@researchbase/domain/client';
import type { Id } from '@researchbase/domain/types';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore, RefusedError } from './localCore';
import { dispatch } from './rpc';

// Ideas and comparison tables in the core (REQ-IDEA-01, 02, 04, 06).
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let [a, b, c]: Id[] = [];
const snap = () => core.getSnapshot();
const idea = (id: Id) => snap().ideas.find((i) => i.id === id)!;
const table = (id: Id) => snap().tables.find((x) => x.id === id)!;
const problem = (id: Id) => snap().problems.find((p) => p.id === id)!;
const again = async () => { core.close(); core = await LocalCore.open({ dataDir: t.dir }); };
const paper = async (title: string): Promise<Id> => {
  const { workId } = await core.importPdf(syntheticPdf([[title, 'Nothing else.']]), `${title}.pdf`, { projectId: null, collectionId: null });
  await core.updateWork(workId, { title });
  return workId;
};
const nugget = (workId: Id, text: string) => core.saveNugget({ workId, kind: 'claim', text, quote: '', pieceId: '', checked: true });
const two: TableInput['columns'] = [{ id: 'column-1', label: 'Mechanism' }, { id: 'column-2', label: 'Results' }];
const make = (workIds: Id[], more: Partial<TableInput> = {}) => core.saveTable({ title: 'Caches', projectId: null, workIds, columns: two, ...more });

beforeEach(async () => {
  t = tempDir();
  core = await LocalCore.open({ dataDir: t.dir });
  [a, b, c] = [await paper('Alpha'), await paper('Beta'), await paper('Gamma')];
});
afterEach(() => { core.close(); t.cleanup(); });

describe('an idea', () => {
  it('keeps the nugget of the problem it came from, and its problem is open again when it is deleted', async () => {
    const n = await nugget(a!, 'It holds for steady load');
    const p = await core.saveProblem({ title: 'What of bursts?', workId: a!, nuggetId: n });
    const first = await core.promoteProblem(p);
    expect(idea(first)).toMatchObject({ nuggetIds: [n], linkedWorkIds: [a], fromProblemId: p, fields: { problem: 'What of bursts?', literature: '', people: '' } });
    const second = await core.saveIdea({ title: 'Another', fromProblemId: p });
    await core.deleteIdea(first);
    expect([idea(first), problem(p).status]).toEqual([undefined, 'promoted']);
    await core.deleteIdea(second);
    expect(problem(p).status).toBe('open');
    await expect(core.deleteIdea(second)).rejects.toBeInstanceOf(RefusedError);
    await again();
    expect([snap().ideas, problem(p).status]).toEqual([[], 'open']);
  });

  it('leaves a problem that was dropped as it is', async () => {
    const p = await core.saveProblem({ title: 'Dropped later' });
    const id = await core.promoteProblem(p);
    await core.saveProblem({ ...problem(p), status: 'dropped' });
    await core.deleteIdea(id);
    expect(problem(p).status).toBe('dropped');
  });

  it('is provisional again after every way of changing what it says (REQ-IDEA-04)', async () => {
    const id = await core.saveIdea({ title: 'Idea' });
    const check = () => core.saveIdea({ id, title: idea(id).title, noveltyVerified: true });
    expect(idea(id).noveltyVerified).toBe(false);
    await check();
    expect(idea(id)).toMatchObject({ noveltyVerified: true, noveltyCheckedAt: expect.stringMatching(/^\d{4}-/) });
    await core.setIdeaField(id, 'venues', 'A workshop');
    await core.setIdeaStatus(id, 'exploring');
    expect(idea(id).noveltyVerified).toBe(true);
    await core.setIdeaField(id, 'hypothesis', 'It learns');
    expect(idea(id).noveltyVerified).toBe(false);
    expect(idea(id)).not.toHaveProperty('noveltyCheckedAt');
    await check();
    // The whole record written back, as a window does, is no new check.
    await core.saveIdea({ ...idea(id), title: 'Another idea' });
    expect(idea(id).noveltyVerified).toBe(false);
  });
});

describe('a table of papers (REQ-IDEA-06)', () => {
  it('is kept with its cells, and over a restart', async () => {
    const n = await nugget(a!, 'A claim');
    const id = await make([a!, b!]);
    await core.saveTableCell(id, a!, 'column-1', { text: 'A second store' });
    await core.saveTableCell(id, a!, 'column-1', { add: n });
    await core.saveTableCell(id, b!, 'column-2', { text: 'Faster' });
    await again();
    expect(table(id)).toMatchObject({ title: 'Caches', workIds: [a, b], cells: { [a!]: { 'column-1': { text: 'A second store', nuggetIds: [n] } }, [b!]: { 'column-2': { text: 'Faster', nuggetIds: [] } } } });
    await core.saveTableCell(id, b!, 'column-2', { text: ' ' });
    expect(Object.keys(table(id).cells)).toEqual([a]);
    // Columns move and are renamed with what stands in them; one that is removed takes it along, and so does a paper.
    await core.changeTable(id, { do: 'move-column', columnId: 'column-1', by: 1 });
    await core.changeTable(id, { do: 'label', columnId: 'column-1', label: ' How ' });
    expect(table(id)).toMatchObject({ columns: [{ label: 'Results' }, { id: 'column-1', label: 'How' }], cells: { [a!]: { 'column-1': { text: 'A second store' } } } });
    await core.changeTable(id, { do: 'papers', add: [], remove: [a!] });
    await core.changeTable(id, { do: 'papers', add: [a!], remove: [] });
    expect(table(id)).toMatchObject({ workIds: [b, a], cells: {} });
    await core.deleteTable(id);
    expect(snap().tables).toEqual([]);
  });

  it('refuses what cannot be kept, and changes nothing', async () => {
    const id = await make([a!]);
    const n = await nugget(b!, 'Of another paper');
    const before = JSON.stringify(table(id));
    const refused = [
      () => core.changeTable(id, { do: 'title', title: ' ' }), () => core.changeTable(id, { do: 'papers', add: ['no-such-paper'], remove: [] }), () => core.changeTable('no-such-table', { do: 'title', title: 'T' }),
      () => core.changeTable(id, { do: 'label', columnId: 'column-1', label: 'results' }),
      () => make([a!], { title: ' ' }), () => make([a!, a!]), () => make(['no-such-paper']), () => make([a!], { columns: [] }), () => make([a!], { projectId: 'no-such-project' }),
      () => core.saveTableCell('no-such-table', a!, 'column-1', { text: 'x' }), () => core.saveTableCell(id, a!, 'column-1', { text: 'x'.repeat(5_001) }), () => core.saveTableCell(id, b!, 'column-1', { text: 'x' }), () => core.saveTableCell(id, a!, 'column-9', { text: 'x' }),
      () => core.saveTableCell(id, a!, 'column-1', { add: n }), () => core.deleteTable('no-such-table'),
    ];
    for (const [i, f] of refused.entries()) expect([i, await f().then(() => 'kept', (e) => e instanceof RefusedError)]).toEqual([i, true]);
    expect([snap().tables.length, JSON.stringify(table(id))]).toEqual([1, before]);
  });

  it('takes only what its commands name', async () => {
    const id = await make([a!]);
    const call = async (method: string, args: unknown[]) => ((await dispatch(core, { t: 'call', id: 1, method, args } as never)) as { error?: { code: string } }).error?.code ?? 'ok';
    expect(await call('saveTableCell', [id, a, 'column-1', { text: 'Fine' }])).toBe('ok');
    for (const cell of [{ text: 'x'.repeat(1_000_001) }, { text: 1 }, { more: 'x' }, { nuggetIds: [] }]) expect(await call('saveTableCell', [id, a, 'column-1', cell])).toBe('invalid');
    for (const bad of [{ cells: {} }, { ownerId: 'someone-else' }, { id }, { columns: Array.from({ length: 21 }, (_, i) => ({ id: `column-${i}`, label: `${i}` })) }]) expect(await call('saveTable', [{ title: 'T', projectId: null, workIds: [], columns: two, ...bad }])).toBe('invalid');
    const column = { columnId: 'column-1' };
    for (const good of [{ do: 'title', title: 'Other' }, { do: 'papers', add: [b], remove: [] }, { do: 'label', ...column, label: 'How' }, { do: 'move-column', ...column, by: 1 }, { do: 'add-column', columnId: 'column-7' }, { do: 'remove-column', columnId: 'column-7' }]) expect([good.do, await call('changeTable', [id, good])]).toEqual([good.do, 'ok']);
    for (const bad of [{}, null, 'title', { do: 'toString' }, { do: 'cells', cells: {} }, { do: 'title' }, { do: 'title', title: 'T', workIds: [] }, { do: 'move-column', ...column, by: 2 }, { do: 'papers', add: [b] }]) expect([bad, await call('changeTable', [id, bad])]).toEqual([bad, 'invalid']);
    expect(await call('remarks', [[a]])).toBe('ok');
    expect(await call('remarks', [Array.from({ length: 201 }, () => a)])).toBe('invalid');
    // A table can hold more than a hundred after a merge was undone (review M39, residue 2).
    expect(await call('remarks', [Array.from({ length: 101 }, () => a)])).toBe('ok');
    expect(await call('deleteTable', [id])).toBe('ok');
    expect(await call('deleteIdea', [id])).not.toBe('ok');
  });

  it('loses the link to a project that is deleted, and stays', async () => {
    const projectId = await core.createProject({ workspaceId: snap().workspaces[0]!.id, name: 'Thesis', description: '', visibility: 'private' });
    const id = await make([a!], { projectId });
    await core.deleteProject(projectId);
    expect(table(id).projectId).toBeNull();
  });
});

describe('a nugget that is deleted (review M38-01)', () => {
  it('leaves the cells and ideas it was in, which can be changed as before, also after a merge and its undo', async () => {
    const [n, m, of] = [await nugget(a!, 'Wrong'), await nugget(a!, 'Right'), await nugget(b!, 'Theirs')];
    const i = await core.saveIdea({ title: 'Idea', nuggetIds: [n, m] });
    const id = await make([a!, b!]);
    for (const add of [n, m]) await core.saveTableCell(id, a!, 'column-1', { add });
    await core.saveTableCell(id, b!, 'column-1', { text: 'Of beta', add: of });
    await core.mergeDuplicates(a!, b!);
    await core.removeNugget(n);
    await core.removeNugget(of);
    expect([table(id).cells[a!]!['column-1']!.nuggetIds, idea(i).nuggetIds]).toEqual([[m], [m]]);
    await core.saveTableCell(id, a!, 'column-1', { text: 'Typed' });
    await core.restoreFromTrash(b!);
    // What the merge remembers names them still; the next change of each cell lets them go.
    for (const w of [a!, b!]) await core.saveTableCell(id, w, 'column-1', { text: 'Once more' });
    expect([a!, b!].map((w) => table(id).cells[w]!['column-1'])).toEqual([{ text: 'Once more', nuggetIds: [m] }, { text: 'Once more', nuggetIds: [] }]);
  });
});

describe('changes that follow each other at once (review M38-03)', () => {
  it('each keep what the other changed', async () => {
    const id = await make([a!]);
    await Promise.all([core.changeTable(id, { do: 'title', title: 'New title' }), core.changeTable(id, { do: 'label', columnId: 'column-1', label: 'How' }), core.changeTable(id, { do: 'papers', add: [b!], remove: [] }), core.changeTable(id, { do: 'add-column', columnId: 'column-3' }), core.saveTableCell(id, a!, 'column-1', { text: 'x' })]);
    expect(table(id)).toMatchObject({ title: 'New title', workIds: [a, b], columns: [{ label: 'How' }, { label: 'Results' }, { label: 'Column 3' }], cells: { [a!]: { 'column-1': { text: 'x' } } } });
    const i = await core.saveIdea({ title: 'Old' });
    await Promise.all([core.saveIdea({ id: i, title: 'New' }), core.setIdeaField(i, 'gap', 'None'), core.setIdeaField(i, 'risks', 'Some'), core.linkIdea(i, { papers: { add: [a!] } }), core.linkIdea(i, { papers: { add: [b!] } }), core.setIdeaStatus(i, 'exploring')]);
    expect(idea(i)).toMatchObject({ title: 'New', status: 'exploring', linkedWorkIds: [a, b], fields: { gap: 'None', risks: 'Some' } });
    await core.linkIdea(i, { papers: { remove: [a!] } });
    expect(idea(i).linkedWorkIds).toEqual([b]);
    for (const f of [() => core.linkIdea('no-such-idea', {}), () => core.linkIdea(i, { papers: { add: Array.from({ length: 100 }, (_, k) => `paper-${k}`) } })]) await expect(f()).rejects.toBeInstanceOf(RefusedError);
  });

  it('of a wiki page too', async () => {
    const page = await core.saveWikiPage({ title: 'Mine', body: 'old', tags: ['one'], parentId: null, audience: { kind: 'private' }, workspaceId: snap().workspaces[0]!.id });
    const now = () => snap().wikiPages.find((p) => p.id === page)!;
    await Promise.all([core.renameWikiPage(page, 'Other'), core.changeWikiPage(page, { body: 'new', was: 'old' }), core.changeWikiPage(page, { addTag: 'two' }), core.changeWikiPage(page, { removeTag: 'one' })]);
    expect(now()).toMatchObject({ title: 'Other', body: 'new', tags: ['two'] });
    await expect(core.changeWikiPage(page, { body: 'x', was: 'old' })).rejects.toThrow();
    await expect(core.changeWikiPage('no-such-page', { body: 'x' })).rejects.toBeInstanceOf(RefusedError);
    const call = async (x: unknown) => ((await dispatch(core, { t: 'call', id: 1, method: 'changeWikiPage', args: [page, x] } as never)) as { error?: { code: string } }).error?.code ?? 'ok';
    expect([await call({ addTag: 'three' }), await call({ title: 'By the back door' }), await call({ audience: { kind: 'project' } })]).toEqual(['ok', 'invalid', 'invalid']);
  });
});

it('the remarks of papers that are not open are told when they are asked for (review M38-02)', async () => {
  await core.focusWorks([a!, b!]);
  const { version } = snap().works.find((w) => w.work.id === a)!.versions[0]!;
  const add = (body: string) => core.addAnnotation({ workId: a!, anchor: { versionId: version.id, pieceId: 'p', quote: 'q', prefix: '', suffix: '', start: 0, end: 1, page: 1 }, category: 'evidence', audience: { kind: 'private' }, body });
  await add('Two of three traces');
  await add(' ');
  await core.focusWorks([]);
  expect(snap().annotations).toEqual([]);
  expect((await core.remarks([a!, c!])).map((x) => x.body)).toEqual(['Two of three traces']);
  expect(await core.remarks([b!])).toEqual([]);
});

it('an idea or a table that is deleted is gone from the disk (review M38-07)', async () => {
  const onDisk = (word: string) => fs.readdirSync(t.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('-shm') && fs.readFileSync(path.join(e.parentPath, e.name)).includes(word)).map((e) => e.name);
  const i = await core.saveIdea({ title: 'Zanzibarian idea' });
  const id = await make([a!], { title: 'Zanzibarian table' });
  expect(onDisk('Zanzibarian')).not.toEqual([]);
  await core.deleteIdea(i);
  expect(onDisk('Zanzibarian idea')).toEqual([]);
  await core.deleteTable(id);
  expect(onDisk('Zanzibarian')).toEqual([]);
});

describe('two papers that become one', () => {
  it('stay in ideas and tables as the kept one, and come apart again', async () => {
    const n = await nugget(b!, 'Theirs');
    const only = await core.saveIdea({ title: 'Only', linkedWorkIds: [c!, b!] });
    const both = await core.saveIdea({ title: 'Both', linkedWorkIds: [a!, b!] });
    const id = await make([b!, c!]);
    const full = await make([a!, c!, b!]);
    await core.saveTableCell(id, b!, 'column-1', { text: 'Of beta', add: n });
    await core.saveTableCell(full, a!, 'column-1', { text: 'Of alpha' });
    await core.saveTableCell(full, b!, 'column-1', { text: 'Of beta' });
    const before = [table(id), table(full)].map(({ workIds, cells }) => ({ workIds, cells }));
    await core.mergeDuplicates(a!, b!);
    expect([idea(only).linkedWorkIds, idea(both).linkedWorkIds]).toEqual([[c, a], [a]]);
    expect(table(id)).toMatchObject({ workIds: [a, c], cells: { [a!]: { 'column-1': { text: 'Of beta', nuggetIds: [n] } } } });
    expect(table(full)).toMatchObject({ workIds: [a, c], cells: { [a!]: { 'column-1': { text: 'Of alpha\nOf beta' } } } });
    await again();
    await core.restoreFromTrash(b!);
    expect([idea(only).linkedWorkIds, idea(both).linkedWorkIds]).toEqual([[c, b], [a, b]]);
    expect([table(id), table(full)].map(({ workIds, cells }) => ({ workIds, cells }))).toEqual(before);
  });
});

it('of two merges in a row the first can be undone before the second: ideas and tables stay with the paper in the middle (ADR 0031 item 16)', async () => {
  const i = await core.saveIdea({ title: 'Idea', linkedWorkIds: [a!] });
  const id = await make([a!]);
  await core.saveTableCell(id, a!, 'column-1', { text: 'Of alpha' });
  await core.mergeDuplicates(b!, a!);
  await core.mergeDuplicates(c!, b!);
  expect([idea(i).linkedWorkIds, table(id).workIds]).toEqual([[c], [c]]);
  await core.restoreFromTrash(a!);
  await core.restoreFromTrash(b!);
  expect([idea(i).linkedWorkIds, table(id).workIds, table(id).cells]).toEqual([[b], [b], { [b!]: { 'column-1': { text: 'Of alpha', nuggetIds: [] } } }]);
  expect(snap().works).toHaveLength(3);
});

it('ideas and tables are in the export in words a person can read', async () => {
  const id = await make([a!, b!]);
  await core.saveTableCell(id, a!, 'column-1', { text: 'A | pipe' });
  const i = await core.saveIdea({ title: 'Idea', fields: { novelty: 'Nobody did', literature: 'Alpha did half' } as never });
  const files = () => { const r = core.writtenRecords(null); return new Map(writtenFiles(r, snap().works.map((w) => w.work), new Map(snap().works.map((w) => [w.work.id, w.work.title])), new Date()).map((f) => [f.name, f.text])); };
  expect(files().get('tables/Caches.md')).toContain('| Alpha | A \\| pipe |');
  expect(files().get('ideas/Idea.md')).toMatch(/## Existing literature\n\nAlpha did half[^]*## Novelty\n\nProvisional: not checked against a literature search\.\n\nNobody did/);
  await core.saveIdea({ id: i, title: 'Idea', noveltyVerified: true });
  expect(files().get('ideas/Idea.md')).toMatch(/Checked against a literature search, \d{4}-\d\d-\d\d\./);
  expect(JSON.parse(files().get('researchbase-records.json')!).tables).toHaveLength(1);
  // Of some papers only: no table, as no idea.
  expect(core.writtenRecords([a!]).tables).toEqual([]);
});
