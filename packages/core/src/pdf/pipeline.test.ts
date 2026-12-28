import { e1Corpus } from '../fixtures/pdf';
import { detected, syntheticPdf, tempDir } from '../testing';
import { LocalCore } from '../service/localCore';
import { pdfjsPackageDir, type ExtractResult } from './extract';
import { ProcessExtractor, type Extractor, type SupervisorRequest } from './extractor';
import { InProcessExtractor } from './inProcess';

const corpus = e1Corpus();
const byName = (n: string) => corpus.find((f) => f.name === n)!.bytes;

describe('LocalCore with an extractor: page text, full-text search and proposed details', () => {
  let t: ReturnType<typeof tempDir>;
  let core: LocalCore;
  let ex: InProcessExtractor;
  beforeEach(async () => {
    t = tempDir();
    ex = new InProcessExtractor(pdfjsPackageDir());
    core = await LocalCore.open({ dataDir: t.dir, extractor: ex, log: (e) => { throw e; } });
  });
  afterEach(() => { core.close(); t.cleanup(); });

  it('reads an imported PDF in the background, stores its text map and indexes its full text', async () => {
    expect(core.getSnapshot().capabilities?.pdfText).toBe(true);
    expect(core.getSnapshot().capabilities?.pdfReader).toBe(true);
    const { workId } = await core.importPdf(byName('paper-v1'), 'v1.pdf');
    const versionId = core.getSnapshot().works[0]!.versions[0]!.version.id;
    expect(core.getSnapshot().works[0]!.versions[0]!.version.text).toEqual({ state: 'pending' });
    await core.whenTextReady();
    const v = core.getSnapshot().works[0]!.versions[0]!.version;
    expect(v.text).toMatchObject({ state: 'ready', truncatedAfter: null });
    expect(v.pages).toBeGreaterThan(1);
    const map = core.readTextMap(versionId)!;
    expect(map.pages).toHaveLength(v.pages);
    expect(map.extractor.library).toBe('pdfjs-dist');
    // A word that occurs only in the body of the paper, not in its title.
    const word = map.pages[1]!.text.split(/\s+/).find((w) => /^[a-z]{7,}$/.test(w))!;
    expect(core.search(word).map((h) => h.workId)).toContain(workId);
    expect((await core.readVersion(versionId)).bytes).toEqual(byName('paper-v1'));
  }, 60_000);

  it('confirms a note\u2019s place in another version from that version\u2019s own text, keeping the original anchor (B-43)', async () => {
    const a = await core.importPdf(syntheticPdf([['First version.', 'A phrase twice here.']]), 'v1.pdf');
    const b = await core.importPdf(syntheticPdf([['A phrase twice here.', 'And a phrase twice there.']]), 'v2.pdf');
    await core.whenTextReady();
    await core.mergeDuplicates(a.workId, b.workId);
    core.focusWorks([a.workId]);
    const versions = core.getSnapshot().works.find((w) => w.work.id === a.workId)!.versions.map((v) => v.version.id);
    const [v1, v2] = [versions.find((v) => core.readTextMap(v)!.pages[0]!.text.startsWith('First'))!, versions.find((v) => !core.readTextMap(v)!.pages[0]!.text.startsWith('First'))!];
    const t1 = core.readTextMap(v1)!.pages[0]!.text;
    const s1 = t1.indexOf('phrase twice');
    const original = { versionId: v1, pieceId: 'page-1', page: 1, start: s1, end: s1 + 12, quote: 'phrase twice', prefix: t1.slice(0, s1), suffix: t1.slice(s1 + 12) };
    const id = await core.addAnnotation({ workId: a.workId, anchor: original, category: 'claim', body: 'n', audience: { kind: 'private' } });
    const t2 = core.readTextMap(v2)!.pages[0]!.text;
    const second = t2.lastIndexOf('phrase twice');
    await core.confirmAnnotationPlace(id, { versionId: v2, page: 1, start: second, end: second + 12 });
    const note = core.getSnapshot().annotations.find((x) => x.id === id)!;
    expect(note.anchor).toEqual(original);
    expect(note.confirmedAnchors?.[v2]).toMatchObject({ versionId: v2, page: 1, start: second, end: second + 12, quote: 'phrase twice', suffix: t2.slice(second + 12, second + 12 + 32) });
    // Refused: the original version, a place outside the page, another paper's version, a region note.
    await expect(core.confirmAnnotationPlace(id, { versionId: v1, page: 1, start: s1, end: s1 + 12 })).rejects.toThrow(/where it was made in this version/);
    // Another passage of the right version is not the note's place (review M18-03).
    await expect(core.confirmAnnotationPlace(id, { versionId: v2, page: 1, start: 0, end: 1 })).rejects.toThrow(/does not hold the note/);
    // A confirmation is withdrawn, and the place chosen again.
    await core.withdrawAnnotationPlace(id, v2);
    expect(core.getSnapshot().annotations.find((x) => x.id === id)!.confirmedAnchors).toBeUndefined();
    await expect(core.withdrawAnnotationPlace(id, v2)).rejects.toThrow(/No place was confirmed/);
    const first = t2.indexOf('phrase twice');
    await core.confirmAnnotationPlace(id, { versionId: v2, page: 1, start: first, end: first + 12 });
    expect(core.getSnapshot().annotations.find((x) => x.id === id)!.confirmedAnchors?.[v2]).toMatchObject({ start: first });
    // On its own version, once the text at its offsets changed (as after reading the file again), it may be confirmed.
    const shifted = await core.addAnnotation({ workId: a.workId, anchor: { ...original, start: s1 + 2, end: s1 + 14 }, category: 'claim', body: '', audience: { kind: 'private' } });
    await core.confirmAnnotationPlace(shifted, { versionId: v1, page: 1, start: s1, end: s1 + 12 });
    expect(core.getSnapshot().annotations.find((x) => x.id === shifted)!.confirmedAnchors?.[v1]).toMatchObject({ start: s1, quote: 'phrase twice' });
    await expect(core.confirmAnnotationPlace(id, { versionId: v2, page: 1, start: 0, end: t2.length + 5 })).rejects.toThrow(/not in this version/);
    await expect(core.confirmAnnotationPlace(id, { versionId: v2, page: 9, start: 0, end: 3 })).rejects.toThrow(/not in this version/);
    const other = await core.importPdf(syntheticPdf([['Another paper.']]), 'other.pdf');
    await core.whenTextReady();
    const vo = core.getSnapshot().works.find((w) => w.work.id === other.workId)!.versions[0]!.version.id;
    await expect(core.confirmAnnotationPlace(id, { versionId: vo, page: 1, start: 0, end: 3 })).rejects.toThrow(/another paper/);
    const region = await core.addAnnotation({ workId: a.workId, anchor: { versionId: v1, pieceId: 'page-1', figureId: 'f', page: 1, rect: { x: 0, y: 0, w: 0.5, h: 0.5 } }, category: 'claim', body: '', audience: { kind: 'private' } });
    await expect(core.confirmAnnotationPlace(region, { versionId: v2, page: 1, start: 0, end: 3 })).rejects.toThrow(/region/);
  }, 60_000);

  it('does not take a title that no page shows, offers it, and never overrides checked details', async () => {
    const a = await core.importPdf(byName('paper-v1'), 'scan_0001.pdf');
    await core.whenTextReady();
    expect(core.getSnapshot().works[0]!.work).toMatchObject({ title: 'scan 0001', metadataReview: 'file-name', year: null, status: 'unknown', citationKey: '' });
    expect((await core.readDetails(a.workId))!.unsure).toEqual({ title: 'Synthetic paper, version 1' });
    // Details checked before the PDF was read stay as the user left them.
    const b = await core.importPdf(byName('paper-v2'), 'second.pdf');
    await core.updateWork(b.workId, { title: 'My own title' });
    await core.whenTextReady();
    const wb = core.getSnapshot().works.find((w) => w.work.id === b.workId)!.work;
    expect(wb.title).toBe('My own title');
    expect(wb.metadataReview).toBeUndefined();
    expect(a.workId).not.toBe(b.workId);
  }, 60_000);

  it('records why a file could not be read, and the paper stays in the library', async () => {
    await core.importPdf(byName('encrypted'), 'locked.pdf');
    await core.whenTextReady();
    const w = core.getSnapshot().works[0]!;
    expect(w.versions[0]!.version.text).toMatchObject({ state: 'failed' });
    expect((w.versions[0]!.version.text as { reason: string }).reason).toMatch(/password/i);
    expect(core.readTextMap(w.versions[0]!.version.id)).toBeNull();
  }, 60_000);

  it('does not restore a paper moved to Trash while its file was being read', async () => {
    const { workId } = await core.importPdf(byName('paper-v1'), 'v1.pdf');
    await core.trashWorks([workId]);
    await core.whenTextReady();
    expect(core.getSnapshot().works).toHaveLength(0);
    await core.restoreFromTrash(workId);
    expect(core.getSnapshot().works[0]!.versions[0]!.version.text).toMatchObject({ state: 'ready' });
  }, 60_000);

  it('reads files left unread at the last stop when it starts again', async () => {
    core.close();
    const none = await LocalCore.open({ dataDir: t.dir });
    expect(none.getSnapshot().capabilities?.pdfText).toBe(false);
    expect(none.getSnapshot().capabilities?.pdfReader).toBe(false);
    await none.importPdf(byName('ligatures'), 'l.pdf');
    // Without an extractor nothing is marked as pending.
    expect(none.getSnapshot().works[0]!.versions[0]!.version.text).toBeUndefined();
    none.close();
    core = await LocalCore.open({ dataDir: t.dir, extractor: ex });
    await core.importPdf(byName('math'), 'm.pdf');
    core.close();
    const before = ex.calls;
    core = await LocalCore.open({ dataDir: t.dir, extractor: ex });
    await core.whenTextReady();
    expect(ex.calls - before).toBeLessThanOrEqual(1);
    const states = core.getSnapshot().works.map((w) => w.versions[0]!.version.text?.state ?? 'none').sort();
    expect(states).toEqual(['none', 'ready']);
  }, 60_000);
});

