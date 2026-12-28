import type { AiRequest } from '../client';
import { buildPageText, type PageTextMap } from '../pdftext';
import type { AiFragment, Nugget, NuggetLink, OpenProblem } from '../types';
import { readAnswer, type AnswerContext } from './answer';
import { METHOD } from './method';
import { digest, fitsWording, gapsOf, givesAway, handoutOf, material, NOTHING_GIVEN, type Given } from './pass3';
import { readingPieces } from './pieces';
import { QuoteFinder, quoteIn } from './quotes';
import { buildRequest, scopesFor, type RequestContext } from './request';

// Pass 3 (READ-PTHR-01 to 09). Every text is synthetic.
const PAGES = ['A Synthetic Cache\nAbstract\nWe ask whether a cache can learn from its past.\n1 Introduction\nMemory is slow and caches hide it.', '2 Method\nWe assume a steady load on every machine of the cluster we measured.\n3 Conclusion\nIt improved two of three traces.'];
const map: PageTextMap = {
  schema: 1, rule: 'rb-text-1', extractor: { library: 'pdfjs-dist', version: 'test' }, pageCount: 2,
  pages: PAGES.map((text, i) => buildPageText(i + 1, [0, 0, 612, 792], 0, text.split('\n').map((str, k) => ({ str, dir: 'ltr', transform: [10, 0, 0, 10, 72, 720 - 12 * k], width: 300, height: 10, hasEOL: true })))),
};
const pieces = readingPieces(map, 'v1');
const all = pieces.map((p) => p.id);
const sent = pieces.flatMap((p) => p.spans);
const finder = new QuoteFinder(map, pieces);

const nugget = (id: string, o: Partial<Nugget> & { about?: string[] } = {}): Nugget & { about: string[] } => ({ about: [], id, workId: 'w', kind: 'claim', text: `Nugget ${id}`, quote: '', pieceId: 'p', ownerId: 'me', checked: true, ...o });
const problem = (id: string, o: Partial<OpenProblem> & { about?: string[] } = {}): OpenProblem & { about: string[] } => ({ about: [], id, title: `Problem ${id}`, whyItMatters: 'It limits the idea', nuggetId: null, workId: 'w', projectId: null, ownerId: 'me', status: 'open', ...o });
const fragment = (o: Partial<AiFragment>): AiFragment => ({ id: 'f', workId: 'w', readerId: 'me', kind: 'handout', pieceIds: all, grounding: 'interpretation', text: 'T', checked: false, createdInMode: 'pass3', model: 'm', createdAt: '', decision: null, ...o });
const GIVEN: Given = {
  ...NOTHING_GIVEN, rebuild: 'The cache learns. I think it also needs a second store.', rebuildOf: digest('The cache learns. I think it also needs a second store.'),
  nuggets: [nugget('n1', { quote: 'It improved two of three traces.' }), nugget('n2')],
  targets: [{ kind: 'project', id: 'p1', name: 'Thesis', text: 'Caches for bursty loads\nFinish in spring', about: ['p1'] }, { kind: 'work', id: 'w2', name: 'Old caches', text: '- They say that steady loads are rare.', about: ['w2', 'w3'] }],
  problems: [problem('o1'), problem('o2')],
  gaps: [{ from: 'left-out', text: 'The load', about: [] }, { from: 'contradicts', text: 'Old caches', about: ['w2'] }],
};
const read = (kind: AiRequest['kind'], items: unknown, o: Partial<AnswerContext> = {}) =>
  readAnswer({ kind } as AiRequest, JSON.stringify({ items }), { pieceIds: all, sent, finder, method: METHOD, existing: [], given: GIVEN, ...o });
const drafts = (...a: Parameters<typeof read>) => { const r = read(...a); if (!r.ok) throw new Error(r.reason); return r.drafts; };
const ctx = (o: Partial<RequestContext> = {}): RequestContext => ({ title: 'A Synthetic Cache', map, pieces, reader: { mode: 'pass3', pieces: {}, pass1: { background: {}, plan: [] } as never }, visible: [], method: METHOD, given: GIVEN, ...o });
const build = (kind: AiRequest['kind'], o: Partial<RequestContext> = {}, room = 50_000) => {
  const c = ctx(o);
  const req = { kind } as AiRequest;
  const b = buildRequest(req, scopesFor(req, c)[0]!, c, { mark: '=====x=====', room });
  return { ...b, user: b.messages[1]!.content, inside: b.messages[1]!.content.split('=====x=====')[1]! };
};

