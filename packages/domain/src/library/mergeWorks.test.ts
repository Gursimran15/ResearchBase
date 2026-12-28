import { isPublic, paperMode, takeStatus } from '../ai/privacy';
import type { PublicationStatus, Work } from '../types';
import { MERGE_FIELDS, mergeOpens, mergeWorks, stricterStatus, unmergeWork } from './mergeWorks';

const NOW = '2026-12-20T12:00:00.000Z';
const sure = (status: PublicationStatus) => ({ status, statusConfirmed: { status, at: NOW } });
const work = (over: Partial<Work> = {}): Work => ({
  id: 'a', workspaceId: 'ws', entryType: 'misc', title: '', authors: [], year: null, venue: '', abstract: '', citationKey: '', keyAliases: [], keySource: 'researchbase',
  status: 'unknown', tags: [], addedAt: 'x', addedBy: 'me', importedFrom: 'pdf', hasBody: false, citationCount: null, topics: [], ...over,
});
const pdf = (over: Partial<Work> = {}) => work({ id: 'pdf', title: 'A guessed title', metadataReview: 'pdf', ...over });
const bib = (over: Partial<Work> = {}) => work({
  id: 'bib', importedFrom: 'bibtex', entryType: 'inproceedings', title: 'The right title', authors: [{ given: 'Ada', family: 'Example' }], year: 2019, venue: 'NAACL',
  volume: '1', pages: '1-9', doi: '10.5555/x', arxiv: '1901.00001', url: 'https://example.org/x', abstract: 'What it says.', citationKey: 'example2019right', keySource: 'user', ...over,
});

describe('merging two records of one paper (U-01)', () => {
  it('keeps the checked details in both orders, with the key and no mark left', () => {
    for (const [keep, other] of [[pdf(), bib()], [bib(), pdf()]] as const) {
      const { work: w } = mergeWorks(keep, other, {}, NOW);
      expect(w).toMatchObject({ id: keep.id, entryType: 'inproceedings', title: 'The right title', year: 2019, venue: 'NAACL', citationKey: 'example2019right', keySource: 'user' });
      expect(w.metadataReview).toBeUndefined();
    }
  });

  it('fills every single empty field from the other record, in both orders', () => {
    const full = bib();
    for (const f of MERGE_FIELDS) {
      const gap = { ...full, id: 'gap', [f]: work()[f] } as Work;
      expect([f, mergeWorks(gap, full, {}, NOW).work[f]]).toEqual([f, full[f]]);
      expect([f, mergeWorks(full, gap, {}, NOW).work[f]]).toEqual([f, full[f]]);
    }
  });

  it('keeps the mark while the authors are still a guess', () => {
    const { work: w, from } = mergeWorks(pdf({ authors: [{ given: 'G', family: 'Uess' }] }), bib({ authors: [] }), {}, NOW);
    expect(w).toMatchObject({ title: 'The right title', authors: [{ family: 'Uess' }], metadataReview: 'pdf' });
    expect(from).toMatchObject({ title: 'other', authors: 'keep' });
  });

  it('takes what the person chose, also an empty value', () => {
    const { work: w } = mergeWorks(bib(), pdf(), { title: 'other', doi: 'other', year: 'other' }, NOW);
    expect(w).toMatchObject({ title: 'A guessed title', year: null, metadataReview: 'pdf' });
    expect('doi' in w).toBe(false);
  });

  it('a provisional key gives way to a real one, and both go on meaning the paper', () => {
    const { work: w } = mergeWorks(pdf({ citationKey: 'anonguessed', keyAliases: ['older'] }), bib({ keyAliases: ['zot1'] }), {}, NOW);
    expect(w.citationKey).toBe('example2019right');
    expect([...w.keyAliases].sort()).toEqual(['anonguessed', 'older', 'zot1']);
  });
});

