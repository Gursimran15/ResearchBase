import path from 'node:path';
import type { AiPrivacyMode, Id, PublicationStatus, Work } from '@researchbase/domain/types';
import { isPublic, paperMode } from '@researchbase/domain/ai/privacy';
import type { FetchLike } from '../net/gateway';
import { InProcessExtractor } from '../pdf/inProcess';
import { pdfjsPackageDir } from '../pdf/extract';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore } from './localCore';

// Run 3, step 1: nothing is lost and nothing is opened by a merge, an import or a correction (U-01, U-24, U-31, U-36,
// U-37). Every paper is synthetic. The network is a recording stand-in: what it did not see was not sent.
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let sent: string[];
let kept: Map<string, string>;
let tick = 0;

const SECRET = 'An unheard-of result about synthetic caches.';
const send: FetchLike = async (url, init) => {
  sent.push(`${url}\n${init.body ? new TextDecoder().decode(init.body) : ''}`);
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items: [{ text: 'It says something.', quote: SECRET, basis: 'paper' }] }) }, finish_reason: 'stop' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
};

beforeEach(async () => {
  t = tempDir();
  [sent, kept, tick] = [[], new Map(), 0];
  core = await LocalCore.open({
    dataDir: t.dir, now: () => new Date(Date.UTC(2026, 11, 20, 9, 0, tick++)).toISOString(), extractor: new InProcessExtractor(pdfjsPackageDir()), network: { fetch: send },
    host: { openBrowser: async () => false, secrets: { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, delete: async (k) => { kept.delete(k); } } },
  });
});
afterEach(() => { core.close(); t.cleanup(); });

const view = (id: Id) => core.getSnapshot().works.find((w) => w.work.id === id)!;
const work = (id: Id): Work => view(id).work;

async function paperFromPdf(title = 'A Synthetic Cache'): Promise<Id> {
  const { workId } = await core.importPdf(syntheticPdf([[title, 'Abstract', SECRET]], { title }), `${title}.pdf`);
  await vi.waitFor(() => expect(view(workId).versions[0]!.version.text?.state).toBe('ready'));
  return workId;
}
async function paperFromBib(over = ''): Promise<Id> {
  const before = new Set(core.getSnapshot().works.map((w) => w.work.id));
  const plan = core.planReferences('a.bib', new TextEncoder().encode(`@inproceedings{example2019cache, title = {A Synthetic Cache}, author = {Example, Ada and Sample, Bo}, year = 2019, booktitle = {Proceedings of Tests}, pages = {1--9}${over}}`));
  await core.applyReferences(plan.planId, plan.items.map((i) => ({ index: i.index, action: 'import' as const })), { projectId: null, collectionId: null });
  return core.getSnapshot().works.find((w) => !before.has(w.work.id))!.work.id;
}
/** Asks a cloud model about a paper as a reader would, and confirms whatever is asked. */
async function askCloud(workId: Id, mode: AiPrivacyMode): Promise<boolean> {
  await core.setAiProvider({ kind: 'cloud', endpoint: 'https://models.example/v1', model: 'test-model', room: 8_000 });
  await core.updateSettings({ aiEnabled: true });
  await core.updateSettings({ aiMode: mode });
  const version = view(workId).versions[0]!.version.id;
  const p = core.prepareAi(workId, version, { kind: 'ask', pieceIds: [], question: 'What is new?' });
  return p.ok ? (await core.sendAi(p.id, true)).ok : false;
}

describe('a merge keeps the good details (U-01)', () => {
  it.each(['pdf', 'bib'] as const)('a BibTeX record and its PDF, keeping the %s: year, venue, type, pages, key and file stay, and undoing gives both back exactly', async (which) => {
    const [pdf, bib] = [await paperFromPdf(), await paperFromBib()];
    const before = new Map([pdf, bib].map((id) => [id, structuredClone(view(id))]));
    const [keep, other] = which === 'pdf' ? [pdf, bib] : [bib, pdf];
    await core.mergeDuplicates(keep, other);
    expect(work(keep)).toMatchObject({ year: 2019, venue: 'Proceedings of Tests', entryType: 'inproceedings', pages: '1–9', citationKey: 'example2019cache', authors: [{ family: 'Example' }, { family: 'Sample' }] });
    expect(work(keep).metadataReview).toBeUndefined();
    expect(view(keep).versions).toHaveLength(1);
    await core.restoreFromTrash(other);
    for (const id of [pdf, bib]) {
      expect(work(id)).toEqual(before.get(id)!.work);
      expect(view(id).versions).toEqual(before.get(id)!.versions);
    }
  });
});

