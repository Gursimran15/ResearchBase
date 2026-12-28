import { planErasure, type ErasureInput } from './erasure';

const part = (id: string, type: string, workId: string | null) => ({ id, type, workId });
const input = (over: Partial<ErasureInput> = {}): ErasureInput => ({ ids: [], trashed: new Set(), parts: [], versions: [], merges: [], links: [], ...over });

describe('what deleting for good takes along (U-14)', () => {
  it('only papers in Trash, each once, with everything that hangs on them', () => {
    const e = planErasure(input({
      ids: ['a', 'a', 'live'], trashed: new Set(['a', 'b']),
      parts: [part('n1', 'note', 'a'), part('r1', 'reader', 'a'), part('n2', 'note', 'b'), part('n3', 'note', 'live'), part('p', 'problem', null)],
      versions: [{ id: 'v1', workId: 'a', fileHash: 'h1' }],
    }));
    expect(e).toEqual({ works: ['a'], records: ['a', 'n1', 'r1', 'v1'], files: ['h1'], notes: 1, nuggets: 0, problems: 0, versions: 1, merged: [], along: [] });
  });

  it('counts nuggets and open problems by name, and links that other papers make to it (M51-06)', () => {
    const e = planErasure(input({
      ids: ['a'], trashed: new Set(['a']), parts: [part('n', 'nugget', 'a'), part('p', 'problem', 'a'), part('l1', 'nugget-link', 'a')],
      links: [{ id: 'l1', workId: 'a', targetId: 'b' }, { id: 'l2', workId: 'b', targetId: 'a' }, { id: 'l3', workId: 'b', targetId: 'c' }],
    }));
    expect(e).toMatchObject({ notes: 2, nuggets: 1, problems: 1 });
    expect(e.records.sort()).toEqual(['a', 'l1', 'l2', 'n', 'p']);
  });

  it('keeps a file that another paper uses, also one in Trash that stays', () => {
    const versions = [{ id: 'v1', workId: 'a', fileHash: 'same' }, { id: 'v2', workId: 'b', fileHash: 'same' }, { id: 'v3', workId: 'a', fileHash: 'own' }];
    expect(planErasure(input({ ids: ['a'], trashed: new Set(['a', 'b']), versions })).files).toEqual(['own']);
    expect(planErasure(input({ ids: ['a', 'b'], trashed: new Set(['a', 'b']), versions })).files).toEqual(['same', 'own']);
  });

  it('says of which papers the merge cannot be undone any more, and takes along what was merged into a paper that goes', () => {
    const merges = [{ id: 'm1', keepId: 'live', mergeId: 'a' }, { id: 'm2', keepId: 'b', mergeId: 'c' }, { id: 'm3', keepId: 'c', mergeId: 'd' }];
    const trashed = new Set(['a', 'b', 'c', 'd']);
    expect(planErasure(input({ ids: ['a'], trashed, merges }))).toMatchObject({ works: ['a'], records: ['a', 'm1'], merged: ['a'], along: [] });
    // Their files went to the kept paper: alone in Trash they could only come back empty.
    expect(planErasure(input({ ids: ['b'], trashed, merges }))).toMatchObject({ works: ['b', 'c', 'd'], records: ['b', 'c', 'd', 'm2', 'm3'], merged: [], along: ['c', 'd'] });
  });
});