describe('a hint (READ-PTHR-02)', () => {
  const PAPER = PAGES.join('\n');
  it('gives away nothing the paper says: eight of its words in a row are too many, seven are not', () => {
    expect(givesAway('Think: we assume a steady LOAD, on every machine!', PAPER, '')).toBe(true);
    expect(givesAway('Think: assume a steady load on every machine?', PAPER, '')).toBe(false);
    expect(givesAway('What does the load have to look like?', PAPER, '')).toBe(false);
    // A word that a line of the page breaks is the same word, and so is one with another hyphen (review M36-11).
    expect(givesAway('We assume a steady load on every machine', 'We assume a steady load on eve-\nry ma-\nchine.', '')).toBe(true);
    expect(givesAway('It has a low latency on each of the traces', 'It has a low-latency on each of\nthe traces.', '')).toBe(true);
    // The reader wrote it already.
    expect(givesAway('You say we assume a steady load on every machine. And if not?', PAPER, 'We assume a steady load on every machine')).toBe(false);
    expect(givesAway('', PAPER, '')).toBe(false);
  });
  it('that is too long or tells the answer is not shown, and the reader is told why', () => {
    expect(drafts('rebuild-hint', [{ text: 'What has to hold for the load?' }, { text: 'A second one' }])).toMatchObject([{ kind: 'rebuild-hint', grounding: 'interpretation', text: 'What has to hold for the load?', pieceIds: all }]);
    expect(read('rebuild-hint', [{ text: 'We assume a steady load on every machine of the cluster.' }])).toMatchObject({ ok: false, reason: expect.stringMatching(/gave away/) });
    expect(read('rebuild-hint', [{ text: 'why '.repeat(101) }])).toMatchObject({ ok: false, reason: expect.stringMatching(/gave away/) });
    expect(read('rebuild-hint', [{ text: 'x'.repeat(400) }])).toMatchObject({ ok: true });
    expect(read('rebuild-hint', [{}])).toMatchObject({ ok: false });
  });
});

describe('the comparison (READ-PTHR-03)', () => {
  it('has three lists, each quoted from where it comes', () => {
    const d = drafts('rebuild-compare', [
      { side: 'left-out', text: 'The load', quote: 'We assume a steady load on every machine', basis: 'interpretation' },
      { side: 'left-out', text: 'Made up', quote: 'We assume no load at all' },
      { side: 'added', text: 'A second store', quote: 'it also needs a second store' },
      { side: 'added', text: 'Never said', quote: 'a third store is needed' },
      { side: 'not-challenged', text: 'That loads are steady' },
      { side: 'not-challenged', text: 'That traces are typical', quote: 'It improved two of three traces.' },
      { side: 'grade', text: 'Good' },
    ]);
    expect(d.map((x) => [x.meta?.list, x.grounding, x.quote?.verified, x.meta?.yours])).toEqual([
      ['left-out', 'paper', true, undefined], ['left-out', 'unverified', false, undefined], ['added', 'interpretation', undefined, 'it also needs a second store'],
      ['added', 'unverified', undefined, undefined], ['not-challenged', 'interpretation', undefined, undefined], ['not-challenged', 'paper', true, undefined],
    ]);
    expect(new Set(d.map((x) => x.meta?.of))).toEqual(new Set([digest(GIVEN.rebuild)]));
    expect(digest('ab')).not.toBe(digest('ba'));
  });

  it('knows the whole rebuild it was made for, and says when it saw only the beginning (review M36-08)', () => {
    const whole = 'The cache learns. '.repeat(50).trim();
    const { given } = build('rebuild-compare', { given: { ...GIVEN, rebuild: whole } }, 1_000);
    expect(given!.rebuild.length).toBeLessThan(whole.length);
    const items = [{ side: 'left-out', text: 'The load', quote: 'We assume a steady load on every machine' }, { side: 'added', text: 'More' }, { side: 'not-challenged', text: 'That loads are steady' }];
    expect(drafts('rebuild-compare', items, { given: given! }).map((d) => [d.meta?.of, d.meta?.cut])).toEqual([1, 2, 3].map(() => [digest(whole), true]));
    expect(drafts('rebuild-compare', items).map((d) => d.meta)).toEqual([1, 2, 3].map(() => expect.not.objectContaining({ cut: true })));
  });
});

