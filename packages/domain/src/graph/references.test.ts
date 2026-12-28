import type { PageTextMap } from '../pdftext';
import { detectMetadata } from '../pdfmeta';
import { CitableIndex, LONGEST_LIST, ownBeginning, referenceList, type CitableWork } from './references';

const map = (...pages: string[]) => ({ pages: pages.map((text, i) => ({ page: i + 1, text, runs: [], view: [0, 0, 612, 792] })) }) as unknown as PageTextMap;
const work = (id: string, title: string, o: Partial<CitableWork> = {}): CitableWork => ({ id, title, authors: [{ given: 'Ana', family: 'Ruiz' }], year: 2020, ...o });
const LATTICE = work('w1', 'Lattice: Learning Admission Policies for Edge Caches');
const cited = (refs: string, works: CitableWork[], self: string | null = null) => new CitableIndex(works).citedIn(referenceList(map('Text.\nReferences\n' + refs))!, self).map((c) => [c.to, c.by]);

describe('the reference list of a paper', () => {
  it('begins after its last heading, goes over pages, and ends before an appendix', () => {
    const l = referenceList(map('See the references.\nReferences\nnot yet', 'Method\n7 References\n[1] A. One', '[2] B. Two\nAppendix A Proofs\n[3] C. Three'))!;
    expect(l.text).toBe('\n[1] A. One\n[2] B. Two\n\n');
    expect(l.pages.map((p) => p.page)).toEqual([2, 3]);
    for (const h of ['REFERENCES', 'Bibliography', 'VII. References', 'Literature Cited', 'References:']) expect([h, referenceList(map(`${h}\nX`))?.text]).toEqual([h, '\nX\n']);
  });

  it('is unknown where no heading is recognised, or nothing follows', () => {
    for (const t of ['Only text', 'We follow the references of others.', 'References', 'References\n  ']) expect([t, referenceList(map(t))]).toEqual([t, null]);
  });
});

it('ends at an appendix, also for the pages after it', () => {
  expect(referenceList(map('References\n[1] One. 2020', '[2] Two. 2021\nAppendix A Proofs\nAs in Three', 'Four is used here'))!.text).toBe('\n[1] One. 2020\n[2] Two. 2021\n\n');
});

describe('a paper’s own identifiers', () => {
  it('are never those of a paper it cites', () => {
    const short = map('A Short Paper\nText', 'References\n[1] B. Lee. doi:10.1234/other, arXiv:2301.01234');
    expect(ownBeginning(short, 2)).toBe('A Short Paper\nText\nReferences');
    expect(detectMetadata({ Title: 'A Short Paper' }, short)).toMatchObject({ doi: null, arxivId: null });
    expect(detectMetadata({ Title: 'A Short Paper' }, map('A Short Paper\nReferences\n[1] B. Lee. 2020', '[2] doi:10.1234/other'))).toMatchObject({ doi: null });
    expect(detectMetadata({ Title: 'A Short Paper' }, map('doi:10.1234/own', 'More\nReferences\n10.1234/other', 'x')).doi).toBe('10.1234/own');
    expect(detectMetadata({ Title: 'A Short Paper' }, map('Text', 'doi:10.1234/own', 'References\n10.1234/other')).doi).toBe('10.1234/own');
  });
});