describe('a paper that is not public stays here (U-24, U-36)', () => {
  it.each(['cloud-allowed', 'cloud-confirm'] as const)('a new draft is not sent to a cloud model under %s until its status is confirmed', async (mode) => {
    const id = await paperFromPdf();
    expect(await askCloud(id, mode)).toBe(false);
    expect(sent).toEqual([]);
    await core.updateWork(id, { status: 'published' });
    expect(await askCloud(id, mode)).toBe(true);
    expect(sent.join()).toContain('unheard-of');
  });

  it.each([['pdf', 'unpublished'], ['bib', 'unpublished'], ['pdf', 'under-review'], ['bib', 'under-review']] as const)('merging with a published record, keeping the %s, leaves a paper %s', async (which, status) => {
    const [pdf, bib] = [await paperFromPdf(), await paperFromBib()];
    await core.updateWork(pdf, { status });
    await core.updateWork(bib, { status: 'published' });
    const [keep, other] = which === 'pdf' ? [pdf, bib] : [bib, pdf];
    await core.mergeDuplicates(keep, other);
    expect(work(keep).status).toBe(status);
    expect(await askCloud(keep, 'cloud-allowed')).toBe(false);
    expect(sent).toEqual([]);
  });

  it('the stricter rule for AI stays in both directions', async () => {
    for (const which of ['pdf', 'bib'] as const) {
      const [pdf, bib] = [await paperFromPdf(`Paper ${which}`), await paperFromBib()];
      for (const id of [pdf, bib]) await core.updateWork(id, { status: 'published' });
      await core.setPaperAiRule(pdf, 'disabled');
      const [keep, other] = which === 'pdf' ? [pdf, bib] : [bib, pdf];
      await core.mergeDuplicates(keep, other);
      expect([which, work(keep).aiPolicy]).toEqual([which, 'disabled']);
      await core.trashWorks([keep]);
    }
  });

  it('merging a file’s record into a paper never takes the mark away', async () => {
    const id = await paperFromPdf();
    await core.updateWork(id, { status: 'unpublished', title: 'A Synthetic Cache', doi: '10.5555/cache' });
    const plan = core.planReferences('b.bib', new TextEncoder().encode('@article{k, title = {A Synthetic Cache}, author = {Example, Ada}, year = 2019, journal = {J}, doi = {10.5555/cache}, pubstate = {forthcoming}}'));
    await core.applyReferences(plan.planId, [{ index: 0, action: 'merge', mergeInto: id }], { projectId: null, collectionId: null });
    expect(work(id).status).toBe('unpublished');
  });

  it('a copy of a group’s paper has the group’s status as a suggestion only (M51-03)', async () => {
    const theirs = { ...structuredClone(work(await paperFromBib())), id: 'g', title: 'Theirs', citationKey: 'theirs2020', status: 'published', statusConfirmed: { status: 'published', at: '2026-12-20T09:00:00.000Z' } } as Work;
    (core as unknown as { group: unknown }).group = async (f: (g: unknown) => unknown) => f({ paper: () => theirs });
    expect(await core.groupCopyToLibrary('ws-g', ['g'])).toEqual({ added: 1, already: 0 });
    const mine = core.getSnapshot().works.find((w) => w.work.title === 'Theirs')!.work;
    expect([mine.status, mine.statusConfirmed, paperMode(mine)]).toEqual(['published', undefined, 'local-only']);
  });

  it('a backup of this version comes back with the confirmations and the keys as they were', async () => {
    const [pdf, bib] = [await paperFromPdf(), await paperFromBib()];
    await core.setPublicationStatus([bib], 'published');
    await core.updateWork(bib, { citationKey: 'mine2019' });
    const before = [pdf, bib].map(work);
    const name = path.basename((await core.runBackup()).dir);
    await core.setPublicationStatus([pdf, bib], 'published');
    await core.restoreBackup(name);
    core.close();
    core = await LocalCore.open({ dataDir: t.dir });
    expect([pdf, bib].map(work)).toEqual(before);
    expect([isPublic(work(pdf)), isPublic(work(bib))]).toEqual([false, true]);
  });

  it('a status alone says nothing about the other details', async () => {
    const id = await paperFromPdf();
    const mark = work(id).metadataReview;
    expect(mark).toBeTruthy();
    for (const status of ['unpublished', 'published'] satisfies PublicationStatus[]) {
      await core.updateWork(id, { status });
      expect(work(id)).toMatchObject({ status, metadataReview: mark, citationKey: '' });
    }
  });
});

describe('citation keys last and belong to one paper (U-31, U-37)', () => {
  it('two papers that would get the same key, kept one after the other, get two', async () => {
    const [a, b] = [await paperFromPdf('Learning caches'), await paperFromPdf('Learning queues')];
    await core.persistProposedKeys({ [a]: 'wang2023learning' });
    await core.persistProposedKeys({ [b]: 'wang2023learning' });
    expect(work(a).citationKey).toBe('wang2023learning');
    expect(work(b).citationKey).toBe('wang2023learninga');
  });

  it('a key that differs only in case, or that a paper had before, is taken', async () => {
    const [a, b, c] = [await paperFromPdf('One'), await paperFromPdf('Two'), await paperFromPdf('Three')];
    await core.persistProposedKeys({ [a]: 'smith2020one' });
    await core.updateWork(a, { citationKey: 'better2020one' });
    await core.persistProposedKeys({ [b]: 'Smith2020One', [c]: 'better2020one' });
    expect(work(b).citationKey.toLowerCase()).not.toBe('smith2020one');
    expect(work(c).citationKey).not.toBe('better2020one');
    await expect(core.updateWork(b, { citationKey: 'better2020one' })).rejects.toThrow(/another paper/);
  });

  it('a kept key stays when the details are corrected', async () => {
    const id = await paperFromPdf();
    await core.persistProposedKeys({ [id]: 'anonsynthetic' });
    await core.updateWork(id, { authors: [{ given: 'Ada', family: 'Example' }], year: 2023 });
    expect(work(id).citationKey).toBe('anonsynthetic');
  });
});