describe('what a model proposes to keep', () => {
  it('a nugget needs its passage, and none is proposed twice', () => {
    const r = read('nuggets', [
      { kind: 'Method', text: 'Loads are steady', quote: 'We assume a steady load on every machine' },
      { kind: 'claim', text: 'The same passage again', quote: 'We assume a steady load on every machine' },
      { kind: 'claim', text: 'Kept already', quote: 'It improved two of three traces.' },
      { kind: 'idea', text: 'Refused before', quote: 'Memory is slow and caches hide it.' },
      { kind: 'claim', text: 'Without a passage' }, { kind: 'claim', text: 'Invented', quote: 'Nobody wrote this sentence.' }, { kind: 'opinion', text: 'x', quote: 'can learn from its past' },
    ], { existing: [fragment({ kind: 'nugget', decision: 'rejected', quote: { pieceId: 'page-1', text: 'Memory is slow and caches hide it.', verified: true } })] });
    expect(r).toMatchObject({ ok: true, drafts: [{ kind: 'nugget', grounding: 'paper', text: 'Loads are steady', quote: { verified: true, at: { page: 2 } }, meta: { nuggetKind: 'method' } }], notice: expect.stringMatching(/^3 proposed nuggets were left out: without a passage/) });
    expect(r.ok && r.drafts).toHaveLength(1);
  });

  it('a link names its nugget and the other side by number and quotes that side from what was given (READ-PTHR-06)', () => {
    const ok = { n: 1, to: 1, relation: 'fits', text: 'Same loads', quote: 'Caches for bursty loads' };
    const r = read('links', [
      ok, { ...ok, text: 'Again' }, { n: '2', to: '2', relation: 'Contradicts', text: 'They differ', quote: 'steady loads are rare' },
      { ...ok, n: 3 }, { ...ok, to: 0 }, { ...ok, n: 2, quote: 'steady loads are rare' }, { ...ok, n: 2, relation: 'agrees' }, { ...ok, n: 2, to: 2, quote: 'steady loads are rare' }, { ...ok, n: 2, text: '' },
      { ...ok, n: 2, relation: 'changes' },
    ], { existing: [fragment({ kind: 'link', decision: 'rejected', meta: { nuggetId: 'n2', targetId: 'p1', relation: 'changes' } })] });
    expect(r).toMatchObject({ ok: true, notice: expect.stringMatching(/^6 proposed links were left out/) });
    expect(r.ok && r.drafts.map((d) => [d.text, d.grounding, d.meta])).toEqual([
      ['Same loads', 'interpretation', { nuggetId: 'n1', targetKind: 'project', targetId: 'p1', targetName: 'Thesis', relation: 'fits', there: 'Caches for bursty loads' }],
      ['They differ', 'interpretation', { nuggetId: 'n2', targetKind: 'work', targetId: 'w2', targetName: 'Old caches', relation: 'contradicts', there: 'steady loads are rare' }],
    ]);
  });

  describe('a comparison with a neighbour (READ-PTWO-06, TC-RD-07)', () => {
    const other: PageTextMap = { ...map, pageCount: 1, pages: [buildPageText(1, [0, 0, 612, 792], 0, ['Old Caches', 'Loads are rarely steady at night.', 'Twice it says this. Twice it says this.'].map((str, k) => ({ str, dir: 'ltr', transform: [10, 0, 0, 10, 72, 720 - 12 * k], width: 300, height: 10, hasEOL: true })))] };
    const parts = readingPieces(other, 'v2');
    const given: Given = { ...NOTHING_GIVEN, targets: [{ kind: 'work', id: 'w2', name: 'Old caches', text: other.pages[0]!.text, about: ['w2'] }] };
    const there = { finder: new QuoteFinder(other, parts), versionId: 'v2', spans: parts.flatMap((p) => p.spans) };
    const ok = { relation: 'Contradicts', text: 'They differ', quote: 'We assume a steady load on every machine', other: 'Loads are rarely steady at night.' };
    const of = (items: object[], o: object = {}) => readAnswer({ kind: 'neighbour', otherId: 'w2' }, JSON.stringify({ items }), { pieceIds: all, sent, finder, method: METHOD, existing: [], given, other: there, ...o });

    it('quotes both papers, each from where it stands, and nothing else is taken', () => {
      const r = of([
        ok, { ...ok, text: 'Again' }, { ...ok, quote: 'Nobody wrote this sentence.' }, { ...ok, other: 'Nobody wrote this sentence.' }, { ...ok, other: 'Twice it says this.' }, { ...ok, quote: '' }, { ...ok, other: undefined },
        { ...ok, relation: 'fits' }, { ...ok, text: '' }, { ...ok, quote: ok.other }, { ...ok, other: ok.quote },
      ]);
      expect(r).toEqual({ ok: true, notice: expect.stringMatching(/^9 comparisons were left out: without a passage of each paper/), drafts: [{
        kind: 'link', pieceIds: all, grounding: 'interpretation', text: 'They differ', quote: { pieceId: 'page-2', text: 'We assume a steady load on every machine', verified: true, at: expect.objectContaining({ page: 2 }) }, about: ['w2'],
        meta: { targetKind: 'work', targetId: 'w2', targetName: 'Old caches', relation: 'contradicts', there: ok.other, thereVersion: 'v2', therePage: 1, thereStart: other.pages[0]!.text.indexOf(ok.other), thereEnd: other.pages[0]!.text.indexOf(ok.other) + ok.other.length },
      }] });
    });

    it('one the reader refused is not proposed again, and none at all is said so', () => {
      const had = fragment({ kind: 'link', decision: 'rejected', quote: { pieceId: 'page-2', text: ok.quote, verified: true }, meta: { targetId: 'w2', relation: 'contradicts', there: ok.other } });
      expect(of([ok], { existing: [had] })).toEqual({ ok: false, reason: expect.stringMatching(/no passages that show how the two are related, or none that are new/) });
      expect(of([])).toMatchObject({ ok: false });
      // A link of a nugget to the same paper is another thing.
      expect(of([ok], { existing: [{ ...had, meta: { ...had.meta, nuggetId: 'n1' } }] })).toMatchObject({ ok: true });
      expect(of([{ ...ok, relation: 'agrees' }], { existing: [had] })).toMatchObject({ ok: true });
    });

    it('from an abstract the passage has no page; from what was cut off it does not count', () => {
      const r = of([ok], { other: undefined });
      expect(r.ok && r.drafts[0]!.meta).toEqual({ targetKind: 'work', targetId: 'w2', targetName: 'Old caches', relation: 'contradicts', there: ok.other });
      // Without its text the abstract that was sent is what a quotation is looked for in.
      expect(of([{ ...ok, other: 'Nobody wrote this sentence.' }], { other: undefined })).toMatchObject({ ok: true, drafts: [], notice: expect.stringMatching(/^1 comparison was left out/) });
      const m = material('neighbour', given, 20);
      expect([m.given.targets[0]!.text.length, m.cut, m.about]).toEqual([20, ['“Old caches”'], ['w2']]);
      expect(of([ok], { given: m.given })).toMatchObject({ ok: true, drafts: [], notice: expect.stringMatching(/^1 comparison was left out/) });
    });

    it('in Pass 2 goes with the parts marked as read, and stands between the markers', () => {
      const req = { kind: 'neighbour', otherId: 'w2' } as const;
      const reader = (marks: string[]) => ({ mode: 'pass2' as const, pieces: Object.fromEntries(marks.map((x) => [x, 'read' as const])), pass1: {} as never });
      expect(scopesFor(req, { pieces, reader: reader([]) })).toEqual([]);
      const [scope] = scopesFor(req, { pieces, reader: reader([all[1]!]) });
      const b = buildRequest(req, scope!, { title: 'T', map, pieces, reader: reader([all[1]!]), visible: [], method: METHOD, given }, { mark: '=====x=====', room: 8_000 });
      const inside = b.messages[1]!.content.split('=====x=====')[1]!;
      expect([b.pieceIds, b.about]).toEqual([[all[1]], ['w2']]);
      expect(inside).toContain('[The other paper: “Old caches”]\nOld Caches\nLoads are rarely steady');
      expect(inside).not.toContain('steady load on every machine');
    });
  });

  it('an open problem says why it matters and names its nugget and what it comes from (READ-PTHR-07)', () => {
    const ok = { text: 'Does it hold under bursts?', why: 'Loads are bursty', n: 2, gap: 1 };
    const r = read('open-problems', [ok, { ...ok, text: 'does it hold under BURSTS?' }, { ...ok, text: 'problem O1' }, { ...ok, text: 'a', why: '' }, { ...ok, text: 'b', n: 9 }, { ...ok, text: 'c', gap: undefined }]);
    expect(r).toMatchObject({ ok: true, drafts: [{ kind: 'open-problem', text: ok.text, meta: { why: ok.why, nuggetId: 'n2', from: 'left-out' } }], notice: expect.stringMatching(/^3 proposed problems were/) });
    expect(r.ok && r.drafts).toHaveLength(1);
  });

  it('wording for a handout is for one point or one problem, once', () => {
    const r = read('handout', [{ n: 1, text: 'Plainly' }, { p: 2, text: 'What would you try?' }, { n: 1, text: 'Again' }, { n: 1, p: 1, text: 'Both' }, { text: 'Neither' }]);
    expect(r).toMatchObject({ ok: true, notice: expect.stringMatching(/^3 proposals were/) });
    expect(r.ok && r.drafts.map((d) => d.meta)).toEqual([{ forId: 'n1', part: 'point', of: digest('Nugget n1') }, { forId: 'o2', part: 'question', of: digest('Problem o2') }]);
    expect(read('handout', [{ p: 1, text: 'Why?' }, { n: 7, text: 'x' }])).toMatchObject({ notice: expect.stringMatching(/^1 proposal was/) });
  });

  it('a wording the reader uses is not proposed over, until its point is written anew (review M36-09)', () => {
    const used = fragment({ decision: 'accepted', meta: { forId: 'n1', part: 'point', of: digest('Nugget n1') } });
    expect(read('handout', [{ n: 1, text: 'Again' }], { existing: [used] })).toMatchObject({ ok: false, reason: 'The model proposed nothing new.' });
    expect(drafts('handout', [{ n: 1, text: 'Again' }], { existing: [{ ...used, decision: 'rejected' }] })).toHaveLength(1);
    expect(drafts('handout', [{ n: 1, text: 'Again' }], { existing: [{ ...used, meta: { ...used.meta, of: digest('Before') } }] })).toHaveLength(1);
    expect([fitsWording(used, ' Nugget n1 '), fitsWording(used, 'Other'), fitsWording(fragment({ meta: { forId: 'n1' } }), 'Other')]).toEqual([true, false, true]);
  });

  it('each proposal rests on what it names, not on all that was in the request (review M36-01)', () => {
    const given: Given = { ...GIVEN, nuggets: [nugget('n1', { about: ['w7'] }), nugget('n2')], problems: [problem('o1', { about: ['w8'] })] };
    expect(drafts('links', [{ n: 1, to: 2, relation: 'agrees', text: 'So do we', quote: 'steady loads are rare' }, { n: 2, to: 1, relation: 'fits', text: 'It fits', quote: 'bursty loads' }], { given }).map((d) => d.about)).toEqual([['w7', 'w2', 'w3'], ['p1']]);
    expect(drafts('open-problems', [{ n: 1, gap: 2, text: 'A?', why: 'x' }, { n: 2, gap: 1, text: 'B?', why: 'x' }], { given }).map((d) => d.about)).toEqual([['w7', 'w2'], []]);
    expect(drafts('handout', [{ n: 1, text: 'A' }, { p: 1, text: 'B?' }], { given }).map((d) => d.about)).toEqual([['w7'], ['w8']]);
    // A nugget's words are the model's reading of the paper with all of the request in view.
    expect(drafts('nuggets', [{ kind: 'claim', text: 'T', quote: 'We assume a steady load on every machine' }], { given })[0]!.about).toBeUndefined();
  });

  it('whatever goes brings its origin with it, for every kind of request (review M36-01)', () => {
    const from = (x: string) => ({ about: [x] });
    const given: Given = {
      rebuild: 'R', rebuildOf: '', hints: [], nuggets: [nugget('n', from('a'))], targets: [{ ...GIVEN.targets[1]!, ...from('b') }], problems: [problem('p', from('c'))], gaps: [{ from: 'left-out', text: 'G', ...from('d') }],
    };
    expect((['nuggets', 'links', 'open-problems', 'handout'] as const).map((k) => build(k, { given }).about)).toEqual([['a'], ['a', 'b'], ['a', 'd', 'c'], ['a', 'c']]);
    expect(material('rebuild-hint', { ...given, hints: [fragment({ text: 'H', about: ['e'] })] }, 1_000).about).toEqual(['e']);
    // What found no room brings nothing.
    expect(material('nuggets', given, 10).about).toEqual([]);
  });

  it('a passage is found as it stands there, whole words only', () => {
    expect(quoteIn('They say “steady  loads” are\nrare.', '"Steady loads" are rare')).toBeNull();
    expect(quoteIn('They say “steady  loads” are\nrare.', 'say "steady loads" are rare')).toBe('say “steady  loads” are\nrare');
    expect(quoteIn('unsteady loads, steady loads', 'steady loads')).toBe('steady loads');
    expect(quoteIn('unsteady loads', 'steady loads')).toBeNull();
    expect(quoteIn('steady loadsome', 'steady loads')).toBeNull();
    expect(quoteIn('steady', 'steady')).toBeNull();
  });
});

