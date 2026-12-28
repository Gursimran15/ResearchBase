import type { AiFragment, NuggetLink } from '../types';
import { madeLinks, MOST_SIMILAR, proposedLinks, sharedReferences as steps } from './links';

/** All of its steps at once. */
const sharedReferences = (...a: Parameters<typeof steps>) => { const g = steps(...a); for (;;) { const r = g.next(); if (r.done) return r.value; } };
const cites = (...xs: string[]) => xs.flatMap((x) => [...x.slice(2)].map((to) => ({ from: x[0]!, to })));
const link = (o: object) => ({ workId: 'a', target: { kind: 'work', id: 'b' }, relation: 'extends', ...o }) as unknown as NuggetLink;
const proposal = (o: object, meta: object = {}) => ({ kind: 'link', workId: 'a', ...o, meta: { targetKind: 'work', targetId: 'b', relation: 'agrees', ...meta } }) as unknown as AiFragment;

describe('what is known between papers (REQ-GRF-07)', () => {
  it('papers with at least three references in common are similar, said with the number, the most alike first', () => {
    const r = sharedReferences(cites('p:123', 'q:1234', 'r:234', 's:12', 'q:1'));
    expect(r.map((e) => [e.from, e.to, e.score, e.label])).toEqual([['p', 'q', 3, '3 references in common'], ['q', 'r', 3, '3 references in common']]);
    expect(r[0]).toMatchObject({ id: 'similar:p:q', kind: 'similar', evidence: 'computed' });
    expect(sharedReferences(cites('p:1234', 'q:1234', 'a:123', 'b:123')).map((e) => e.id).slice(0, 2)).toEqual(['similar:p:q', 'similar:a:b']);
    expect(sharedReferences([])).toEqual([]);
  });

  it('can be asked for what is like some papers only', () => {
    const c = cites('p:123', 'q:123', 'r:123');
    expect(sharedReferences(c, new Set(['q'])).map((e) => e.id)).toEqual(['similar:p:q', 'similar:q:r']);
    expect(sharedReferences(c)).toHaveLength(3);
  });

  it('what hundreds cite brings no two together, but counts for two that share something rarer', () => {
    const all = Array.from({ length: 2_000 }, (_, i) => ['A', 'B', 'C'].map((to) => ({ from: `n${String(i).padStart(4, '0')}`, to }))).flat();
    expect(sharedReferences(all)).toEqual([]);
    expect(sharedReferences([...all, { from: 'n0001', to: 'rare' }, { from: 'n0009', to: 'rare' }]).map((e) => [e.from, e.to, e.score])).toEqual([['n0001', 'n0009', 4]]);
  });

  it('gives no more of them than can be looked at', () => {
    const many = Array.from({ length: 80 }, (_, i) => cites(`${String.fromCharCode(200 + i)}:123`)).flat();
    expect(sharedReferences(many)).toHaveLength(MOST_SIMILAR);
  });

  it('links of the reader stand once for each relation, with how many; a link to a project is none between papers', () => {
    expect(madeLinks([link({}), link({}), link({ relation: 'contradicts' }), link({ target: { kind: 'project', id: 'p' } })])).toEqual([
      { id: 'researcher:a:b:extends', from: 'a', to: 'b', kind: 'researcher', source: 'you', evidence: 'human', label: 'extends (2)' },
      { id: 'researcher:a:b:contradicts', from: 'a', to: 'b', kind: 'researcher', source: 'you', evidence: 'human', label: 'contradicts' },
    ]);
  });

  it('a proposal of a model is pending until it is decided, and then no proposal', () => {
    expect(proposedLinks([proposal({}), proposal({ decision: 'accepted' }), proposal({ decision: 'rejected' }), proposal({}, { targetKind: 'project' }), proposal({ kind: 'nugget' })])).toEqual([
      { id: 'ai-suggested:a:b:agrees', from: 'a', to: 'b', kind: 'ai-suggested', source: 'a model', evidence: 'pending', label: 'agrees' },
    ]);
  });
});