describe('papers of the library in it (REQ-GRF-01)', () => {
  it('are found by a whole title beside its author or year, over line breaks, hyphens, ligatures and accents', () => {
    expect(cited('[1] A. Ruiz. Lattice: Learning Admis-\nsion Policies for\nEdge Caches. In Proc., 2021.', [LATTICE])).toEqual([['w1', 'title']]);
    expect(cited('[1] Someone. “Lattice: Learning Admission Policies for Edge Caches,” 2020.', [LATTICE])).toEqual([['w1', 'title']]);
    expect(cited('Müller, O.: Eﬃcient Réseaux for All Things (1999)', [work('w2', 'Efficient Reseaux for All Things', { authors: [{ given: 'O.', family: 'Muller' }] })])).toEqual([['w2', 'title']]);
  });

  it('are found by a long title alone while neither author nor year is known, and by no short one (U-22)', () => {
    const bare = { authors: [], year: null };
    const long = work('w1', 'Lattice: Learning Admission Policies for Edge Caches', bare);
    expect(cited('[1] A. Ruiz. Lattice: Learning Admission Policies for Edge Caches. 2020.', [long])).toEqual([['w1', 'title']]);
    expect(cited('[1] A. Ruiz. Lattice: Learning Admission Policies for Edge Caches in the Wild. 2020.', [long])).toEqual([]);
    expect(cited('[1] A. Ruiz. Policies for Edge Caches. 2020.', [work('w2', 'Policies for Edge Caches', bare)])).toEqual([]);
  });

  it('are not found by a part of a title, a short title, or without author and year', () => {
    for (const refs of [
      '[1] A. Ruiz. Lattice: Learning Admission Policies for Edge Caches in the Wild. 2020.', '[1] A. Ruiz. Superlattice: Learning Admission Policies for Edge Caches. 2020.',
      '[1] B. Lee. Lattice: Learning Admission Policies for Edge Caches. 2019.', `[1] B. Lee. Lattice: Learning Admission Policies for Edge Caches. 2019. ${'x '.repeat(200)} Ruiz 2020`,
    ]) expect([refs, cited(refs, [LATTICE])]).toEqual([refs, []]);
    expect(cited('[1] A. Ruiz. Edge caches for everyone. 2020.', [work('w2', 'Edge caches for'), work('w3', 'Edge caches')])).toEqual([]);
    expect(cited('[1] A. Ruiz. Edge Caching Today. 2020.', [work('w2', 'Edge Caching Today')])).toEqual([]);
    // 12020 is no year.
    expect(cited('[1] B. Lee. Lattice: Learning Admission Policies for Edge Caches. 12020.', [LATTICE])).toEqual([]);
  });

  it('a paper whose title only holds another one is not that other one (review M39-03)', () => {
    const t = work('t', 'Attention Is All You Need', { authors: [{ given: 'A.', family: 'Ruiz' }], year: 2017 });
    for (const refs of [
      '[1] B. Lee. Cross-Attention Is All You Need: Adapting Models. 2017.', '[1] B. Lee. Cross-\nAttention Is All You Need. 2017.', '[1] A. Ruiz. Attention Is All You Need: A Survey. 2017.',
      '[1] A. Ruiz. Comment on “Attention Is All You Need”. 2017.', '[1] B. Lee. Erratum: Attention Is All You Need. 2017.', '[1] B. Lee. Reply to: Attention Is All You Need. 2017.',
      '[1] A. Ruiz. Attention Is All You Need (extended abstract). 2017.', '[1] A. Ruiz. Attention Is All You Need? A Study. 2017.', '[1] A. Ruiz. Attention Is All You Need, and Memory. 2017.',
      '[1] B. Lee. In memory, attention is all you need. 2017.', '[1] A. Ruiz. Attention Is All You Need’s Limits. 2017.', '[1] B. Lee. Why Attention Is All You Need. 2017.',
    ]) expect([refs, cited(refs, [t])]).toEqual([refs, []]);
  });

  it('a title stands after its authors, a year, a quotation mark or the number of the entry, in the usual styles', () => {
    const t = work('t', 'Attention Is All You Need', { authors: [{ given: 'A.', family: 'Ruiz' }], year: 2017 });
    for (const refs of [
      '[1] A. Ruiz and B. Lee, “Attention is all you need,” in Proc. X, 2017.', 'Ruiz, A., Lee, B.: Attention is all you need. In: Proc. X (2017)', 'Ruiz A, Lee B. Attention is all you need. Nature 2017;5:1.',
      'Ruiz, A., & Lee, B. (2017). Attention is all you need. Nature, 5.', 'Ruiz, A., 2017. Attention is all you need. Nature 5.', 'Ruiz A, Lee B (2017) Attention is all you need. Nature', 'Ruiz A, Lee B: Attention is all you need. Nature 2017',
      '12. Ruiz, A. et al. Attention is all you need. Nature 5, 1 (2017).', 'Ruiz, A. 2017. Attention is all you need. arXiv', 'Ruiz A et al., 2017, Attention is all you need, Nature', '[1] Attention is all you need. Nature, 2017.',
      'A. Ruiz. "Attention is all you need". 2017', 'RUIZ A. Attention is all you need[J]. Nature, 2017.', 'A. Ruiz. Attention is all you need (2017)', 'A. Ruiz and B. Lee. 2017. Attention is all you need. In X', 'Ruiz, A. (ed.) Attention is all you need. X', 'Ruiz, A.: ‘Attention is all you need’, 2017',
    ]) expect([refs, cited(refs, [t])]).toEqual([refs, [['t', 'title']]]);
    const asks = work('q', 'Who Cites Edge Caches Today?');
    expect(cited('A. Ruiz. Who Cites Edge Caches Today? Nature, 2020.', [asks])).toEqual([['q', 'title']]);
  });

  it('the year or the author of the entry beside it confirms nothing, nor does a name inside a word', () => {
    const t = work('t', 'Attention Is All You Need', { authors: [{ given: 'K.', family: 'He' }], year: 2017 });
    const none = ['[1] B. Lee. Attention Is All You Need. 2019.\n[2] K. He. Other things. 2017.', '[1] K. He. Other things. 2017.\n[2] B. Lee. Attention Is All You Need. 2019.',
      'He, K. Other things. 2017.\nLee, B. Attention Is All You Need. 2019.\nHe, K. More things. 2017.', '[1] B. Lee, in the series: X. Attention Is All You Need. The end.'];
    for (const refs of none) expect([refs, cited(refs, [t])]).toEqual([refs, []]);
    expect(cited('[1] B. Lee. Other. 2016.\n[2] K. He. Attention Is All You Need. 2019.', [t])).toEqual([['t', 'title']]);
    expect(cited('[1] B. Lee and O. van der Berg-\nhuis. Attention Is All You Need.', [work('t', 'Attention Is All You Need', { authors: [{ given: 'O.', family: 'van der Berghuis' }], year: null })])).toEqual([['t', 'title']]);
  });

  it('an identifier that only begins another is not it', () => {
    const volume = work('v', 'X', { doi: '10.1145/3292500' });
    for (const s of ['10.1145/3292500.3330701', 'doi:10.1145/3292500.\n3330701, 2019', 'doi:10.1145/3292500-\n3330701', '10.1145/3292500/ch1']) expect([s, cited(s, [volume])]).toEqual([s, []]);
    for (const s of ['10.1145/3292500', 'doi:10.1145/3292500.\n[2] B. Lee', 'doi:10.1145/3292500.\n12. Lee, B.', 'doi:10.1145/3292500.\nLee, B.', '10.1145/3292500,2020', '[10.1145/3292500]']) expect([s, cited(s, [volume])]).toEqual([s, [['v', 'doi']]]);
  });

  it('a list that runs through a whole book is none: unknown, and not looked through', () => {
    const page = 'A line of a later chapter that cites 10.1145/3292500.\n'.repeat(60);
    expect(referenceList(map('Chapter 1\nReferences\n[1] B. Lee', ...Array.from({ length: 600 }, () => page)))).toBeNull();
    expect(referenceList(map('References\n' + 'x'.repeat(LONGEST_LIST - 10)))).not.toBeNull();
    expect(referenceList(map('References\n' + 'x'.repeat(LONGEST_LIST)))).toBeNull();
  });

  it('an index that is kept takes over what changed in the papers', () => {
    const index = new CitableIndex([LATTICE, work('d', 'X', { doi: '10.1234/abc' })]);
    const list = referenceList(map('References\n[1] A. Ruiz. Lattice: Learning Admission Policies for Edge Caches. 2020.\n[2] doi:10.1234/abc\n[3] doi:10.1234/new'))!;
    const of = () => index.citedIn(list, null).map((c) => c.to).sort();
    expect(of()).toEqual(['d', 'w1']);
    const other = work('d', 'X', { doi: '10.1234/new' });
    index.now([other]);
    expect(of()).toEqual(['d']);
    expect(index.citedIn(list, null)).toHaveLength(1);
    index.now([LATTICE, { ...other, doi: '10.1234/none' }]);
    expect(of()).toEqual(['w1']);
    expect(index.perhapsIn('nothing of it')).toBe(false);
  });

  it('are found by DOI and arXiv identifier, however these are written', () => {
    const a = work('a', 'X', { doi: 'https://doi.org/10.1234/ABC.5-6' });
    const b = work('b', 'Y', { arxiv: 'arXiv:2301.01234v2' });
    const old = work('c', 'Z', { arxiv: 'cs/0112017' });
    for (const s of ['doi:10.1234/abc.5-6.', 'https://doi.org/10.1234/abc.5-6, 2020', '(10.1234/abc.5-6)', 'doi: 10.1234/abc.5-\n6. Next', '10.1234/abc.5-6.\n[2] B. Lee.', '10.1234/abc.5-6.\nLee']) expect([s, cited(s, [a])]).toEqual([s, [['a', 'doi']]]);
    for (const s of ['10.1234/abc.5-67', '10.1234/abc', '110.1234/abc.5-6']) expect([s, cited(s, [a])]).toEqual([s, []]);
    for (const s of ['arXiv:2301.01234', 'arXiv preprint arXiv:2301.01234v1 (2023)', 'https://arxiv.org/abs/2301.01234', 'CoRR abs/2301.01234']) expect([s, cited(s, [b])]).toEqual([s, [['b', 'arxiv']]]);
    expect(cited('pages 2301.01234', [b])).toEqual([]);
    expect(cited('arXiv:2301.012345', [b])).toEqual([]);
    expect(cited('arXiv:cs/0112017', [old])).toEqual([['c', 'arxiv']]);
  });

  it('once each, never the paper itself, with the page, and both of two that are there twice', () => {
    const twin = { ...LATTICE, id: 'w9' };
    const l = referenceList(map('References\n[1] A. Ruiz. Other. 2020', '[2] A. Ruiz. Lattice: Learning Admission Policies for Edge Caches. 2020.\n[3] A. Ruiz. Lattice: Learning Admission Policies for Edge Caches. 2020.'))!;
    const index = new CitableIndex([LATTICE, twin, work('w5', '')]);
    expect(index.citedIn(l, null)).toEqual([{ to: 'w1', by: 'title', page: 2 }, { to: 'w9', by: 'title', page: 2 }]);
    expect(index.citedIn(l, 'w1').map((c) => c.to)).toEqual(['w9']);
  });

  it('a folded list says no only where none of them can stand in it, for a few papers and for many', () => {
    const many = Array.from({ length: 100 }, (_, i) => work(`m${i}`, `Nothing of this kind number ${i}`, { doi: `10.9999/none.${i}` }));
    const lists = ['A. Ruiz. Lattice: Learning Admis-\nsion Policies for Edge Caches. 2020.', 'doi 10.1234/abc', 'arXiv:2301.01234', 'cs/0112017'];
    const works = [LATTICE, work('d', 'X', { doi: '10.1234/ABC' }), work('a', 'Y', { arxiv: '2301.01234' }), work('o', 'Z', { arxiv: 'cs/0112017v1' })];
    for (const more of [[], many]) for (const [i, w] of works.entries()) {
      const index = new CitableIndex([w, ...more]);
      expect(lists.map((l) => index.perhapsIn(CitableIndex.folded(referenceList(map(`References\n${l}`))!)))).toEqual(lists.map((_, k) => k === i));
    }
    expect(new CitableIndex([]).perhapsIn('anything')).toBe(false);
  });

  it('are found quickly among many, and an unusual list takes no longer', () => {
    const works = Array.from({ length: 10_000 }, (_, i) => work(`w${i}`, `Paper number ${i} about synthetic caches ${i * 7}`));
    const index = new CitableIndex(works);
    const refs = Array.from({ length: 300 }, (_, i) => `[${i}] A. Ruiz. Paper number ${i * 30} about synthetic caches ${i * 210}. 2020.`).join('\n');
    const at = Date.now();
    expect(index.citedIn(referenceList(map(`References\n${refs}`))!, null)).toHaveLength(300);
    for (const s of ['10.1234/'.repeat(8_000), '10.1234/a.'.repeat(8_000), '-\n'.repeat(40_000), 'arxiv:'.repeat(12_000)]) index.citedIn(referenceList(map(`References\n${s}`))!, null);
    expect(Date.now() - at).toBeLessThan(5_000);
  });
});