describe('what goes with a request of Pass 3', () => {
  it('the rebuild goes with the paper for a hint and the comparison, between the marker lines', () => {
    const h = build('rebuild-hint', { given: { ...GIVEN, hints: [fragment({ id: 'h', kind: 'rebuild-hint', text: 'Think of the load', pieceIds: ['early'] })] } });
    expect(h.inside).toContain("[The reader's rebuild so far]\nThe cache learns.");
    expect(h.inside).toContain('[Hints given before]\n1. Think of the load');
    expect(h.inside).toContain('We assume a steady load');
    // What it was told before depends on those parts too.
    expect(h.pieceIds).toContain('early');
    expect(h.user.split('=====x=====')[2]).toContain('Give one hint');
    const c = build('rebuild-compare');
    expect(c.inside).toContain("[The reader's rebuild]\nThe cache learns.");
    expect(build('rebuild-hint', { given: { ...GIVEN, rebuild: ' ' } }).inside).toContain('so far]\n(nothing yet)');
    const long = build('rebuild-compare', { given: { ...GIVEN, rebuild: 'y'.repeat(9_000) } }, 4_000);
    expect([long.cut[0], long.given!.rebuild.length]).toEqual(['your rebuild', 1_600]);
  });

  it('links, problems and the handout go without a word of the paper, and name what else they are about', () => {
    const l = build('links');
    expect([l.sent, l.pieceIds, l.about]).toEqual([[], all, ['p1', 'w2', 'w3']]);
    expect(l.inside).not.toContain('steady load on every machine');
    expect(l.inside).toContain('1. (claim) Nugget n1 [in the paper: “It improved two of three traces.”]\n2. (claim) Nugget n2');
    expect(l.inside).toContain('1. The reader’s own project “Thesis”: Caches for bursty loads Finish in spring\n2. Another work “Old caches”:');
    const of = fragment({ id: 'c', kind: 'rebuild-compare', pieceIds: ['other'] });
    const p = build('open-problems', { given: { ...GIVEN, gaps: [...GIVEN.gaps, { from: 'left-out', text: 'More', about: [], of }], problems: [problem('o1', { about: ['w9'] })] } });
    expect([p.about, p.used, p.sent]).toEqual([['w2', 'w9'], [of], []]);
    expect(p.pieceIds).toContain('other');
    expect(p.inside).toContain('1. (left out of the rebuild) The load\n2. (contradicts another work) Old caches');
    const h = build('handout');
    expect(h.inside).toContain('[Open problems the reader kept]\n1. Problem o1 – It limits the idea');
    expect(h.inside).not.toContain('Old caches');
  });

  it('is numbered as it was sent: what does not fit is left out whole and named', () => {
    const nuggets = [nugget('big', { text: 'z'.repeat(500) }), nugget('n1'), nugget('n2')];
    const m = material('nuggets', { ...GIVEN, nuggets }, 200);
    expect(m.given.nuggets.map((n) => n.id)).toEqual(['n1', 'n2']);
    expect(m.parts).toEqual(['[Nuggets the reader kept]\n1. (claim) Nugget n1\n2. (claim) Nugget n2']);
    expect(m.left).toEqual(['1 of your nuggets']);
    expect(build('links', { given: { ...GIVEN, targets: GIVEN.targets.map((t) => ({ ...t, text: t.kind === 'work' ? 'z'.repeat(600) : t.text })) } }, 500)).toMatchObject({ about: ['p1'], left: ['1 of your projects and the papers you wrote about'] });
  });

  it('in Pass 2 none of them is made before every part was read', () => {
    const of = (marks: Record<string, 'read'>) => (['rebuild-hint', 'rebuild-compare', 'nuggets', 'links', 'open-problems', 'handout'] as const).map((kind) => scopesFor({ kind }, { pieces, reader: { mode: 'pass2', pieces: marks, pass1: {} as never } }).length > 0);
    expect(of(Object.fromEntries(all.slice(1).map((id) => [id, 'read'])))).toEqual([false, false, false, false, false, false]);
    expect(of(Object.fromEntries(all.map((id) => [id, 'read'])))).toEqual([true, true, true, true, true, true]);
  });

  it('gaps come from one’s own comparison, the model’s and contradicting links', () => {
    const link = (relation: NuggetLink['relation']): NuggetLink => ({ id: relation, workId: 'w', nuggetId: 'n1', target: { kind: 'work', id: 'w2' }, relation, there: 'loads are rare', text: 'They differ', remark: 'Look again', ownerId: 'me', createdAt: '' });
    const cmp = (list: string, about?: string[]) => fragment({ kind: 'rebuild-compare', text: `From ${list}`, meta: { list }, ...(about ? { about } : {}) });
    const g = gapsOf({ leftOut: '- The load\n\n  The cost ', added: 'Nothing', notChallenged: 'That it scales' }, [cmp('left-out', ['w5']), cmp('added'), cmp('not-challenged'), fragment({ kind: 'review', meta: { list: 'left-out' } })], [link('agrees'), link('contradicts')], () => []);
    expect(g.map((x) => [x.from, x.text, x.about])).toEqual([
      ['left-out', 'The load', []], ['left-out', 'The cost', []], ['not-challenged', 'That it scales', []], ['left-out', 'From left-out', ['w5']], ['not-challenged', 'From not-challenged', []],
      ['contradicts', 'They differ Look again “loads are rare”', ['w2']],
    ]);
    expect(gapsOf(undefined, [], [], () => [])).toEqual([]);
    // Words of an answer the reader put there are looked for in the whole field, and in the remark of a link (review M36-06).
    const rests = (t: string) => (t === 'One\nTwo' ? ['x'] : t === 'Three' ? ['y'] : t === 'Look again' ? ['z'] : []);
    expect(gapsOf({ leftOut: 'One\nTwo', added: '', notChallenged: 'Three' }, [], [link('contradicts')], rests).map((x) => x.about)).toEqual([['x'], ['x'], ['y'], ['w2', 'z']]);
  });
});