describe('after a merge and around folders (U-01, U-15, U-32)', () => {
  it('what was written in the passes of both papers can be read, and an undone merge leaves no copy', async () => {
    const [pdf, bib] = [await paperFromPdf(), await paperFromBib()];
    await core.setMode(pdf, 'pass1');
    await core.updatePass1(pdf, { fiveCs: { category: { text: 'A measurement.', checked: false } } });
    await core.setMode(bib, 'pass1');
    await core.updatePass1(bib, { fiveCs: { category: { text: 'A model.', checked: false } }, plan: ['Read the proof'] });
    await core.mergeDuplicates(pdf, bib);
    const notes = core.paperNotes(pdf).map((n) => n.body).join('\n');
    expect(notes).toContain('A model.');
    expect(notes).toContain('Read the proof');
    expect(JSON.stringify(view(pdf).reader)).toContain('A measurement.');
    await core.restoreFromTrash(bib);
    expect(core.paperNotes(pdf)).toEqual([]);
    expect(JSON.stringify(view(bib).reader)).toContain('Read the proof');
  });

  it('the PDF of another paper is refused, and the refusal names that paper', async () => {
    const pdf = await paperFromPdf('Wrongly read title');
    const bib = await paperFromBib();
    const bytes = syntheticPdf([['Wrongly read title', 'Abstract', SECRET]], { title: 'Wrongly read title' });
    const asVersion = core.versionBegin(bib, 'again.pdf', bytes.length);
    core.importChunk(asVersion, bytes);
    await expect(core.importEnd(asVersion)).rejects.toMatchObject({ code: 'refused', about: pdf });
    expect(view(bib).versions).toEqual([]);
  });

  it('a paper taken out of a folder stays in the project, in its other folders and in the library', async () => {
    const id = await paperFromPdf();
    const p = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'P', description: '', visibility: 'private' });
    const [a, b] = [await core.createCollection(p, null, 'A'), await core.createCollection(p, null, 'B')];
    const below = await core.createCollection(p, a, 'Below A');
    for (const c of [a, below, b]) await core.addToProject([id], p, c);
    await core.removeFromCollection([id], p, a);
    expect(view(id)).toMatchObject({ projectIds: [p], collectionIds: [b] });
    // Out of its last folder it is still the project's.
    await core.removeFromCollection([id], p, b);
    expect(view(id)).toMatchObject({ projectIds: [p], collectionIds: [] });
    expect(core.getSnapshot().memberships).toHaveLength(1);
    await core.removeFromCollection([id], p);
    expect(view(id)).toMatchObject({ projectIds: [], collectionIds: [] });
    expect(view(id).versions).toHaveLength(1);
    const other = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'Q', description: '', visibility: 'private' });
    await expect(core.removeFromCollection([id], other, a)).rejects.toThrow('another project');
  });
});

describe('a refused request says why, and offers to say what the paper is only where that would help (U-24)', () => {
  const refused = async (id: Id) => {
    await core.setAiProvider({ kind: 'cloud', endpoint: 'https://models.example/v1', model: 'test-model', room: 8_000 });
    await core.updateSettings({ aiEnabled: true });
    return core.prepareAi(id, view(id).versions[0]!.version.id, { kind: 'ask', pieceIds: [], question: 'What is new?' });
  };

  it('an unconfirmed status alone: offered, and after the word of the person it goes', async () => {
    const id = await paperFromPdf();
    await core.updateSettings({ aiMode: 'cloud-confirm' });
    expect(await refused(id)).toMatchObject({ ok: false, status: true, reason: expect.stringContaining('nobody has confirmed that it is public') });
    expect(sent).toEqual([]);
    await core.setPublicationStatus([id], 'preprint');
    expect(await refused(id)).toMatchObject({ ok: true });
  });

  it('not where the person said that it is not public, where it has a rule of its own, or where another rule forbids it too', async () => {
    const id = await paperFromPdf();
    await core.updateSettings({ aiMode: 'cloud-confirm' });
    await core.updateWork(id, { status: 'unpublished' });
    expect(await refused(id)).not.toHaveProperty('status');
    await core.setPublicationStatus([id], 'unknown');
    expect(await refused(id)).toHaveProperty('status', true);
    const p = await core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name: 'P', description: '', visibility: 'private' });
    await core.updateProject(p, { aiPolicy: 'local-only' });
    await core.addToProject([id], p, null);
    expect(await refused(id)).not.toHaveProperty('status');
    await core.removeFromCollection([id], p);
    await core.updateSettings({ aiMode: 'local-only' });
    expect(await refused(id)).not.toHaveProperty('status');
    expect(sent).toEqual([]);
  });
});
