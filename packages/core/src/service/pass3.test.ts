import type { AiPreview, AiRequest } from '@researchbase/domain/client';
import type { AiFragment, AiPrivacyMode, Id, NuggetLink } from '@researchbase/domain/types';
import { readingPieces } from '@researchbase/domain/ai/pieces';
import type { FetchLike } from '../net/gateway';
import { pdfjsPackageDir } from '../pdf/extract';
import { InProcessExtractor } from '../pdf/inProcess';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore } from './localCore';
import { dispatch } from './rpc';

// Pass 3 in the core (READ-PTHR-01 to 09, ADR 0029). A recording stand-in answers in place of a model; papers are synthetic.
const STEADY = 'We assume a steady load on every machine.';
const IMPROVED = 'It improved two of three traces.';
const PAPER = [['A Synthetic Cache', 'Abstract', 'We ask whether a cache can learn from its past.', '1 Introduction', 'Memory is slow and caches hide it.'], ['2 Method', STEADY, '3 Conclusion', IMPROVED]];
const REBUILD = 'The cache learns from what was asked before.';
let t: ReturnType<typeof tempDir>;
let core: LocalCore;
let sent: string[];
let items: unknown[];
let work: Id;
let version: Id;

const send: FetchLike = async (_, init) => {
  sent.push((JSON.parse(new TextDecoder().decode(init.body!)) as { messages: { content: string }[] }).messages[1]!.content);
  return Response.json({ choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: 'stop' }] });
};
const open = async () => {
  core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()), network: { fetch: send } });
  if (work) core.focusWorks([work]);
};
const again = async () => { core.close(); await open(); };
const snap = () => core.getSnapshot();
const paper = async (title: string, pages = [[title, 'Nothing else.']]): Promise<Id> => {
  const { workId } = await core.importPdf(syntheticPdf(pages), `${title}.pdf`, { projectId: null, collectionId: null });
  // Said to be public: what a person has not confirmed stays here whatever the rules say (U-24, `integrity.test.ts`).
  await core.updateWork(workId, { title, status: 'published' });
  return workId;
};
const project = async (name: string, description: string, aiPolicy?: AiPrivacyMode): Promise<Id> => {
  const id = await core.createProject({ workspaceId: snap().workspaces[0]!.id, name, description, visibility: 'private' });
  if (aiPolicy) await core.updateProject(id, { aiPolicy });
  return id;
};

beforeEach(async () => {
  t = tempDir();
  sent = [];
  items = [];
  work = '';
  await open();
  work = await paper('A Synthetic Cache', PAPER);
  version = snap().works[0]!.versions[0]!.version.id;
  await vi.waitFor(() => expect(snap().works[0]!.versions[0]!.version.text?.state).toBe('ready'));
  await core.setAiProvider({ kind: 'local', endpoint: 'http://localhost:11434/v1', model: 'test-model', room: 8_000 });
  await core.updateSettings({ aiEnabled: true });
  core.focusWorks([work]);
});
afterEach(() => { core.close(); t.cleanup(); });

const prepare = (kind: AiRequest['kind'], notes?: boolean) => core.prepareAi(work, version, { kind } as AiRequest, undefined, notes);
const ok = (v: AiPreview): Extract<AiPreview, { ok: true }> => { if (!v.ok) throw new Error(v.reason); return v; };
const why = (v: AiPreview) => (v.ok ? 'it was prepared' : v.reason);
/** Asks, and gives what came of it. */
async function ask(kind: AiRequest['kind'], answer: unknown[], notes?: boolean): Promise<AiFragment[]> {
  items = answer;
  const r = await core.sendAi(ok(prepare(kind, notes)).id, false);
  if (!r.ok) throw new Error(r.reason);
  return r.fragmentIds.map((id) => snap().aiFragments.find((f) => f.id === id)!);
}
const nugget = (text: string, o: { workId?: Id; quote?: string; kind?: 'claim' | 'idea' } = {}) => core.saveNugget({ workId: o.workId ?? work, kind: o.kind ?? 'claim', text, quote: o.quote ?? '', pieceId: 'p', checked: true });
const place = (quote: string) => {
  const p = core.readTextMap(version)!.pages.find((x) => x.text.includes(quote))!;
  return { page: p.page, start: p.text.indexOf(quote), end: p.text.indexOf(quote) + quote.length };
};
const pass3 = () => snap().works.find((w) => w.work.id === work)!.reader!.pass3;

