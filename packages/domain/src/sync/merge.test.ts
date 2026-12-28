import { canonical, mergeFields, sameValue } from './merge';

describe('field-level three-way merge (SYNC_PROTOCOL "Conflicts")', () => {
  const base = { title: 'Consensus', year: 2023, venue: 'J. Synth.', authors: [{ given: 'Ana', family: 'Ruiz' }], doi: '10.1/x' };

  it('takes each side\u2019s change of a different field, and pushes only when ours adds something', () => {
    const r = mergeFields(base, { ...base, title: 'Consensus under partition' }, { ...base, year: 2024 });
    expect(r.merged).toEqual({ ...base, title: 'Consensus under partition', year: 2024 });
    expect(r.conflicts).toEqual([]);
    expect(r.changed).toBe(true);
    // Their change alone: nothing to push.
    expect(mergeFields(base, base, { ...base, year: 2024 })).toEqual({ merged: { ...base, year: 2024 }, conflicts: [], changed: false });
  });

  it('accepts the same change made on both sides', () => {
    const r = mergeFields(base, { ...base, year: 2024 }, { ...base, year: 2024 });
    expect(r).toEqual({ merged: { ...base, year: 2024 }, conflicts: [], changed: false });
  });

  it('keeps the server\u2019s value of a field changed on both sides, with ours as a conflict copy', () => {
    const r = mergeFields(base, { ...base, title: 'Mine', venue: 'Mine venue' }, { ...base, title: 'Theirs' });
    expect(r.merged.title).toBe('Theirs');
    expect(r.merged.venue).toBe('Mine venue');
    expect(r.conflicts).toEqual([{ field: 'title', base: 'Consensus', mine: 'Mine', theirs: 'Theirs' }]);
    expect(r.changed).toBe(true);
  });

  it('treats an added or removed field like any change, and compares structures by content', () => {
    const { doi: _doi, ...withoutDoi } = base;
    // We removed the DOI; they changed the authors: both apply.
    const r = mergeFields(base, withoutDoi, { ...base, authors: [{ family: 'Ruiz', given: 'Ana' }, { given: 'Wei', family: 'Li' }] });
    expect(r.merged).not.toHaveProperty('doi');
    expect(r.merged.authors).toHaveLength(2);
    expect(r.conflicts).toEqual([]);
    // Removed on one side, changed on the other: a conflict, the server's value kept.
    const c = mergeFields(base, withoutDoi, { ...base, doi: '10.1/y' });
    expect(c.merged.doi).toBe('10.1/y');
    expect(c.conflicts).toEqual([{ field: 'doi', base: '10.1/x', mine: undefined, theirs: '10.1/y' }]);
    // Key order inside an object does not make a change.
    expect(mergeFields(base, { ...base, authors: [{ family: 'Ruiz', given: 'Ana' }] }, base).changed).toBe(false);
  });

  it('merges fields named like inherited properties as plain fields (review M20-11)', () => {
    // `valueOf` removed on our side: it is removed, never replaced by the inherited function.
    const r = mergeFields({ valueOf: 'x', title: 'A' }, { title: 'A' }, { valueOf: 'x', title: 'A' });
    expect(Object.keys(r.merged)).toEqual(['title']);
    expect(r.changed).toBe(true);
    expect(r.merged.valueOf).toBeUndefined();
    // A field named `toString` added on one side only is taken, as a string.
    expect(mergeFields({}, {}, { toString: 'kept' }).merged.toString).toBe('kept');
    // `__proto__` from JSON is a field: it is merged, and the result's prototype stays empty.
    const theirs = JSON.parse('{"__proto__": {"polluted": true}, "title": "B"}') as Record<string, unknown>;
    const merged = mergeFields({ title: 'A' }, { title: 'A' }, theirs).merged;
    expect(Object.getPrototypeOf(merged)).toBeNull();
    expect(Object.hasOwn(merged, '__proto__')).toBe(true);
    expect((merged as { polluted?: unknown }).polluted).toBeUndefined();
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect(JSON.parse(JSON.stringify(merged))).toEqual(JSON.parse('{"__proto__": {"polluted": true}, "title": "B"}'));
  });

  it('compares canonically', () => {
    expect(canonical({ b: 1, a: [1, { d: null, c: undefined }] })).toBe('{"a":[1,{"d":null}],"b":1}');
    expect(sameValue([1, 2], [2, 1])).toBe(false);
    expect(sameValue(undefined, null)).toBe(false);
    expect(sameValue({ a: undefined }, {})).toBe(true);
  });
});