describe('what may leave the computer after a merge (U-36)', () => {
  const ALL: PublicationStatus[] = ['published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown'];

  it('a paper that is not public stays so in both directions, confirmed or not, whatever the other record says', () => {
    for (const held of ['unpublished', 'under-review'] as const) {
      for (const status of ALL.filter((s) => s !== 'unpublished' && s !== 'under-review')) {
        for (const confirmed of [false, true]) {
          const [mine, theirs] = [pdf({ status: held }), bib(confirmed ? sure(status) : { status })];
          for (const [k, o] of [[mine, theirs], [theirs, mine]] as const) {
            const { work: w } = mergeWorks(k, o, {}, NOW);
            expect([status, w.status, paperMode(w)]).toEqual([status, held, 'local-only']);
          }
        }
      }
    }
  });

  it('no merge by the rules opens what the stricter status kept here', () => {
    for (const a of ALL) for (const b of ALL) for (const ca of [false, true]) for (const cb of [false, true]) {
      const [x, y] = [pdf(ca ? sure(a) : { status: a }), bib(cb ? sure(b) : { status: b })];
      const { work: w } = mergeWorks(x, y, {}, NOW);
      if (paperMode(w) !== 'local-only') {
        // Only where a person confirmed a public status, and the other record does not say less.
        expect([a, b].some((s) => s === 'unknown' || s === 'unpublished' || s === 'under-review')).toBe(false);
        expect(w.statusConfirmed).toEqual({ status: w.status, at: NOW });
      }
    }
  });

  it('the stricter AI rule stays in both directions', () => {
    const open = sure('published');
    for (const [a, b, want] of [['disabled', undefined, 'disabled'], ['lab-only', 'cloud-allowed', 'lab-only'], ['cloud-confirm', undefined, 'cloud-confirm'], [undefined, undefined, undefined]] as const) {
      const [x, y] = [pdf({ ...open, ...(a ? { aiPolicy: a } : {}) }), bib({ ...open, ...(b ? { aiPolicy: b } : {}) })];
      expect(mergeWorks(x, y, {}, NOW).work.aiPolicy).toBe(want);
      expect(mergeWorks(y, x, {}, NOW).work.aiPolicy).toBe(want);
    }
    // A rule that opened one unpublished record does not open the other, which had none.
    const { work: w } = mergeWorks(pdf({ status: 'unpublished', aiPolicy: 'cloud-allowed' }), bib({ status: 'unpublished' }), {}, NOW);
    expect(paperMode(w)).toBe('local-only');
  });

  it('only the person’s own choice takes the less strict status, and it counts as confirmed then', () => {
    const [mine, theirs] = [pdf({ status: 'unpublished' }), bib({ status: 'published' })];
    expect(stricterStatus(mine, theirs)).toBe('keep');
    const { work: w } = mergeWorks(mine, theirs, { status: 'other' }, NOW);
    expect(w).toMatchObject(sure('published'));
    expect(mergeOpens(mine, theirs, w)).toBe(true);
    expect(mergeOpens(mine, theirs, mergeWorks(mine, theirs, {}, NOW).work)).toBe(false);
    // To choose what the rules give anyway confirms nothing.
    expect(mergeWorks(mine, theirs, { status: 'keep' }, NOW).work.statusConfirmed).toBeUndefined();
  });
});

describe('undoing a merge', () => {
  it('gives the kept record back exactly, in both directions', () => {
    for (const [keep, other] of [[pdf({ tags: ['t1'] }), bib({ tags: ['t1', 't2'], aiPolicy: 'disabled' })], [bib({ status: 'published' }), pdf({ status: 'unpublished' })]] as const) {
      const { work: after } = mergeWorks(keep, other, {}, NOW);
      expect(unmergeWork(after, keep, after)).toEqual(keep);
    }
  });

  it('keeps what was changed since', () => {
    const keep = pdf({ tags: ['t1'] });
    const { work: after } = mergeWorks(keep, bib({ tags: ['t2'] }), {}, NOW);
    const back = unmergeWork({ ...after, venue: 'Corrected by hand', tags: [...after.tags, 't3'] }, keep, after);
    expect(back).toEqual({ ...keep, venue: 'Corrected by hand', tags: ['t1', 't3'] });
  });
});

describe('the status and the word on it are one thing (M51-10)', () => {
  const at = (n: number) => `2026-12-20T0${n}:00:00.000Z`;
  const base = { id: 'a', workspaceId: 'w', entryType: 'article', title: 'T', authors: [], year: null, venue: '', abstract: '', citationKey: 'k', keyAliases: [], keySource: 'user', status: 'unknown', tags: [], addedAt: at(1), addedBy: 'u', importedFrom: 'pdf', hasBody: false, citationCount: null, topics: [] } as Work;
  const other: Work = { ...base, id: 'b', citationKey: 'l', status: 'published' };

  it('undoing a merge takes both back, or leaves both where the person spoke since', () => {
    const { work: after } = mergeWorks(base, other, { status: 'other' }, at(2));
    expect(after).toMatchObject({ status: 'published', statusConfirmed: { status: 'published' } });
    const back = unmergeWork(after, base, after);
    expect([back.status, back.statusConfirmed]).toEqual(['unknown', undefined]);
    const since = unmergeWork({ ...after, statusConfirmed: { status: 'published', at: at(3) } }, base, after);
    expect([since.status, since.statusConfirmed]).toEqual(['published', { status: 'published', at: at(3) }]);
  });

  it('a source that names the status of an old confirmation does not revive it', () => {
    const w: Work = { ...base, statusConfirmed: { status: 'published', at: at(1) } };
    takeStatus(w, 'published');
    expect([w.status, isPublic(w)]).toEqual(['published', false]);
  });
});