describe('the rebuild comes first (TC-RD-13)', () => {
  it('one hint at a time, counted where it is kept, and none after the rebuild is finished', async () => {
    await core.updatePass3(work, { rebuild: REBUILD });
    expect(await ask('rebuild-hint', [{ text: 'What must hold for the load?' }, { text: 'And another' }])).toMatchObject([{ kind: 'rebuild-hint', text: 'What must hold for the load?' }]);
    expect(sent[0]).toContain(`[The reader's rebuild so far]\n${REBUILD}`);
    expect(pass3().hintsUsed).toBe(1);
    // One that gives the paper away is neither shown nor counted.
    items = [{ text: `Remember: ${STEADY}` }];
    expect(await core.sendAi(ok(prepare('rebuild-hint')).id, false)).toMatchObject({ ok: false, reason: expect.stringMatching(/gave away/) });
    expect([pass3().hintsUsed, snap().aiFragments.length]).toEqual([1, 1]);
    await ask('rebuild-hint', [{ text: 'Where does it not work?' }]);
    expect(sent[2]).toContain('1. What must hold for the load?');
    await again();
    expect(pass3()).toMatchObject({ rebuild: REBUILD, hintsUsed: 2 });
    await core.updatePass3(work, { rebuildFinished: true });
    expect(why(prepare('rebuild-hint'))).toMatch(/rebuild is finished/);
    // The window cannot set the number.
    expect(await dispatch(core, { t: 'call', id: 1, method: 'updatePass3', args: [work, { hintsUsed: 0 }] })).toMatchObject({ ok: false });
  });

  it('the comparison waits for the finished rebuild, and says which rebuild it was made for', async () => {
    expect(why(prepare('rebuild-compare'))).toMatch(/Say first that your rebuild is finished/);
    await core.updatePass3(work, { rebuildFinished: true });
    expect(why(prepare('rebuild-compare'))).toBe('Write your rebuild first.');
    await core.updatePass3(work, { rebuild: REBUILD });
    const [left, added] = await ask('rebuild-compare', [{ side: 'left-out', text: 'The load', quote: STEADY, basis: 'paper' }, { side: 'added', text: 'What was asked', quote: 'what was asked before' }]);
    expect([left!.meta!.list, left!.quote!.verified, added!.meta!.yours]).toEqual(['left-out', true, 'what was asked before']);
    const [later] = await (async () => { await core.updatePass3(work, { rebuild: `${REBUILD} It needs a steady load.` }); return ask('rebuild-compare', [{ side: 'not-challenged', text: 'That traces are typical' }]); })();
    expect(later!.meta!.of).not.toBe(left!.meta!.of);
  });

  it('what was prepared before the reader finished, or took the rebuild up again, is not sent (review M36-11)', async () => {
    await core.updatePass3(work, { rebuild: REBUILD });
    const hint = ok(prepare('rebuild-hint'));
    await core.updatePass3(work, { rebuildFinished: true });
    expect(await core.sendAi(hint.id, true)).toEqual({ ok: false, reason: 'You have finished your rebuild since. Nothing was sent.' });
    const compare = ok(prepare('rebuild-compare'));
    await core.updatePass3(work, { rebuildFinished: false });
    expect(await core.sendAi(compare.id, true)).toEqual({ ok: false, reason: 'You are writing your rebuild again. Nothing was sent.' });
    expect(sent).toEqual([]);
  });

  it('one’s own comparison is kept, searched and found again', async () => {
    expect(await dispatch(core, { t: 'call', id: 1, method: 'updatePass3', args: [work, { own: { leftOut: 'zyxload' } }] })).toMatchObject({ ok: true });
    expect(pass3().own).toEqual({ leftOut: 'zyxload', added: '', notChallenged: '' });
    await core.updatePass3(work, { own: { leftOut: 'zyxload', added: 'zyxadded', notChallenged: 'zyxtypical' } });
    await again();
    expect(pass3().own).toEqual({ leftOut: 'zyxload', added: 'zyxadded', notChallenged: 'zyxtypical' });
    // One field is saved without the others: they may hold newer words by then.
    await core.updatePass3(work, { own: { added: 'zyxadded' } });
    expect(pass3().own).toEqual({ leftOut: 'zyxload', added: 'zyxadded', notChallenged: 'zyxtypical' });
    for (const w of ['zyxload', 'zyxadded', 'zyxtypical']) expect(core.search(w).map((h) => h.workId)).toEqual([work]);
    await core.updatePass3(work, { own: { leftOut: 'zyxother', added: '', notChallenged: '' } });
    expect([core.search('zyxload').length, core.search('zyxother').length]).toEqual([0, 1]);
  });
});

describe('nuggets (READ-PTHR-04, READ-PTHR-05)', () => {
  it('a proposal becomes the reader’s when they keep it, with its place; taken back it goes, and it is not proposed again', async () => {
    const [f] = await ask('nuggets', [{ kind: 'method', text: 'Loads are steady', quote: STEADY }]);
    expect(snap().nuggets).toEqual([]);
    await core.decideFragment(f!.id, 'accepted');
    const [n] = snap().nuggets;
    expect(n).toMatchObject({ workId: work, kind: 'method', text: 'Loads are steady', quote: STEADY, versionId: version, at: { page: 2 }, fragmentId: f!.id, model: 'test-model' });
    // The same decision twice makes one; the reader's words are no model's.
    await core.decideFragment(f!.id, 'edited', 'It needs steady loads');
    expect(snap().nuggets).toMatchObject([{ id: n!.id, text: 'It needs steady loads' }]);
    expect(snap().nuggets[0]).not.toHaveProperty('model');
    await core.decideFragment(f!.id, null);
    expect(snap().nuggets).toEqual([]);
    await core.decideFragment(f!.id, 'accepted');
    await core.removeNugget(snap().nuggets[0]!.id);
    await again();
    expect([snap().nuggets, snap().aiFragments.find((x) => x.id === f!.id)!.decision]).toEqual([[], 'rejected']);
    expect(await core.sendAi(ok(prepare('nuggets')).id, false)).toMatchObject({ ok: false, reason: expect.stringMatching(/nothing new/) });
  });

  it('a passage is kept as it stands in the version, not as the window says', async () => {
    const at = place(STEADY);
    await core.saveNugget({ workId: work, kind: 'claim', text: 'made up', quote: 'made up', pieceId: 'p', checked: true, versionId: version, at });
    expect(snap().nuggets).toMatchObject([{ text: STEADY, quote: STEADY, pieceId: 'page-2', at }]);
    const other = await paper('Another');
    const bad = (o: object) => core.saveNugget({ workId: work, kind: 'claim', text: 'x', quote: '', pieceId: 'p', checked: true, versionId: version, at, ...o });
    await expect(bad({ workId: other })).rejects.toThrow(/another paper/);
    await expect(bad({ at: { ...at, page: 99 } })).rejects.toThrow(/not in this version/);
    await expect(bad({ at: { ...at, end: 9_999_999 } })).rejects.toThrow(/not in this version/);
    await expect(bad({ text: '  ' })).rejects.toThrow(/Write what to keep/);
    await expect(bad({ workId: 'nothing-there' })).rejects.toThrow();
    expect(snap().nuggets).toHaveLength(1);
  });

  it('is changed in place: new words are the reader’s, another kind leaves the words the model’s', async () => {
    const [f] = await ask('nuggets', [{ kind: 'claim', text: 'Loads are steady', quote: STEADY }]);
    await core.decideFragment(f!.id, 'accepted');
    const { id } = snap().nuggets[0]!;
    await core.updateNugget(id, { kind: 'idea' });
    expect(snap().nuggets).toMatchObject([{ kind: 'idea', text: 'Loads are steady', model: 'test-model' }]);
    await core.updateNugget(id, { text: ' Mine ' });
    expect(snap().nuggets).toMatchObject([{ kind: 'idea', text: 'Mine', quote: STEADY }]);
    expect(snap().nuggets[0]).not.toHaveProperty('model');
    await expect(core.updateNugget(id, { text: ' ' })).rejects.toThrow(/Write what to keep/);
    await expect(core.updateNugget(work, { text: 'x' })).rejects.toThrow();
  });
});