describe('failed readings (review M2-05)', () => {
  let t: ReturnType<typeof tempDir>;
  const real = new InProcessExtractor(pdfjsPackageDir());
  /** Fails with the given code while `failing` is set, then reads for real. */
  const flaky = (code: ExtractResult extends infer R ? R extends { ok: false; code: infer C } ? C : never : never) => {
    const x = { failing: true, calls: 0, extract: async (f: Parameters<Extractor['extract']>[0]): Promise<ExtractResult> => {
      x.calls++;
      return x.failing ? { ok: false, code, message: `simulated ${code}` } : real.extract(f);
    }, close: () => undefined };
    return x;
  };
  beforeEach(() => { t = tempDir(); });
  afterEach(() => t.cleanup());
  const text = (core: LocalCore) => core.getSnapshot().works[0]!.versions[0]!.version.text;

  it('stores the failure code and the attempt; "Read again" reads the file and indexes it', async () => {
    const ex = flaky('failed');
    const core = await LocalCore.open({ dataDir: t.dir, extractor: ex });
    const { workId } = await core.importPdf(byName('paper-v1'), 'v1.pdf');
    await core.whenTextReady();
    expect(text(core)).toEqual({ state: 'failed', reason: 'simulated failed', code: 'failed', attempts: 1 });
    ex.failing = false;
    await core.retryExtraction(core.getSnapshot().works[0]!.versions[0]!.version.id);
    await core.whenTextReady();
    expect(text(core)).toMatchObject({ state: 'ready' });
    const word = core.readTextMap(core.getSnapshot().works[0]!.versions[0]!.version.id)!.pages[1]!.text.split(/\s+/).find((w) => /^[a-z]{7,}$/.test(w))!;
    expect(core.search(word).map((h) => h.workId)).toContain(workId);
    await expect(core.retryExtraction(core.getSnapshot().works[0]!.versions[0]!.version.id)).rejects.toThrow(/not waiting/);
    core.close();
  }, 60_000);

  it('retries a passing failure at start, at most three readings in all; never a password or invalid file', async () => {
    const ex = flaky('failed');
    let core = await LocalCore.open({ dataDir: t.dir, extractor: ex });
    await core.importPdf(byName('paper-v1'), 'v1.pdf');
    await core.whenTextReady();
    core.close();
    for (const expected of [2, 3, 3]) {
      core = await LocalCore.open({ dataDir: t.dir, extractor: ex });
      await core.whenTextReady();
      expect(text(core)).toMatchObject({ state: 'failed', attempts: expected });
      core.close();
    }
    expect(ex.calls).toBe(3);
    // A retry at start that succeeds.
    const t2 = tempDir();
    try {
      const ok = flaky('failed');
      core = await LocalCore.open({ dataDir: t2.dir, extractor: ok });
      await core.importPdf(byName('paper-v1'), 'v1.pdf');
      await core.whenTextReady();
      core.close();
      ok.failing = false;
      core = await LocalCore.open({ dataDir: t2.dir, extractor: ok });
      await core.whenTextReady();
      expect(text(core)).toMatchObject({ state: 'ready' });
      core.close();
    } finally { t2.cleanup(); }
    for (const code of ['password', 'invalid'] as const) {
      const t3 = tempDir();
      try {
        const bad = flaky(code);
        core = await LocalCore.open({ dataDir: t3.dir, extractor: bad });
        await core.importPdf(byName('paper-v1'), 'v1.pdf');
        await core.whenTextReady();
        core.close();
        core = await LocalCore.open({ dataDir: t3.dir, extractor: bad });
        await core.whenTextReady();
        expect(text(core)).toMatchObject({ state: 'failed', code, attempts: 1 });
        expect(bad.calls).toBe(1);
        core.close();
      } finally { t3.cleanup(); }
    }
  }, 120_000);
});

