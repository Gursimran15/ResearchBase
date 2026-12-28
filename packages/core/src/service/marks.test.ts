import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { NewMark } from '@researchbase/domain/client';
import type { AiFragment, OwnKind } from '@researchbase/domain/types';
import { pdfjsPackageDir } from '../pdf/extract';
import { InProcessExtractor } from '../pdf/inProcess';
import { syntheticPdf, tempDir } from '../testing';
import { markStamp, patchedMark } from '@researchbase/domain/library/marks';
import { LocalCore, MARK_CHANGED, RefusedError } from './localCore';
import { dispatch } from './rpc';

// Marks in a paper: kinds of one's own, lines, labels, undoing a deletion, and proposals of a model (U-13, U-25, D-110).
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let workId: string;
let versionId: string;
const open = async () => { core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()) }); };
const importOne = async (title: string) => { const r = await core.importPdf(syntheticPdf([[title, 'Some words about sand.']], { title }), `${title}.pdf`, { projectId: null, collectionId: null }); await core.whenTextReady(); return r.workId; };
beforeEach(async () => {
  t = tempDir();
  await open();
  workId = await importOne('Sieves');
  versionId = core.getSnapshot().works.find((w) => w.work.id === workId)!.versions[0]!.version.id;
});
afterEach(() => { core.close(); t.cleanup(); });

const METHOD: OwnKind = { id: 'kind-1', name: 'Method', colour: '#112233', sign: 'M' };
const input = (o: Partial<NewMark> = {}): NewMark => ({ workId, anchor: { versionId, pieceId: 'page-1', quote: 'Some words', prefix: '', suffix: ' about', start: 7, end: 17, page: 1 }, category: 'claim', body: '', audience: { kind: 'private' }, ...o });
const marks = () => core.ownAnnotations([workId]);

it('keeps a kind of one’s own, its colour and a line, over a restart and in the export', async () => {
  await core.updateSettings({ markKinds: [{ ...METHOD, name: ' Method ' }] });
  const id = await core.addAnnotation(input({ own: METHOD, underline: true }));
  core.close();
  await open();
  expect(core.getSnapshot().settings.markKinds).toEqual([METHOD]);
  expect(marks()).toEqual([expect.objectContaining({ id, category: 'note', own: METHOD, underline: true })]);
  await core.updateAnnotation(id, { category: 'evidence', underline: false });
  expect(marks()[0]).not.toHaveProperty('own');
  expect(marks()[0]).not.toHaveProperty('underline');
  expect(marks()[0]).toMatchObject({ category: 'evidence', anchor: input().anchor });
});

it('keeps a mark by area, its lines and its label, as the window sends it, over a restart (ADR 0060 §3)', async () => {
  const anchor = { versionId, pieceId: 'page-1', figureId: 'page-1', page: 1, rect: { x: 0.1, y: 0.1, w: 0.5, h: 0.05 }, area: true, rects: [{ x: 0.1, y: 0.1, w: 0.5, h: 0.02 }, { x: 0.1, y: 0.13, w: 0.2, h: 0.02 }] };
  const r = await dispatch(core, { t: 'call', id: 1, method: 'addAnnotation', args: [{ ...input(), anchor }] });
  expect(r).toMatchObject({ ok: true });
  core.close();
  await open();
  expect(marks()).toEqual([expect.objectContaining({ anchor })]);
  // A version that knows only regions sees its bounding box: what the core keeps of every region holds it.
  expect(marks()[0]!.anchor).toMatchObject({ figureId: 'page-1', rect: anchor.rect });
});

it('refuses a list of kinds that is not in order, and leaves the one there', async () => {
  await core.updateSettings({ markKinds: [METHOD] });
  await expect(core.updateSettings({ markKinds: [METHOD, { ...METHOD, id: 'kind-2' }] })).rejects.toBeInstanceOf(RefusedError);
  await expect(core.addAnnotation(input({ own: { ...METHOD, name: '' } }))).rejects.toBeInstanceOf(RefusedError);
  expect(core.getSnapshot().settings.markKinds).toEqual([METHOD]);
  expect(marks()).toEqual([]);
});

it('brings a deleted mark back as it was, once, and not onto a paper that is gone', async () => {
  const id = await core.addAnnotation(input({ body: 'mine' }));
  const was = marks();
  await core.deleteAnnotation(id);
  expect(marks()).toEqual([]);
  await core.restoreAnnotation(id);
  expect(marks()).toEqual(was);
  await core.restoreAnnotation(id);
  expect(marks()).toEqual(was);
  await expect(core.restoreAnnotation(workId)).rejects.toBeInstanceOf(RefusedError);
  await expect(core.restoreAnnotation('nothing')).rejects.toBeInstanceOf(RefusedError);
});

it('a kept proposal is the reader’s own and says which model it came from; one of another paper is refused', async () => {
  const inner = core as unknown as { change: (f: () => void) => void; put: (type: string, d: object) => void; ownerId: () => string };
  const f = (o: Partial<AiFragment>): AiFragment => ({ id: 'f-1', workId, readerId: inner.ownerId(), kind: 'highlight', pieceIds: ['page-1'], category: 'claim', grounding: 'paper', text: 'Some words', checked: false, createdInMode: 'pass1', model: 'test-model', createdAt: '2026-12-20T10:00:00.000Z', decision: null, ...o });
  const other = await importOne('Other');
  inner.change(() => { inner.put('ai', f({})); inner.put('ai', f({ id: 'f-2', workId: other })); inner.put('ai', f({ id: 'f-3', kind: 'answer' })); });
  await core.addAnnotation(input({ proposal: 'f-1' }));
  expect(marks()).toEqual([expect.objectContaining({ fromAi: { id: 'f-1', model: 'test-model', at: '2026-12-20T10:00:00.000Z' } })]);
  for (const proposal of ['f-2', 'f-3', 'f-none']) await expect(core.addAnnotation(input({ proposal }))).rejects.toThrow();
  expect(marks()).toHaveLength(1);
  // Deciding it and keeping it are one step.
  core.close();
  const db = new DatabaseSync(path.join(t.dir, 'workspaces', (await (async () => { await open(); return core; })()).getSnapshot().workspaces[0]!.id, 'workspace.db'), { readOnly: true });
  expect(JSON.parse((db.prepare("select data from record where id = 'f-1'").get() as { data: string }).data)).toMatchObject({ decision: 'accepted' });
  db.close();
});