describe('links (READ-PTHR-06)', () => {
  it('are proposed only to what was given, taken only after both sides were checked, and a refused one is remembered', async () => {
    expect(why(prepare('links'))).toBe('Keep a nugget first.');
    const n = await nugget('Loads are steady', { quote: STEADY });
    expect(why(prepare('links'))).toMatch(/nothing this may be linked to yet/);
    await project('Nameless', ' ');
    const thesis = await project('Thesis', 'Caches for bursty loads');
    const old = await paper('Caches that learn');
    await nugget('Loads are rarely steady at night', { workId: old });
    const v = ok(prepare('links'));
    expect(v.notes).toEqual({ papers: 1, sent: 1, kept: 0 });
    const user = v.messages[1]!.content;
    expect(user).toContain('1. The reader’s own project “Thesis”: Caches for bursty loads\n2. Another work “Caches that learn”:');
    expect(user).not.toContain('Nameless');
    expect(user).not.toContain(IMPROVED);
    const answer = [{ n: 1, to: 1, relation: 'changes', text: 'Not bursty', quote: 'bursty loads' }, { n: 1, to: 2, relation: 'contradicts', text: 'They differ', quote: 'rarely steady' }, { n: 1, to: 2, relation: 'agrees', text: 'Made up', quote: 'always steady loads' }];
    const [a, b, none] = await ask('links', answer);
    // Each rests on what it names, not on the other one given with it.
    expect([none, a!.about, b!.about, snap().nuggetLinks]).toEqual([undefined, [thesis], [old], []]);
    await expect(core.decideFragment(b!.id, 'accepted')).rejects.toThrow(/say that you checked the link/);
    expect(snap().aiFragments.find((f) => f.id === b!.id)!.decision).toBeNull();
    await core.setFragmentChecked(b!.id, true);
    await core.decideFragment(b!.id, 'accepted');
    expect(snap().nuggetLinks).toMatchObject([{ workId: work, nuggetId: n, target: { kind: 'work', id: old }, relation: 'contradicts', there: 'rarely steady', text: 'They differ', remark: '', fragmentId: b!.id, model: 'test-model' }]);
    await core.decideFragment(a!.id, 'rejected');
    await again();
    expect(await ask('links', answer)).toEqual([]);
    // Without one's notes the other paper is not given.
    expect(ok(prepare('links', false)).messages[1]!.content).not.toContain('Caches that learn');
    // Seen from the other paper, both are linked, and the reader's reason is there.
    core.focusWorks([old]);
    expect(core.readerContext(old, snap().works.find((w) => w.work.id === old)!.versions[0]!.version.id).papers).toMatchObject([{ workId: work, why: expect.arrayContaining(['linked']), items: expect.arrayContaining([{ kind: 'link', text: 'Contradicts “Caches that learn”: They differ', about: [old] }]) }]);
  });

  it('go nowhere a rule of the project or the other paper does not allow, also when it changes after the look', async () => {
    await core.setAiProvider({ kind: 'cloud', endpoint: 'https://models.example.org/v1', model: 'm', room: 8_000 });
    await core.updateSettings({ aiMode: 'cloud-allowed' });
    await nugget('Loads are steady');
    const own = await project('zyxsecret', 'zyxplan', 'local-only');
    expect(why(prepare('links'))).toMatch(/nothing this may be linked to yet/);
    const free = await project('Open', 'Anything goes', 'cloud-allowed');
    const v = ok(prepare('links'));
    expect(v.messages[1]!.content).not.toContain('zyx');
    expect(v.left).toEqual(['1 of your projects (their own rule)']);
    await core.updateProject(free, { aiPolicy: 'lab-only' });
    expect(await core.sendAi(v.id, true)).toMatchObject({ ok: false, reason: expect.stringMatching(/may not go there any more: the project “Open”/) });
    await core.updateProject(free, { aiPolicy: 'cloud-allowed' });
    const gone = ok(prepare('links'));
    await core.deleteProject(free);
    expect(await core.sendAi(gone.id, true)).toMatchObject({ ok: false, reason: expect.stringMatching(/no longer in your library/) });
    await core.updateProject(own, { aiPolicy: 'cloud-confirm' });
    expect(ok(prepare('links')).confirm).toBe(true);
    expect(sent).toEqual([]);
  });

  it('carry the rule of every paper the other side’s notes are about, and of no other (review M36-01)', async () => {
    const [p, draft] = [await paper('Caches that learn'), await paper('zyxdraft of nobody')];
    const n = await nugget('Loads are steady');
    await core.saveLink({ nuggetId: await nugget('Theirs', { workId: p }), target: { kind: 'work', id: draft }, relation: 'contradicts', there: '', remark: '' });
    await core.saveLink({ nuggetId: n, target: { kind: 'work', id: p }, relation: 'agrees', there: '', remark: '' });
    const thesis = await project('Thesis', 'Caches for bursty loads', 'cloud-allowed');
    const v = ok(prepare('links'));
    const at = (name: string) => Number(new RegExp(`(\\d)\\. [^\\n]*“${name}”:`).exec(v.messages[1]!.content)![1]);
    const [f, g] = await ask('links', [{ n: 1, to: at('Caches that learn'), relation: 'contradicts', text: 'So do I', quote: 'Contradicts “zyxdraft of nobody”' }, { n: 1, to: at('Thesis'), relation: 'changes', text: 'Not bursty', quote: 'bursty loads' }]);
    expect([f!.about!.slice().sort(), g!.about]).toEqual([[p, draft].sort(), [thesis]]);
    for (const x of [f!, g!]) { await core.setFragmentChecked(x.id, true); await core.decideFragment(x.id, 'accepted'); }
    await core.setAiProvider({ kind: 'cloud', endpoint: 'https://models.example.org/v1', model: 'm', room: 8_000 });
    await core.updateSettings({ aiMode: 'cloud-allowed' });
    expect(ok(prepare('open-problems')).messages[1]!.content).toContain('zyxdraft');
    await core.setPaperAiRule(draft, 'cloud-confirm');
    expect([ok(prepare('open-problems')).confirm, ok(prepare('links', true)).confirm]).toEqual([true, true]);
    await core.setPaperAiRule(draft, 'local-only');
    expect(why(prepare('open-problems'))).toMatch(/Compare your rebuild/);
    expect(ok(prepare('links', true)).messages[1]!.content).not.toContain('zyxdraft');
    // A project that only stood beside it can go without taking the link with it.
    await core.setPaperAiRule(draft, null);
    await core.deleteProject(thesis);
    expect(ok(prepare('open-problems')).messages[1]!.content).toContain('zyxdraft');
    expect(sent).toHaveLength(1);
  });

  it('with a model elsewhere the reader is told that their notes could go, and why nothing else can (review M36-03)', async () => {
    await core.setAiProvider({ kind: 'cloud', endpoint: 'https://models.example.org/v1', model: 'm', room: 8_000 });
    await core.updateSettings({ aiMode: 'cloud-allowed' });
    await nugget('Loads are steady');
    expect(prepare('links')).toEqual({ ok: false, reason: expect.stringMatching(/None of your projects has a description/) });
    const old = await paper('Caches that learn');
    await nugget('Loads are rarely steady at night', { workId: old });
    expect(prepare('links')).toEqual({ ok: false, reason: expect.stringMatching(/None of your projects has a description/), notes: 1 });
    await project('Own', 'Plan', 'local-only');
    expect(prepare('links')).toEqual({ ok: false, reason: expect.stringMatching(/The rules of your project do not let its description go there/), notes: 1 });
    expect(ok(prepare('links', true))).toMatchObject({ notes: { papers: 1, sent: 1, kept: 0 }, left: ['1 of your projects (their own rule)'] });
    // Only links can be asked for in this way.
    expect(prepare('open-problems')).toEqual({ ok: false, reason: expect.stringMatching(/Compare your rebuild/) });
    await core.setPaperAiRule(old, 'local-only');
    expect(prepare('links')).not.toHaveProperty('notes');
  });

  it('are made by hand between what is there, once, and go with the nugget or the project', async () => {
    const n = await nugget('Loads are steady');
    const thesis = await project('Thesis', '');
    const old = await paper('Caches that learn');
    const link = (o: object = {}) => core.saveLink({ nuggetId: n, target: { kind: 'project', id: thesis }, relation: 'fits', there: '', remark: 'Mine', ...o } as Parameters<typeof core.saveLink>[0]);
    const id = await link();
    await expect(link()).rejects.toThrow(/there already/);
    await expect(link({ relation: 'contradicts' })).rejects.toThrow(/does not go with that/);
    await expect(link({ target: { kind: 'work', id: thesis }, relation: 'agrees' })).rejects.toThrow(/not in your library/);
    await expect(link({ target: { kind: 'project', id: old } })).rejects.toThrow(/project is not there/);
    await expect(link({ target: { kind: 'work', id: work }, relation: 'agrees' })).rejects.toThrow(/belongs to this paper/);
    await expect(link({ nuggetId: old })).rejects.toThrow(/nugget of this link is not there/);
    await link({ id, remark: ' Look again ', relation: 'changes' });
    // Only the remark of a link can be changed.
    expect(snap().nuggetLinks).toMatchObject([{ id, relation: 'fits', remark: 'Look again' }]);
    const other = await link({ target: { kind: 'work', id: old }, relation: 'extends' });
    await core.deleteProject(thesis);
    expect(snap().nuggetLinks.map((l) => l.id)).toEqual([other]);
    const problem = await core.saveProblem({ title: 'Bursts', whyItMatters: 'x', workId: work, nuggetId: n });
    await core.removeNugget(n);
    expect([snap().nuggetLinks, snap().problems.find((p) => p.id === problem)]).toMatchObject([[], { nuggetId: null, title: 'Bursts' }]);
  });

  it('follow a merge of two papers on both sides, and go back with it', async () => {
    const [keep, merged, third] = [await paper('Caches that learn'), await paper('Caches that learn again'), await paper('Third')];
    const link = async (from: Id, to: Id): Promise<Id> => core.saveLink({ nuggetId: await nugget('N', { workId: from }), target: { kind: 'work', id: to }, relation: 'extends', there: '', remark: '' });
    const [a, b] = [await link(merged, third), await link(third, merged)];
    core.focusWorks([keep, merged, third]);
    const ends = () => Object.fromEntries(snap().nuggetLinks.map((l: NuggetLink) => [l.id, [l.workId, l.target.id]]));
    expect(ends()).toEqual({ [a]: [merged, third], [b]: [third, merged] });
    await core.mergeDuplicates(keep, merged);
    expect(ends()).toEqual({ [a]: [keep, third], [b]: [third, keep] });
    await core.restoreFromTrash(merged);
    expect(ends()).toEqual({ [a]: [merged, third], [b]: [third, merged] });
  });

  it('what was made meanwhile from the other paper’s file goes back with it, and no link leads from a paper to itself (review M36-07)', async () => {
    const [keep, merged, third] = [await paper('Caches that learn'), await paper('Caches again', [['A page', 'zyxword stands here.']]), await paper('Third')];
    const file = snap().works.find((w) => w.work.id === merged)!.versions[0]!.version.id;
    await vi.waitFor(() => expect(core.readTextMap(file)).not.toBeNull());
    const link = (nuggetId: Id, to: Id) => core.saveLink({ nuggetId, target: { kind: 'work', id: to }, relation: 'extends', there: '', remark: '' });
    const [mine, theirs] = [await nugget('K', { workId: keep }), await nugget('M', { workId: merged })];
    const inside = [await link(mine, merged), await link(theirs, keep)];
    core.focusWorks([keep, merged, third]);
    const at = () => Object.fromEntries([...snap().nuggets, ...snap().nuggetLinks, ...snap().problems].map((x) => [x.id, x.workId]));
    await core.mergeDuplicates(keep, merged);
    expect(snap().nuggetLinks).toEqual([]);
    const text = core.readTextMap(file)!.pages[0]!.text;
    const start = text.indexOf('zyxword');
    const later = await core.saveNugget({ workId: keep, kind: 'claim', text: 'Later', quote: '', pieceId: 'p', checked: true, versionId: file, at: { page: 1, start, end: start + 'zyxword stands here.'.length } });
    const links = [await link(theirs, third), await link(later, third), await link(mine, third)];
    const problems = [await core.saveProblem({ title: 'P', workId: keep, nuggetId: theirs }), await core.saveProblem({ title: 'Q', workId: keep, nuggetId: mine })];
    await core.restoreFromTrash(merged);
    expect(at()).toEqual({
      [mine]: keep, [theirs]: merged, [later]: merged, [inside[0]!]: keep, [inside[1]!]: merged, [links[0]!]: merged, [links[1]!]: merged, [links[2]!]: keep, [problems[0]!]: merged, [problems[1]!]: keep,
    });
    // Merged the other way round nothing of it is in the way.
    await core.mergeDuplicates(merged, keep);
    await expect(link(mine, merged)).rejects.toThrow(/belongs to this paper/);
  });

  describe('a comparison with a neighbour (READ-PTWO-06, TC-RD-07)', () => {
    const OLD = [['Old Caches', 'Abstract', 'Loads are rarely steady at night.', '1 Introduction', 'Nights are long.'], ['2 Conclusion', 'zyxend of it.']];
    const item = { relation: 'contradicts', text: 'They differ', quote: STEADY, other: 'Loads are rarely steady at night.' };
    let old: Id;
    let file: Id;
    beforeEach(async () => {
      old = await paper('Old caches', OLD);
      file = snap().works.find((w) => w.work.id === old)!.versions[0]!.version.id;
      await vi.waitFor(() => expect(core.readTextMap(file)).not.toBeNull());
      core.focusWorks([work]);
    });
    const beside = (otherId = old) => core.prepareAi(work, version, { kind: 'neighbour', otherId });
    const compared = async (answer: unknown[] = [item]) => {
      items = answer;
      const r = await core.sendAi(ok(beside()).id, true);
      if (!r.ok) throw new Error(r.reason);
      return r.fragmentIds.map((id) => snap().aiFragments.find((f) => f.id === id)!);
    };
    const byHand = (o: object = {}) => core.compareWith({ workId: work, versionId: version, otherId: old, relation: 'extends', here: 'We assume a steady load', there: 'Loads are rarely steady', remark: ' Mine ', ...o });

    it('gives a model both texts, quotes both, and becomes a link once the reader checked it', async () => {
      const [f] = await compared();
      expect(sent[0]).toContain(STEADY);
      expect(sent[0]).toContain('[The other paper: “Old caches”]');
      expect(sent[0]).toContain('zyxend of it.');
      expect(f).toMatchObject({ kind: 'link', about: [old], quote: { text: STEADY, verified: true }, meta: { there: item.other, thereVersion: file, therePage: 1 } });
      expect((await core.paperLinks([work, old], 'among')).edges).toMatchObject([{ kind: 'ai-suggested', evidence: 'pending', from: work, to: old }]);
      await expect(core.decideFragment(f!.id, 'accepted')).rejects.toThrow(/Read both passages first/);
      await core.setFragmentChecked(f!.id, true);
      await core.decideFragment(f!.id, 'accepted');
      const [l] = snap().nuggetLinks;
      expect(l).toMatchObject({ workId: work, nuggetId: null, target: { kind: 'work', id: old }, relation: 'contradicts', here: { text: STEADY, at: { versionId: version, page: 2 } }, there: item.other, thereAt: { versionId: file, page: 1 }, model: 'test-model', about: [old] });
      // The relation is the reader's to say, and stays when the proposal is decided on again.
      await core.changeRelation(l!.id, 'extends');
      // The model's sentence was about the other relation, and says so until the reader goes back to it (review M42-09).
      expect(snap().nuggetLinks[0]).toMatchObject({ text: 'They differ', saidOf: 'contradicts' });
      await core.changeRelation(l!.id, 'agrees');
      expect(snap().nuggetLinks[0]).toMatchObject({ saidOf: 'contradicts' });
      await core.changeRelation(l!.id, 'contradicts');
      expect(snap().nuggetLinks[0]).not.toHaveProperty('saidOf');
      await core.changeRelation(l!.id, 'extends');
      await expect(core.changeRelation(l!.id, 'fits')).rejects.toThrow(/does not go with that/);
      await core.saveLink({ id: l!.id, nuggetId: null, target: l!.target, relation: 'agrees', there: '', remark: 'Look again' });
      await core.decideFragment(f!.id, 'accepted');
      await again();
      expect(snap().nuggetLinks).toMatchObject([{ relation: 'extends', remark: 'Look again', here: { text: STEADY } }]);
      expect((await core.paperLinks([work, old], 'among')).edges).toMatchObject([{ kind: 'researcher', label: 'extends' }]);
      await core.removeLink(l!.id);
      expect([snap().nuggetLinks, snap().aiFragments.find((x) => x.id === f!.id)!.decision]).toEqual([[], 'rejected']);
      items = [item];
      expect(await core.sendAi(ok(beside()).id, true)).toMatchObject({ ok: false, reason: expect.stringMatching(/none that are new/) });
    });

    it('in Pass 2 only what was marked as read goes, of both papers, also when that changes before it is sent', async () => {
      const part = (v: Id, name: RegExp) => readingPieces(core.readTextMap(v)!, v).find((p) => name.test(p.title))!.id;
      const [method, intro, end] = [part(version, /Method/), part(file, /Introduction/), part(file, /Conclusion/)];
      await core.setMode(work, 'pass2');
      expect(beside().ok).toBe(false);
      await core.setPieceState(work, method, 'read');
      const mine = ok(beside()).messages[1]!.content;
      expect(mine).toContain(STEADY);
      expect(mine).not.toContain(IMPROVED);
      expect(mine).toContain('zyxend of it.');
      await core.setMode(old, 'pass2');
      expect(why(beside())).toMatch(/You read “Old caches” in Pass 2 and have marked no part of it as read/);
      await core.setPieceState(old, intro, 'read');
      const p = ok(beside());
      expect(p.messages[1]!.content).toContain('Nights are long.');
      expect(p.messages[1]!.content).not.toContain('zyxend');
      expect(p.left.join()).toMatch(/^\d of the \d parts of “Old caches”, which you have not marked as read$/);
      await core.setPieceState(old, intro, 'unread');
      await core.setPieceState(old, end, 'read');
      expect(await core.sendAi(p.id, true)).toMatchObject({ ok: false, reason: expect.stringMatching(/Parts of the other paper are not marked as read any more/) });
      expect(sent).toEqual([]);
    });

    it('where the other paper is too long, its abstract, introduction and conclusion go, and the rest is named', async () => {
      const long = await paper('Long caches', [['Long Caches', 'Abstract', 'zyxabstract', '1 Introduction', 'zyxintro'], ['2 Method', ...Array.from({ length: 30 }, (_, i) => `zyxmethod line ${i} of a long description`)], ['3 Conclusion', 'zyxconclusion']]);
      const v = snap().works.find((w) => w.work.id === long)!.versions[0]!.version.id;
      await vi.waitFor(() => expect(core.readTextMap(v)).not.toBeNull());
      expect(ok(beside(long)).messages[1]!.content).toContain('zyxmethod');
      await core.setAiProvider({ kind: 'local', endpoint: 'http://localhost:11434/v1', model: 'test-model', room: 2_500 });
      const p = ok(beside(long));
      for (const w of ['zyxabstract', 'zyxintro', 'zyxconclusion']) expect(p.messages[1]!.content).toContain(w);
      expect(p.messages[1]!.content).not.toContain('zyxmethod');
      expect(p.left).toEqual([expect.stringMatching(/^1 of the \d parts of “Long caches”$/)]);
    });

    it('keeps the rule of the other paper and of its projects', async () => {
      await core.setPaperAiRule(old, 'disabled');
      expect(why(beside())).toMatch(/A rule of “Old caches”, or of a project it is in, does not let its text go there/);
      await core.setPaperAiRule(old, null);
      const p = ok(beside());
      await core.setPaperAiRule(old, 'disabled');
      expect(await core.sendAi(p.id, true)).toMatchObject({ ok: false });
      await core.setPaperAiRule(old, null);
      const q = ok(beside());
      await core.trashWorks([old]);
      expect(await core.sendAi(q.id, true)).toMatchObject({ ok: false, reason: expect.stringMatching(/no longer in your library/) });
      expect(why(beside())).toMatch(/not another paper of your own library/);
      expect(why(beside(work))).toMatch(/not another paper of your own library/);
      expect(sent).toEqual([]);
    });

    it('without its text only the abstract goes, and that is said; without both nothing is made up', async () => {
      const bare = async (title: string, abstract: string) => {
        const plan = core.planReferences('a.bib', new TextEncoder().encode(`@article{k${title.length}, title = {${title}}, author = {Ruiz, Ana}, year = 2020, abstract = {${abstract}}}`));
        await core.applyReferences(plan.planId, [], { projectId: null, collectionId: null });
        return snap().works.find((w) => w.work.title === title)!.work.id;
      };
      const [some, none] = [await bare('Caches at night', 'Loads are rarely steady at night.'), await bare('Nothing known of it', '')];
      const p = ok(beside(some));
      expect(p.left).toEqual(['the text of “Caches at night”, which is not on this computer: only its abstract']);
      items = [item];
      const r = await core.sendAi(p.id, true);
      expect(r).toMatchObject({ ok: true, notice: expect.stringMatching(/only its abstract/) });
      expect(snap().aiFragments.at(-1)!.meta).toEqual({ targetKind: 'work', targetId: some, targetName: 'Caches at night', relation: 'contradicts', there: item.other });
      expect(why(beside(none))).toMatch(/Neither the text nor the abstract of “Nothing known of it” is on this computer/);
      expect(sent).toHaveLength(1);
    });

    it('by hand: each passage is looked for in its paper, and one that is not there has no place', async () => {
      const id = await byHand();
      expect(snap().nuggetLinks).toMatchObject([{ id, nuggetId: null, here: { text: 'We assume a steady load', at: { versionId: version, page: 2 } }, there: 'Loads are rarely steady', thereAt: { versionId: file, page: 1 }, remark: 'Mine', text: '' }]);
      expect(snap().nuggetLinks[0]).not.toHaveProperty('model');
      await expect(byHand()).rejects.toThrow(/there already/);
      await byHand({ here: 'Nobody wrote this', there: 'Nor was this written' });
      expect(snap().nuggetLinks[1]).toMatchObject({ here: { text: 'Nobody wrote this' }, there: 'Nor was this written' });
      expect([snap().nuggetLinks[1]!.here!.at, snap().nuggetLinks[1]!.thereAt]).toEqual([undefined, undefined]);
      await expect(byHand({ here: ' ' })).rejects.toThrow(/passage of each paper/);
      await expect(byHand({ there: '' })).rejects.toThrow(/passage of each paper/);
      await expect(byHand({ workId: 'not-there', versionId: null })).rejects.toThrow(/Unknown work/);
      await expect(byHand({ workId: 'not-there' })).rejects.toThrow(/Unknown work/);
      await expect(byHand({ otherId: work })).rejects.toThrow(/not compared with itself/);
      await expect(byHand({ versionId: file })).rejects.toThrow(/belongs to another paper/);
      await expect(core.saveLink({ nuggetId: null, target: { kind: 'work', id: old }, relation: 'agrees', there: '', remark: '' })).rejects.toThrow(/Choose a nugget/);
      expect(sent).toEqual([]);
    });

    it('by hand has the first place of a passage that stands twice or is short (review M42-05)', async () => {
      const twice = await paper('Full caches', [['Full caches', 'Abstract', 'Caches are full.', '1 Introduction', 'Caches are full.']]);
      await vi.waitFor(() => expect(snap().works.find((w) => w.work.id === twice)!.versions[0]!.version.text?.state).toBe('ready'));
      await byHand({ otherId: twice, here: 'steady', there: 'Caches are full.' });
      expect(snap().nuggetLinks).toMatchObject([{ here: { text: 'steady', at: { page: 2 } }, thereAt: { page: 1 } }]);
    });

    it('leads to the other paper again when that comes back out of a merge (review M42-04)', async () => {
      const keep = await paper('Kept');
      await core.mergeDuplicates(keep, old);
      const id = await byHand({ otherId: keep });
      const mine = await byHand({ otherId: keep, there: 'Typed only' });
      expect(snap().nuggetLinks.find((l) => l.id === id)).toMatchObject({ target: { id: keep }, thereAt: { versionId: file } });
      await core.restoreFromTrash(old);
      expect(Object.fromEntries(snap().nuggetLinks.map((l) => [l.id, l.target.id]))).toEqual({ [id]: old, [mine]: keep });
    });

    it('goes back with the file its passage stands in when a merge is undone', async () => {
      const keep = await paper('Kept');
      await core.mergeDuplicates(keep, work);
      const id = await byHand({ workId: keep });
      const mine = await byHand({ workId: keep, versionId: null, here: 'Typed only' });
      await core.restoreFromTrash(work);
      core.focusWorks([keep, work]);
      expect(Object.fromEntries(snap().nuggetLinks.map((l) => [l.id, l.workId]))).toEqual({ [id]: work, [mine]: keep });
    });
  });

  it('a proposal names a paper that was merged since by where it is now', async () => {
    const [old, kept] = [await paper('Caches that learn'), await paper('Other caches')];
    await nugget('Loads are steady');
    await nugget('Loads are rarely steady at night', { workId: old });
    const [f, g] = await ask('links', [{ n: 1, to: 1, relation: 'contradicts', text: 'They differ', quote: 'rarely steady' }, { n: 1, to: 1, relation: 'agrees', text: 'Or not', quote: 'rarely steady' }]);
    for (const x of [f!, g!]) await core.setFragmentChecked(x.id, true);
    await core.mergeDuplicates(kept, old);
    await core.decideFragment(f!.id, 'accepted');
    expect(snap().nuggetLinks).toMatchObject([{ target: { kind: 'work', id: kept } }]);
    await core.mergeDuplicates(work, kept);
    await expect(core.decideFragment(g!.id, 'accepted')).rejects.toThrow(/belongs to this paper/);
  });
});

