import type { AiFragment, Annotation, OwnKind } from '../types';
import { colourOf, fillContrast, filterOf, isOfKind, KIND_COLOURS, KIND_NAME, kindColours, kindNameOf, KINDS, markStamp, newMark, ownKindsProblem, patchedMark, restoringPatch, stepMark, tidyKind } from './marks';

const method: OwnKind = { id: 'k1', name: 'Method', colour: '#112233', sign: 'M' };

describe('kinds of one’s own (U-25)', () => {
  it('accepts a kind with name, colour and sign, and says what is wrong with another', () => {
    expect(ownKindsProblem([method])).toBeNull();
    expect(ownKindsProblem([{ ...method, sign: '' }])).toBeNull();
    expect(ownKindsProblem([{ ...method, name: ' ' }])).toMatch(/name/);
    expect(ownKindsProblem([{ ...method, name: 'claim' }])).toMatch(/already/);
    expect(ownKindsProblem([method, { ...method, id: 'k2', name: 'METHOD ' }])).toMatch(/already/);
    expect(ownKindsProblem([method, { ...method, name: 'Other' }])).toMatch(/same/);
    expect(ownKindsProblem([{ ...method, colour: 'red' }])).toMatch(/colour/);
    expect(ownKindsProblem([{ ...method, sign: 'abc' }])).toMatch(/sign/);
    expect(ownKindsProblem(Array.from({ length: 21 }, (_, i) => ({ ...method, id: `k${i}`, name: `n${i}` })))).toMatch(/At most/);
  });
  it('tidies names, colours and signs', () => {
    expect(tidyKind({ id: 'a', name: '  To   read ', colour: '#AABBCC', sign: ' ! ' })).toEqual({ id: 'a', name: 'To read', colour: '#aabbcc', sign: '!' });
  });
  it('a mark follows a new name and colour of its kind, and keeps the old ones once the kind is gone', () => {
    const a = { category: 'note' as const, own: method };
    expect(kindNameOf(a, [{ ...method, name: 'Procedure' }])).toBe('Procedure');
    expect(colourOf(a, [{ ...method, colour: '#445566' }])).toBe('#445566');
    expect(kindNameOf(a, [])).toBe('Method');
    expect(colourOf(a, [])).toBe('#112233');
    expect(colourOf({ ...a, colour: '#000000' }, [])).toBe('#000000');
    expect(kindNameOf({ category: 'claim' })).toBe('Claim');
    expect(colourOf({ category: 'claim' }, [])).toBeUndefined();
  });
  it('a mark of one’s own kind is not listed among the notes', () => {
    expect(filterOf({ category: 'note', own: method })).toBe('own:k1');
    expect(isOfKind({ category: 'note', own: method }, 'note')).toBe(false);
    expect(isOfKind({ category: 'note' }, 'note')).toBe(true);
    expect(isOfKind({ category: 'claim' }, 'all')).toBe(true);
  });
});

it('steps through marks in their order and goes round', () => {
  expect(stepMark([], null, 1)).toBeNull();
  expect(stepMark(['a', 'b', 'c'], null, 1)).toBe('a');
  expect(stepMark(['a', 'b', 'c'], null, -1)).toBe('c');
  expect(stepMark(['a', 'b', 'c'], 'c', 1)).toBe('a');
  expect(stepMark(['a', 'b', 'c'], 'a', -1)).toBe('c');
  expect(stepMark(['a', 'b'], 'gone', 1)).toBe('a');
});

describe('making and changing a mark', () => {
  const anchor = { versionId: 'v', pieceId: 'page-1', quote: 'words', prefix: '', suffix: '', start: 0, end: 5, page: 1 };
  const region = { versionId: 'v', pieceId: 'page-1', figureId: 'page-1-b', page: 1, rect: { x: 0, y: 0, w: 1, h: 1 } };
  const made = { id: 'a', authorId: 'me', createdAt: 'now', audience: { kind: 'private' as const } };
  const input = { workId: 'w', anchor, category: 'claim' as const, body: '', audience: { kind: 'private' as const } };
  it('says where a kept proposal came from, from the stored answer', () => {
    const f = { id: 'f', model: 'model-1', createdAt: 'then' } as AiFragment;
    expect(newMark({ ...input, proposal: 'f' }, f, made).fromAi).toEqual({ id: 'f', model: 'model-1', at: 'then' });
    expect(newMark(input, null, made)).toEqual({ ...made, workId: 'w', anchor, category: 'claim', body: '', replies: [] });
  });
  it('a line belongs to words, and a label to a part of a page', () => {
    expect(newMark({ ...input, underline: true, part: 'figure' }, null, made)).toMatchObject({ underline: true });
    expect(newMark({ ...input, underline: true, part: 'figure' }, null, made).part).toBeUndefined();
    const r = newMark({ ...input, anchor: region, underline: true, part: 'figure' }, null, made);
    expect([r.underline, r.part]).toEqual([undefined, 'figure']);
  });
  it('changes kind, colour and line, and nothing else', () => {
    const a: Annotation = newMark({ ...input, colour: '#111111' }, null, made);
    expect(patchedMark(a, { own: method })).toMatchObject({ category: 'note', own: method });
    expect(patchedMark(a, { own: method }).colour).toBeUndefined();
    expect(patchedMark(patchedMark(a, { own: method }), { category: 'evidence' })).toEqual({ ...a, category: 'evidence', colour: undefined });
    expect(patchedMark(a, { underline: true, colour: null })).toMatchObject({ underline: true, anchor, category: 'claim' });
    expect(patchedMark(patchedMark(a, { underline: true }), { underline: false })).toEqual(a);
    expect(patchedMark(a, { part: 'table' }).part).toBeUndefined();
    // Words of the patch that it does not know are not taken over.
    expect(patchedMark(a, { authorId: 'x', fromAi: { id: 'f' } } as never)).toEqual(a);
  });
  it('a mark from Zotero keeps the colour it has there when its kind is changed', () => {
    const a = { ...newMark({ ...input, colour: '#111111' }, null, made), from: { key: 'K' } } as unknown as Annotation;
    expect(patchedMark(a, { category: 'evidence' }).colour).toBe('#111111');
  });
});