it('a mark made before this version opens unchanged', async () => {
  const id = await core.addAnnotation(input({ body: 'old' }));
  expect(Object.keys(marks().find((a) => a.id === id)!).sort()).toEqual(['anchor', 'audience', 'authorId', 'body', 'category', 'createdAt', 'id', 'replies', 'workId']);
});

it('the window can send only what a mark has', async () => {
  const send = (method: string, args: unknown[]) => dispatch(core, { t: 'call', id: 1, method, args });
  expect(await send('addAnnotation', [input({ colour: 'red' })])).toMatchObject({ ok: false });
  expect(await send('addAnnotation', [{ ...input(), fromAi: { id: 'f', model: 'm', at: 'x' } }])).toMatchObject({ ok: false });
  expect(await send('addAnnotation', [input({ part: 'picture' as never })])).toMatchObject({ ok: false });
  const made = await send('addAnnotation', [input({ colour: '#aabbcc' })]) as unknown as { ok: boolean; value: string };
  expect(made).toMatchObject({ ok: true });
  expect(await send('updateAnnotation', [made.value, { colour: null, underline: true }])).toMatchObject({ ok: true });
  expect(marks()[0]).toMatchObject({ underline: true });
  expect(marks()[0]).not.toHaveProperty('colour');
});

describe('undo and redo in the core: own marks only, and a stale step refused inside the change (Run 5 M2, REQ-RDR-13)', () => {
  it('changes, deletes and restores only with the stamp the window saw', async () => {
    const id = await core.addAnnotation(input({ body: 'first' }));
    const a = marks()[0]!;
    const seen = markStamp(a);
    await core.updateAnnotation(id, { body: 'second' }, seen);
    // The window still holds the stamp of before: every call with it is refused, and nothing changes.
    const now = marks();
    await expect(core.updateAnnotation(id, { body: 'third' }, seen)).rejects.toThrow(MARK_CHANGED);
    await expect(core.deleteAnnotation(id, { expect: seen })).rejects.toThrow(MARK_CHANGED);
    expect(marks()).toEqual(now);
    const after = markStamp(patchedMark(a, { body: 'second' }));
    await core.deleteAnnotation(id, { expect: after });
    expect(marks()).toEqual([]);
    await expect(core.restoreAnnotation(id, seen)).rejects.toThrow(MARK_CHANGED);
    expect(marks()).toEqual([]);
    await core.restoreAnnotation(id, after);
    expect(marks()).toEqual(now);
    // Brought back already in another place: a second restore with a stamp is refused, one without is a no-op.
    await expect(core.restoreAnnotation(id, after)).rejects.toThrow(MARK_CHANGED);
    await core.restoreAnnotation(id);
  });

  it('refuses to change or remove a mark of someone else, whatever the window sends', async () => {
    const id = await core.addAnnotation(input({ body: 'theirs' }));
    const inner = core as unknown as { change: (f: () => void) => void; put: (type: string, d: object) => void; getData: (type: string, id: string) => object };
    inner.change(() => inner.put('annotation', { ...inner.getData('annotation', id), authorId: 'someone-else' }));
    await expect(core.updateAnnotation(id, { body: 'mine now' })).rejects.toThrow(/someone else’s/);
    await expect(core.deleteAnnotation(id)).rejects.toThrow(/someone else’s/);
    expect(inner.getData('annotation', id)).toMatchObject({ body: 'theirs', authorId: 'someone-else' });
  });

  it('lists deleted marks to bring back, the latest first, without those whose making was undone; a restore clears that', async () => {
    const kept = await core.addAnnotation(input({ body: 'kept' }));
    const undone = await core.addAnnotation(input({ body: 'made and taken back' }));
    const other = await importOne('Other');
    await core.deleteAnnotation(kept);
    await core.deleteAnnotation(undone, { takenBack: true });
    expect((core.deletedMarks(workId)).map((m) => m.body)).toEqual(['kept']);
    expect(core.deletedMarks(other)).toEqual([]);
    await core.restoreAnnotation(undone);
    expect(marks().find((m) => m.id === undone)).not.toHaveProperty('takenBack');
    await core.deleteAnnotation(undone);
    expect((core.deletedMarks(workId)).map((m) => m.body)).toEqual(['made and taken back', 'kept']);
    // Through the window's door too.
    const send = (method: string, args: unknown[]) => dispatch(core, { t: 'call', id: 1, method, args }) as unknown as Promise<{ ok: boolean; value: { body: string }[] }>;
    expect((await send('deletedMarks', [workId])).value.map((m) => m.body)).toEqual(['made and taken back', 'kept']);
    expect(await send('deleteAnnotation', [kept, { expect: 1 }])).toMatchObject({ ok: false });
    expect(await send('updateAnnotation', [kept, { body: 'x' }, 7])).toMatchObject({ ok: false });
  });
});