/** A port pair in memory, standing in for MessageChannelMain. */
function fakeProcess(handler: (n: number) => ExtractResult | null) {
  const toCore: ((e: { data: unknown }) => void)[] = [];
  let closed = false;
  const port = {
    postMessage: (m: unknown) => {
      const req = m as { id: number; file: { hash: string } };
      const result = handler(Number(req.file.hash));
      if (result && !closed) queueMicrotask(() => toCore.forEach((f) => f({ data: { type: 'result', id: req.id, result } })));
    },
    on: (_: 'message', f: (e: { data: unknown }) => void) => { toCore.push(f); },
    start: () => undefined,
    close: () => { closed = true; },
  };
  return { port, isClosed: () => closed };
}

describe('ProcessExtractor (the core side of the extractor process)', () => {
  const sf = (n: number) => ({ path: `/store/${n}`, hash: String(n) });
  const ok = (n: number): ExtractResult => ({ ok: true, ms: 1, metadata: detected({}), map: { schema: 'x', rule: 'rb-text-1', extractor: { library: 'pdfjs-dist', version: String(n) }, pageCount: 0, pages: [] } as never });

  it('starts the process on first use, runs one job at a time and stops when idle', async () => {
    const asks: SupervisorRequest[] = [];
    let ex: ProcessExtractor;
    const proc = fakeProcess((n) => ok(n));
    ex = new ProcessExtractor((r) => { asks.push(r); if (r.type === 'extractor:start') queueMicrotask(() => ex.attach(proc.port)); }, { idleMs: 20 });
    const [a, b] = await Promise.all([ex.extract(sf(1)), ex.extract(sf(2))]);
    expect([a, b].map((r) => r.ok && r.map.extractor.version)).toEqual(['1', '2']);
    expect(asks).toEqual([{ type: 'extractor:start' }]);
    await new Promise((r) => setTimeout(r, 60));
    expect(asks.at(-1)).toEqual({ type: 'extractor:stop', reason: 'idle' });
    expect(proc.isClosed()).toBe(true);
    ex.close();
  });

  it('stops a process that takes too long, and the stopped process’s exit does not fail the next job', async () => {
    const asks: SupervisorRequest[] = [];
    let ex: ProcessExtractor;
    let n = 0;
    const procs = [fakeProcess(() => null), fakeProcess((n) => ok(n))];
    ex = new ProcessExtractor((r) => { asks.push(r); if (r.type === 'extractor:start') { const p = procs[n++]!; queueMicrotask(() => ex.attach(p.port)); } }, { killAfterMs: 30, idleMs: 10_000 });
    const slow = ex.extract(sf(1));
    const next = ex.extract(sf(2));
    expect(await slow).toMatchObject({ ok: false, code: 'failed' });
    ex.exited(null); // the stopped process ends after the next job has started
    expect(await next).toMatchObject({ ok: true });
    expect(asks.map((a) => a.type)).toEqual(['extractor:start', 'extractor:stop', 'extractor:start']);
    ex.close();
  });

  it('fails the running job when the process crashes, and starts a new process for the next', async () => {
    let ex: ProcessExtractor;
    let starts = 0;
    ex = new ProcessExtractor((r) => { if (r.type === 'extractor:start') { starts++; queueMicrotask(() => ex.attach(fakeProcess((n) => (n === 9 ? null : ok(n))).port)); } }, { killAfterMs: 5_000 });
    const crashing = ex.extract(sf(9));
    await new Promise((r) => setTimeout(r, 10));
    ex.exited(134);
    expect(await crashing).toMatchObject({ ok: false, code: 'failed' });
    expect(await ex.extract(sf(3))).toMatchObject({ ok: true });
    expect(starts).toBe(2);
    ex.close();
  });

  it('reports a process that could not be started', async () => {
    let ex: ProcessExtractor;
    ex = new ProcessExtractor((r) => { if (r.type === 'extractor:start') queueMicrotask(() => ex.exited(1)); });
    expect(await ex.extract(sf(1))).toMatchObject({ ok: false, message: 'The PDF reader could not be started.' });
    ex.close();
  });
});