describe('open problems and the handout (READ-PTHR-07, READ-PTHR-08, TC-RD-14)', () => {
  it('come from a gap, keep what they rest on, and become ideas', async () => {
    const n = await nugget('Loads are steady', { quote: STEADY });
    expect(why(prepare('open-problems'))).toMatch(/Compare your rebuild with the paper first/);
    await core.updatePass3(work, { own: { leftOut: '', added: 'Only mine', notChallenged: '' } });
    expect(why(prepare('open-problems'))).toMatch(/Compare your rebuild/);
    const old = await paper('Caches that learn');
    await core.saveLink({ nuggetId: n, target: { kind: 'work', id: old }, relation: 'contradicts', there: 'rarely steady', remark: 'They measured nights' });
    const [f, more] = await ask('open-problems', [{ text: 'Does it hold at night?', why: 'Loads differ', n: 1, gap: 1 }, { text: 'Without a reason', n: 1, gap: 1 }]);
    expect([more, f!.about]).toEqual([undefined, [old]]);
    expect(sent.at(-1)).toContain('1. (contradicts another work) They measured nights “rarely steady”');
    await core.decideFragment(f!.id, 'accepted');
    const p = snap().problems[0]!;
    expect(p).toMatchObject({ title: 'Does it hold at night?', whyItMatters: 'Loads differ', nuggetId: n, workId: work, status: 'open', about: [old], fragmentId: f!.id, model: 'test-model' });
    // The other paper's rule goes with it.
    await core.setPaperAiRule(old, 'disabled');
    await core.updatePass3(work, { own: { leftOut: 'The load', added: '', notChallenged: '' } });
    const v = ok(prepare('open-problems'));
    expect(v.messages[1]!.content).not.toMatch(/at night|nights/);
    expect(v.left).toEqual(['1 of your open problems (a rule of another paper or project)', '1 of the gaps (a rule of another paper or project)']);
    // New words for one of the two leave the other the model's.
    await core.saveProblem({ ...p, title: 'Does it hold?' });
    expect(snap().problems[0]).toMatchObject({ title: 'Does it hold?', model: 'test-model', about: [old] });
    await core.saveProblem({ ...snap().problems[0]!, whyItMatters: 'I care' });
    expect(snap().problems[0]).not.toHaveProperty('model');
    const idea = await core.promoteProblem(p.id);
    expect(snap().ideas.find((i) => i.id === idea)).toMatchObject({ title: 'Does it hold?', linkedWorkIds: [work], fields: { motivation: 'I care' } });
    await expect(core.removeProblem(p.id)).rejects.toThrow(/has become a research idea/);
    await expect(core.decideFragment(f!.id, null)).rejects.toThrow(/has become a research idea/);
    // Nothing is half done by a refusal.
    expect(snap().aiFragments.find((x) => x.id === f!.id)!.decision).toBe('accepted');
  });

  it('a removed problem is not proposed again', async () => {
    await nugget('Loads are steady');
    await core.updatePass3(work, { own: { leftOut: 'The load', added: '', notChallenged: '' } });
    const [f] = await ask('open-problems', [{ text: 'Bursts?', why: 'They happen', n: 1, gap: 1 }]);
    await core.decideFragment(f!.id, 'accepted');
    await core.removeProblem(snap().problems[0]!.id);
    expect(snap().problems).toEqual([]);
    await expect(ask('open-problems', [{ text: 'bursts?', why: 'They happen', n: 1, gap: 1 }])).rejects.toThrow(/nothing new/);
  });

  it('a model words single points of the handout, and writes no page', async () => {
    expect(why(prepare('handout'))).toBe('Keep a nugget or an open problem first.');
    const n = await nugget('Loads are steady');
    const [f] = await ask('handout', [{ n: 1, text: 'It only works when the load is steady.' }]);
    expect(f).toMatchObject({ kind: 'handout', meta: { forId: n, part: 'point' }, decision: null });
    await core.decideFragment(f!.id, 'accepted');
    expect([snap().wikiPages, snap().nuggets.map((x) => x.text)]).toEqual([[], ['Loads are steady']]);
  });

  it('an export has the reader’s links and comparison', async () => {
    const n = await nugget('Loads are steady');
    await core.saveLink({ nuggetId: n, target: { kind: 'project', id: await project('Thesis', '') }, relation: 'fits', there: '', remark: 'Mine' });
    await core.updatePass3(work, { own: { leftOut: 'The load', added: '', notChallenged: '' } });
    expect(core.writtenRecords(null)).toMatchObject({ nuggets: [{ id: n }], nuggetLinks: [{ nuggetId: n, remark: 'Mine' }], readers: [{ workId: work, pass3: { own: { leftOut: 'The load' } } }] });
  });
});

