import fs from 'node:fs';
import path from 'node:path';
import { readingPieces } from '@researchbase/domain/ai/pieces';
import type { AiPreview } from '@researchbase/domain/client';
import type { AiPrivacyMode, Id } from '@researchbase/domain/types';
import type { FetchLike } from '../net/gateway';
import { pdfjsPackageDir } from '../pdf/extract';
import { InProcessExtractor } from '../pdf/inProcess';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore } from './localCore';

// A model compares an idea with its linked papers (REQ-IDEA-04, TC-AI-03). A recording stand-in answers; all papers are synthetic.
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let sent: string[];
let items: unknown[];
let meanwhile: () => Promise<unknown>;
let [a, b]: Id[] = [];
let idea: Id;
const snap = () => core.getSnapshot();
const now = () => snap().ideas.find((i) => i.id === idea)!;
const said = () => snap().ideaComparisons.find((c) => c.ideaId === idea);
const send: FetchLike = async (_, init) => {
  sent.push((JSON.parse(new TextDecoder().decode(init.body!)) as { messages: { content: string }[] }).messages[1]!.content);
  await meanwhile();
  return Response.json({ choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: 'stop' }] });
};
const open = async () => { core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()), network: { fetch: send } }); };
const paper = async (title: string, abstract: string): Promise<Id> => {
  const { workId } = await core.importPdf(syntheticPdf([[title, 'The text of the paper itself.']]), `${title}.pdf`, { projectId: null, collectionId: null });
  await core.updateWork(workId, { title, abstract, status: 'published' } as never);
  return workId;
};
const place = async (kind: 'local' | 'cloud') => {
  await core.setAiProvider({ kind, endpoint: kind === 'local' ? 'http://127.0.0.1:11434/v1' : 'https://models.example/v1', model: 'm' } as Parameters<typeof core.setAiProvider>[0]);
  await core.updateSettings({ aiEnabled: true, aiMode: 'cloud-allowed' });
};
const ready = (): Extract<AiPreview, { ok: true }> => { const p = core.prepareIdeaAi(idea); if (!p.ok) throw new Error(p.reason); return p; };
const why = () => { const p = core.prepareIdeaAi(idea); return p.ok ? 'it may go' : p.reason; };
const ask = async () => core.sendAi(ready().id, true);
/** The files that hold a word while the workspace is open, the journal included; SQLite locks the index of it. */
const onDisk = (word: string) => fs.readdirSync(t.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('-shm') && fs.readFileSync(path.join(e.parentPath, e.name)).includes(word)).map((e) => e.name);
const POINT = { paper: 1, relation: 'same', text: 'It already keeps a second store', quote: 'We keep a second store.' };

beforeEach(async () => {
  t = tempDir();
  [sent, items, meanwhile] = [[], [POINT], async () => {}];
  await open();
  [a, b] = [await paper('Alpha', 'We keep a second store.'), await paper('Beta', 'A cache can learn.')];
  await place('local');
  idea = await core.saveIdea({ title: 'A learning cache', linkedWorkIds: [a, b], fields: { hypothesis: 'It learns', people: 'A colleague' } as never });
});
afterEach(() => { core.close(); t.cleanup(); });