describe('the colours of the kinds (Run 4 W6)', () => {
  it('the plain highlight is first and yellow; Claim is no longer blue', () => {
    expect(KINDS[0]).toBe('highlight');
    expect(KIND_NAME.highlight).toBe('Highlight');
    expect(KIND_COLOURS.claim).not.toBe('#2f6fd6');
  });
  it('colours of an older version are brought up to date; a colour the reader chose is kept; a missing kind is filled in', () => {
    const old = { question: '#d64545', claim: '#2f6fd6', evidence: '#123456', assumption: '#d4a017', note: '#8a8f98' };
    expect(kindColours(old)).toEqual({ ...KIND_COLOURS, evidence: '#123456' });
    expect(kindColours(undefined)).toEqual(KIND_COLOURS);
    expect(kindColours({ claim: 'red', note: '#ABCDEF' })).toEqual({ ...KIND_COLOURS, note: '#abcdef' });
  });
  it('measures how a fill stands out from the page', () => {
    expect(fillContrast('#000000', 1)).toBeCloseTo(21, 0);
    expect(fillContrast('#ffffff', 1)).toBeCloseTo(1, 5);
    expect(fillContrast('#ffc800', 0.65)).toBeGreaterThan(1.3);
    expect(fillContrast('#ffc800', 0.2)).toBeLessThan(1.3);
    expect(fillContrast('#ffffff', 0.3, '#1f2226')).toBeGreaterThan(1.3);
  });
});

describe('a mark’s stamp, and the patch that gives it back (Run 5 M2, REQ-RDR-13)', () => {
  const own: OwnKind = { id: 'k1', name: 'Method', colour: '#123456', sign: 'M' };
  const text = { versionId: 'v', pieceId: 'p', quote: 'q', prefix: '', suffix: '', start: 0, end: 1, page: 1 };
  const rect = { versionId: 'v', page: 1, rect: { x: 0, y: 0, w: 0.5, h: 0.5 } };
  const base = (extra: Partial<Annotation>): Annotation => ({ id: 'a', workId: 'w', authorId: 'me', anchor: text, category: 'highlight', body: '', audience: { kind: 'private' }, createdAt: '2026-12-27T00:00:00.000Z', replies: [], ...extra }) as Annotation;
  const marks: Annotation[] = [
    base({}), base({ body: 'why?', category: 'question' }), base({ category: 'note', own }), base({ colour: '#abcdef' }), base({ underline: true }),
    base({ anchor: rect as unknown as Annotation['anchor'], part: 'figure' }), base({ anchor: rect as unknown as Annotation['anchor'] }),
    base({ from: { key: 'Z1' } as unknown as Annotation['from'], colour: '#ff0000', category: 'claim' }),
  ];
  const patches = [{ body: 'new words' }, { category: 'evidence' as const }, { own }, { own: null, category: 'claim' as const }, { colour: '#00ff00' }, { colour: null }, { underline: true }, { underline: false }, { part: 'table' as const }, { part: null }, { category: 'assumption' as const, colour: '#111111', body: 'x' }];
  it('any change of any mark is undone exactly by the restoring patch', () => {
    for (const a of marks) for (const p of patches) {
      const changed = patchedMark(a, p);
      const back = patchedMark(changed, restoringPatch(a));
      expect(markStamp(back), JSON.stringify([a, p])).toBe(markStamp(a));
      expect(back).toEqual(a);
    }
  });
  it('the stamp changes with every field a person can change, and not with where the mark stands or its replies', () => {
    const a = base({});
    for (const p of patches) { const b = patchedMark(a, p); if (JSON.stringify(b) !== JSON.stringify(a)) expect(markStamp(b)).not.toBe(markStamp(a)); }
    expect(markStamp({ ...a, audience: { kind: 'project', projectId: 'p' } as Annotation['audience'] })).not.toBe(markStamp(a));
    const elsewhere: Annotation = { ...a, replies: [{ id: 'r' } as never], anchor: { ...text, page: 2 } };
    expect(markStamp(elsewhere)).toBe(markStamp(a));
  });
  it('a new mark’s stamp can be known before the core answers', () => {
    const input = { workId: 'w', anchor: text, category: 'note' as const, own: { ...own, name: '  Method  ', colour: '#ABCDEF' }, body: 'b', audience: { kind: 'private' as const } };
    const made = newMark(input, null, { id: 'x', authorId: 'me', createdAt: 'now', audience: { kind: 'private' } });
    expect(markStamp(made)).toBe(markStamp(base({ category: 'note', own: tidyKind(input.own), body: 'b' })));
  });
});