describe('through the window’s commands', () => {
  it('a nugget, a link and a problem are made and removed; other fields and kinds are refused', async () => {
    const call = async (method: string, ...args: unknown[]) => (await dispatch(core, { t: 'call', id: 1, method, args })) as unknown as { ok: boolean; value?: Id; code?: string };
    const n = { workId: work, kind: 'claim', text: 'T', quote: '', pieceId: 'p', checked: true, versionId: version, at: place(STEADY) };
    const id = (await call('saveNugget', n)).value!;
    expect(await call('updateNugget', id, { text: 'U' })).toMatchObject({ ok: true });
    const link = { nuggetId: id, target: { kind: 'project', id: await project('Thesis', '') }, relation: 'fits', there: '', remark: '' };
    const made = await call('saveLink', link);
    expect(await call('removeLink', made.value)).toMatchObject({ ok: true });
    const problem = await core.saveProblem({ title: 'P', workId: work });
    expect(await call('removeProblem', problem)).toMatchObject({ ok: true });
    for (const bad of [['saveNugget', { ...n, kind: 'opinion' }], ['saveNugget', { ...n, at: { page: 0, start: 0, end: 1 } }], ['saveNugget', { ...n, model: 'me' }], ['updateNugget', id, { quote: 'x' }], ['saveLink', { ...link, target: { kind: 'nugget', id } }], ['saveLink', { ...link, fragmentId: 'f' }], ['updatePass3', work, { own: { other: 'x' } }], ['updatePass3', work, { own: { leftOut: 1 } }]] as [string, ...unknown[]][]) expect([bad[0], await call(...bad)]).toMatchObject([bad[0], { ok: false }]);
    expect(await call('removeNugget', id)).toMatchObject({ ok: true });
    expect([snap().nuggets, snap().nuggetLinks, snap().problems]).toEqual([[], [], []]);
  });
});