describe('an idea compared by a model', () => {
  it('sends what was shown, keeps the points apart, and leaves the mark and the fields alone', async () => {
    await core.saveNugget({ workId: b!, kind: 'claim', text: 'Learning takes a day', quote: '', pieceId: 'p', checked: true });
    const p = ready();
    const before = JSON.stringify(now());
    expect(await core.sendAi(p.id, false)).toEqual({ ok: true, fragmentIds: [] });
    expect(sent).toEqual([p.messages[1]!.content]);
    for (const s of ['Hypothesis: It learns', 'We keep a second store.', 'Learning takes a day']) expect(sent[0]).toContain(s);
    for (const s of ['A colleague', 'The text of the paper itself']) expect(sent[0]).not.toContain(s);
    expect(said()).toMatchObject({ compared: [a, b], left: 0, model: 'm', points: [{ workId: a, relation: 'same', quote: 'We keep a second store.' }] });
    expect([JSON.stringify(now()), now().noveltyVerified]).toEqual([before, false]);
    // Once only.
    expect(await core.sendAi(p.id, true)).toMatchObject({ ok: false });
    items = [];
    await ask();
    expect(snap().ideaComparisons).toHaveLength(1);
    expect(said()!.points).toEqual([]);
  });

  it('makes the idea provisional when a point is taken, under the rule of its paper', async () => {
    await ask();
    await core.saveIdea({ id: idea, title: now().title, noveltyVerified: true });
    await core.takeIdeaPoint(idea, POINT.text);
    expect(now()).toMatchObject({ noveltyVerified: false, fields: { novelty: POINT.text }, taken: [{ text: POINT.text, about: [a] }] });
    await expect(core.takeIdeaPoint(idea, 'Never said')).rejects.toThrow('not there any more');
    // The words stay under the rule of the paper, also when it is no longer linked.
    await core.saveIdea({ id: idea, title: now().title, linkedWorkIds: [b!] });
    await core.setPaperAiRule(a!, 'local-only');
    await place('cloud');
    expect(why()).toMatch(/does not let this idea go there/);
    await core.setIdeaField(idea, 'novelty', 'In my own words');
    expect(why()).toBe('it may go');
  });

  it('keeps what a rule keeps, and says so', async () => {
    await place('cloud');
    await core.setPaperAiRule(a!, 'local-only');
    const p = ready();
    expect(p.messages[1]!.content).not.toContain('second store');
    expect(p.left).toEqual(['what you have of “Alpha” (a rule does not let it go there)']);
    await core.setPaperAiRule(b!, 'disabled');
    expect(why()).toMatch(/A rule does not let what you have/);
    await core.saveIdea({ id: idea, title: 'A learning cache', linkedWorkIds: [] });
    expect(why()).toMatch(/Link a paper first/);
  });

  it('asks also for the rule of another paper that a nugget rests on', async () => {
    const other = await paper('Gamma', '');
    const id = await core.saveNugget({ workId: a!, kind: 'claim', text: 'Gamma says it too', quote: '', pieceId: 'p', checked: true });
    // As a nugget is that was taken from an answer made with a note about another paper.
    const { records } = (core as unknown as { personal: { records: { get(id: Id): { data: object; meta: { ownerId: Id } }; put(type: string, data: object, meta: object): void } } }).personal;
    const { data, meta } = records.get(id);
    records.put('nugget', { ...data, taken: [{ text: 'Gamma says it too', about: [other] }] }, { id, ownerId: meta.ownerId });
    await place('cloud');
    expect(ready().messages[1]!.content).toContain('Gamma says it too');
    await core.setPaperAiRule(other, 'local-only');
    const p = ready();
    expect(p.messages[1]!.content).not.toContain('Gamma says it too');
    expect(p.messages[1]!.content).toContain('We keep a second store.');
    expect(p.left).toEqual(['some of what you have of “Alpha” (a rule does not let it go there)']);
  });

  it('finds an abstract in the text of a paper, not before it is marked as read in Pass 2, and names a paper it has nothing of', async () => {
    const { workId } = await core.importPdf(syntheticPdf([['Gamma', 'Abstract', 'Caches forget too early.', '1 Introduction', 'Memory is slow.'], ['2 Method', 'We wait.']]), 'c.pdf', { projectId: null, collectionId: null });
    await core.updateWork(workId, { title: 'Gamma', status: 'published' } as never);
    const bare = await paper('Delta', '');
    await core.saveIdea({ id: idea, title: 'A learning cache', linkedWorkIds: [workId, bare] });
    // The text is read from the PDF in the background, which took longer than a second on a busy computer.
    await vi.waitFor(() => expect(ready().messages[1]!.content).toContain('Abstract: Caches forget too early.'), { timeout: 10_000 });
    expect(ready().messages[1]!.content).not.toContain('Memory is slow');
    expect(ready().left).toEqual(['“Delta” (you have no abstract, nugget or note of it)']);
    await core.setMode(workId, 'pass2');
    expect(why()).toMatch(/nothing to compare with/);
    const { versions } = snap().works.find((w) => w.work.id === workId)!;
    const map = core.readTextMap(versions[0]!.version.id)!;
    const abstract = readingPieces(map, versions[0]!.version.id).find((p) => p.title === 'Abstract')!;
    await core.setPieceState(workId, abstract.id, 'read');
    expect(why()).toBe('it may go');
  });

  it('asks where one rule asks, also of a single paper or of the project', async () => {
    await place('cloud');
    expect(ready().confirm).toBe(false);
    await core.setPaperAiRule(b!, 'cloud-confirm');
    const p = ready();
    expect(p.confirm).toBe(true);
    expect(await core.sendAi(p.id, false)).toMatchObject({ ok: false, reason: expect.stringMatching(/needs your confirmation/) });
    await core.setPaperAiRule(b!, null);
    const projectId = await core.createProject({ workspaceId: snap().workspaces[0]!.id, name: 'Thesis', description: '', visibility: 'private' });
    await core.saveIdea({ id: idea, title: 'A learning cache', projectId });
    for (const [mode, is] of [['cloud-allowed', false], ['cloud-confirm', true]] as [AiPrivacyMode, boolean][]) {
      await core.updateProject(projectId, { aiPolicy: mode });
      expect([mode, ready().confirm]).toEqual([mode, is]);
    }
    await core.updateProject(projectId, { aiPolicy: 'local-only' });
    expect(why()).toMatch(/does not let this idea go there/);
    expect(sent).toEqual([]);
  });

  it('is refused by the own setting, before anything of the idea is looked at', async () => {
    await place('cloud');
    await core.updateSettings({ aiMode: 'local-only' });
    expect(why()).toBe('Sending to a cloud service is not allowed by your own setting. Nothing was sent.');
    await core.updateSettings({ aiEnabled: false });
    expect(why()).toBe('AI is turned off by your own setting. Nothing was sent.');
  });

  it('decides again when it is sent, and when the answer arrives', async () => {
    await place('cloud');
    const p = ready();
    await core.setPaperAiRule(b!, 'local-only');
    expect(await core.sendAi(p.id, true)).toMatchObject({ ok: false, reason: expect.stringMatching(/Nothing was sent/) });
    expect(sent).toEqual([]);
    await core.setPaperAiRule(b!, null);
    for (const change of [() => core.setPaperAiRule(a!, 'disabled'), () => core.updateSettings({ aiEnabled: false }), () => core.deleteIdea(idea)]) {
      await core.setPaperAiRule(a!, null);
      await place('cloud');
      meanwhile = change;
      expect(await ask()).toMatchObject({ ok: false, reason: expect.stringMatching(/was not kept/) });
      expect(snap().ideaComparisons).toEqual([]);
    }
    expect(sent).toHaveLength(3);
  });

  it('is hidden while AI is off, and where the paper of a point has it off (READ-MODE-05)', async () => {
    items = [POINT, { ...POINT, paper: 2, text: 'It learns too', quote: 'A cache can learn.' }];
    await ask();
    await core.setPaperAiRule(b!, 'disabled');
    expect(said()!.points.map((p) => p.workId)).toEqual([a]);
    await expect(core.takeIdeaPoint(idea, 'It learns too')).rejects.toThrow();
    await core.updateSettings({ aiEnabled: false });
    expect(snap().ideaComparisons).toEqual([]);
    await core.updateSettings({ aiEnabled: true });
    await core.setPaperAiRule(b!, null);
    expect(said()!.points).toHaveLength(2);
  });

  it('is hidden where AI is off for the project, or for a paper whose words stand in the idea (review M38-06)', async () => {
    const projectId = await core.createProject({ workspaceId: snap().workspaces[0]!.id, name: 'Thesis', description: '', visibility: 'private' });
    await core.saveIdea({ id: idea, projectId });
    await ask();
    await core.updateProject(projectId, { aiPolicy: 'disabled' });
    expect(said()).toBeUndefined();
    await core.updateProject(projectId, { aiPolicy: 'local-only' });
    expect(said()!.points).toHaveLength(1);
    // Words of Alpha stand in the idea now: what is said of the idea rests on them, whichever paper a point is about.
    await core.takeIdeaPoint(idea, POINT.text);
    items = [{ ...POINT, quote: 'A cache can learn.' }];
    await core.linkIdea(idea, { papers: { remove: [a!] } });
    await ask();
    expect(said()!.points.map((p) => p.workId)).toEqual([b]);
    await core.setPaperAiRule(a!, 'disabled');
    expect(said()).toBeUndefined();
    await core.setPaperAiRule(a!, null);
    // Another project since: its rule holds for what was said of the idea too.
    const other = await core.createProject({ workspaceId: snap().workspaces[0]!.id, name: 'Other', description: '', visibility: 'private' });
    await core.updateProject(other, { aiPolicy: 'disabled' });
    await core.saveIdea({ id: idea, projectId: other });
    expect(said()).toBeUndefined();
  });

  it('shows no point of a paper that is not linked any more, and takes a point once (review M38-11)', async () => {
    items = [POINT, { ...POINT, paper: 2, text: 'It learns too', quote: 'A cache can learn.' }];
    await ask();
    for (let i = 0; i < 2; i++) await core.takeIdeaPoint(idea, POINT.text);
    expect([now().fields.novelty, now().taken]).toEqual([POINT.text, [{ text: POINT.text, about: [a] }]]);
    await core.linkIdea(idea, { papers: { remove: [a!] } });
    expect(said()!.points.map((p) => p.workId)).toEqual([b]);
    await core.linkIdea(idea, { papers: { add: [a!] } });
    expect(said()!.points).toHaveLength(2);
  });

  it('is erased from the disk when it is removed, and with its idea', async () => {
    items = [{ ...POINT, text: 'Zanzibarian likeness' }];
    await ask();
    expect(onDisk('Zanzibarian')).not.toEqual([]);
    items = [{ ...POINT, text: 'Another likeness' }];
    await ask();
    expect(onDisk('Zanzibarian')).toEqual([]);
    items = [{ ...POINT, text: 'Zanzibarian likeness' }];
    await ask();
    await core.removeIdeaComparison(idea);
    expect([snap().ideaComparisons, onDisk('Zanzibarian')]).toEqual([[], []]);
    await ask();
    await core.deleteIdea(idea);
    expect([snap().ideaComparisons, onDisk('Zanzibarian')]).toEqual([[], []]);
  });

  it('carries the rule of a paper from its open problem into the idea', async () => {
    const p = await core.saveProblem({ title: 'What of bursts?', workId: a!, nuggetId: null });
    idea = await core.promoteProblem(p);
    await core.saveIdea({ id: idea, title: 'Bursts', linkedWorkIds: [b!] });
    await core.setPaperAiRule(a!, 'local-only');
    await place('cloud');
    expect(why()).toMatch(/does not let this idea go there/);
    await core.setIdeaField(idea, 'problem', 'Something else');
    expect(why()).toBe('it may go');
  });
});