describe('the handout (READ-PTHR-08, TC-RD-15)', () => {
  const nuggets = [nugget('n1', { text: 'It learns', quote: 'It improved two\nof three traces.', at: { page: 2, start: 0, end: 5 } }), nugget('n2', { kind: 'idea', text: '# Try bursts', model: 'model-a' })];
  const problems = [problem('o1', { title: 'Bursts', nuggetId: 'n1' }), problem('o2', { title: 'Who pays?' }), problem('o3', { title: 'Cost.', whyItMatters: ' ' }), problem('gone', { status: 'dropped' })];
  const make = (o: Partial<Parameters<typeof handoutOf>[0]> = {}) => handoutOf({ title: 'A [Synthetic] | Cache #2', authors: 'Doe', year: 2026, doi: '10.1/x', workId: 'w', nuggets, problems, wording: [], ...o });
  const sections = (body: string) => body.split('## Open problems')[1]!.split('### ').slice(1);

  it('keeps the source of every point and asks exactly one question for each problem', () => {
    const { title, body } = make();
    expect(title).toBe('Handout: A Synthetic Cache 2');
    expect(body).toContain('Doe · 2026 · https://doi.org/10.1/x');
    const points = body.split('## What to take from it')[1]!.split('## Open problems')[0]!;
    expect(points).toContain('**Claim.** It learns ([[paper:w#p2|p. 2]])\n\n> It improved two of three traces.');
    expect(points.match(/\[\[paper:w/g)).toHaveLength(nuggets.length);
    const s = sections(body);
    expect(s).toHaveLength(3);
    for (const x of s) expect(x.match(/\*\*Question to discuss:\*\*/g)).toHaveLength(1);
    expect(s[0]).toContain('Why it matters: It limits the idea\n\nIt comes from: It learns ([[paper:w#p2|p. 2]])\n\n**Question to discuss:** What would settle this: Bursts?');
    expect(s[1]).toContain('**Question to discuss:** Who pays?');
    expect(s[2]).toContain('What would settle this: Cost?');
    expect(s[2]).not.toContain('Why it matters');
  });

  it('uses only wording the reader took, and says where a model worded something', () => {
    const word = (id: string, forId: string, text: string, decision: AiFragment['decision']) => fragment({ id, text, decision, model: 'model-b', meta: { forId } });
    const body = make({ wording: [word('a', 'n1', 'Plainly: it learns', 'accepted'), word('b', 'o1', 'What if?', 'accepted'), word('c', 'n2', 'Not taken', 'rejected'), word('d', 'o2', 'Not decided', null)] }).body;
    expect(body).toContain('**Claim.** Plainly: it learns (');
    expect(sections(body)[0]).toContain('**Question to discuss:** What if?');
    expect(body).not.toMatch(/Not taken|Not decided/);
    expect(body).toContain('proposed by a model (model-b, model-a)');
    // One made for other words of the point is not used.
    const old = (of: string) => make({ wording: [fragment({ text: 'Plainly', decision: 'accepted', meta: { forId: 'n1', of } }), fragment({ id: 'q', text: 'What if?', decision: 'accepted', meta: { forId: 'o1', of } })] }).body;
    expect(old(digest('It learned'))).not.toMatch(/Plainly|What if/);
    expect([old(digest('It learns')).includes('Plainly'), old(digest('Bursts')).includes('What if?')]).toEqual([true, true]);
    // In the reader's own words nothing is said of a model.
    expect(make({ nuggets: nuggets.slice(0, 1), wording: [word('a', 'n1', 'My words', 'edited')] }).body).not.toContain('a model');
  });

  it('is only text, whatever the paper or a model wrote, and has no link into a library on a group’s page', () => {
    expect(make().body).toContain('**Idea.** \\# Try bursts');
    const hostile = make({ workId: null, title: '<img src=x>', authors: '![x](http://evil.example/a.png)', nuggets: [nugget('h', { text: '![t](http://evil.example/b.png)', quote: '<script>alert(1)</script>' })], problems: [problem('p', { title: '![q](http://evil.example/c.png)' })] }).body;
    expect(hostile).not.toMatch(/!\[|<img|<script/);
    expect(hostile).not.toContain('paper:');
    expect(hostile).toContain('(the paper)');
    // Nor a link of theirs: it would look like a source (review M36-04).
    const links = 'See [p. 4](https://evil.example/x?y) and [[Another page]] and ![[paper:w9]]';
    const all = make({ workId: null, doi: undefined as never, nuggets: [nugget('h', { text: links, quote: links })], problems: [problem('p', { title: links, whyItMatters: links })], wording: [fragment({ text: links, decision: 'accepted', meta: { forId: 'h' } })] }).body;
    expect(all).not.toMatch(/\]\(|\[\[/);
    expect(all).toContain('[p. 4] (https://evil.example/x?y)');
  });
});