describe('links between papers in the graph (REQ-GRF-07)', () => {
  it('one that the reader made is theirs, a proposal is pending until it is decided, and is not there where AI is off for either paper', async () => {
    const old = await paper('Older Caches');
    const off = await project('No models', 'Nothing of it goes to a model.', 'disabled');
    const n = await nugget('It learns');
    const links = async (id: Id = work) => (await core.paperLinks([id], 'no')).edges.map((e) => [e.kind, e.from, e.to, e.label, e.evidence]);
    expect(await links()).toEqual([]);
    const f = { id: 'f-link-1', workId: work, readerId: snap().me.id, versionId: version, pieceIds: [], kind: 'link', grounding: 'interpretation', text: 'Both learn', meta: { nuggetId: n, targetKind: 'work', targetId: old, targetName: 'Older Caches', relation: 'agrees', there: 'learning' }, model: 'm', checked: false, createdAt: '2026-12-19T10:00:00Z' };
    const inner = core as unknown as { change: (f: () => void) => void; put: (type: string, d: object) => void };
    inner.change(() => inner.put('ai', f));
    expect(await links()).toEqual([['ai-suggested', work, old, 'agrees', 'pending']]);
    expect(await links(old)).toHaveLength(1);
    // Not for a paper that has no part in it.
    const third = await paper('Third Caches');
    expect(await links(third)).toEqual([]);
    await core.addToProject([old], off, null);
    expect(await links()).toEqual([]);
    expect(await links(old)).toEqual([]);
    await core.updateProject(off, { aiPolicy: 'local-only' });
    expect(await links()).toHaveLength(1);
    await core.updateSettings({ aiEnabled: false });
    expect(await links()).toEqual([]);
    await core.updateSettings({ aiEnabled: true });
    await core.setPaperAiRule(work, 'disabled');
    expect(await links()).toEqual([]);
    await core.setPaperAiRule(work, null);
    // It follows the paper it names into another, and back.
    await core.mergeDuplicates(third, old);
    expect(await links()).toEqual([['ai-suggested', work, third, 'agrees', 'pending']]);
    await core.restoreFromTrash(old);
    expect(await links()).toEqual([['ai-suggested', work, old, 'agrees', 'pending']]);
    await core.setFragmentChecked(f.id, true);
    await core.decideFragment(f.id, 'accepted');
    expect(await links()).toEqual([['researcher', work, old, 'agrees', 'human']]);
    expect(await links(third)).toEqual([]);
    await core.trashWorks([old]);
    expect(await links()).toEqual([]);
  });

  it('a paper in Trash takes its proposals along and leaves the links of the others as they are (review M39-01)', async () => {
    const [old, third] = [await paper('Older Caches'), await paper('Third Caches')];
    const n = await nugget('It learns');
    const inner = core as unknown as { change: (f: () => void) => void; put: (type: string, d: object) => void };
    const f = (id: string, o: object = {}) => ({ id, workId: work, readerId: snap().me.id, versionId: version, pieceIds: [], kind: 'link', grounding: 'interpretation', text: 'Both learn', meta: { nuggetId: n, targetKind: 'work', targetId: old, targetName: 'Older Caches', relation: 'agrees', there: 'learning' }, model: 'm', checked: false, createdAt: '2026-12-19T10:00:00Z', ...o });
    inner.change(() => { inner.put('ai', f('f-1')); inner.put('ai', f('f-2', { decision: 'rejected' })); });
    const of = async (id: Id) => (await core.paperLinks([id], 'around')).edges.map((e) => e.kind);
    expect(await of(old)).toEqual(['ai-suggested']);
    await core.trashWorks([work]);
    expect(await of(old)).toEqual([]);
    expect(await of(third)).toEqual([]);
    await core.restoreFromTrash(work);
    expect(await of(old)).toEqual(['ai-suggested']);
  });
});