// Keeps the interface honest for the in-process implementation.
const _check: Extractor = new InProcessExtractor('.');
void _check;

describe('the search index through merge, undo, Trash and restore (review M3-04)', () => {
  it('finds each paper by a word of its body, following every move of the full text', async () => {
    const t = tempDir();
    const core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()), log: (e) => { throw e; } });
    try {
      const pdf = (title: string, word: string) => syntheticPdf([[title], [`The body of this paper mentions ${word} several times: ${word}.`]], { title });
      const a = await core.importPdf(pdf('First synthetic paper', 'zebrafinch'), 'first.pdf');
      const b = await core.importPdf(pdf('Second synthetic paper', 'quokkaform'), 'second.pdf');
      await core.whenTextReady();
      const find = (w: string) => core.search(w).map((h) => h.workId);
      expect(find('zebrafinch')).toEqual([a.workId]);
      expect(find('quokkaform')).toEqual([b.workId]);
      // Merged: the kept paper holds both texts; the merged one is out of the index.
      await core.mergeDuplicates(a.workId, b.workId);
      expect(find('quokkaform')).toEqual([a.workId]);
      expect(find('zebrafinch')).toEqual([a.workId]);
      // Undone by restoring the merged paper: each text is back with its own paper.
      await core.restoreFromTrash(b.workId);
      expect(find('quokkaform')).toEqual([b.workId]);
      expect(find('zebrafinch')).toEqual([a.workId]);
      // Trash and restore.
      await core.trashWorks([a.workId]);
      expect(find('zebrafinch')).toEqual([]);
      await core.restoreFromTrash(a.workId);
      expect(find('zebrafinch')).toEqual([a.workId]);
      // Editing details keeps the full text.
      await core.updateWork(a.workId, { title: 'First synthetic paper, renamed' });
      expect(find('zebrafinch')).toEqual([a.workId]);
      expect(find('renamed')).toEqual([a.workId]);
    } finally {
      core.close();
      t.cleanup();
    }
  }, 60_000);
});
