import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { folderTree, records, recordKey, type RecordState } from './state';
import type { Op, Pack } from './types';
import { shuffle } from './testing/arbitraries';

/**
 * B-6 (ADR 0062 §6.1): the merge of records and the folder tree, over generated operation graphs. The expectations are
 * computed here by a different method from `state.ts` (a search back from each operation, not a marking pass), so a
 * fault common to both is unlikely.
 */
const RUNS = { seed: 20261229, numRuns: 300 };
const SCOPES = ['group', 'p1'];
const RECORDS = ['a', 'b', 'c'];

interface Drawn { packs: Pack[]; setAside: Set<string> }
/** Packs of operations, each replacing earlier operations of any record and scope (cross-record replacements are ignored). */
const graph: fc.Arbitrary<Drawn> = fc.array(fc.record({
  scope: fc.nat(1),
  setAside: fc.nat(4).map((n) => n === 0),
  ops: fc.array(fc.record({ record: fc.nat(2), deleted: fc.nat(3).map((n) => n === 0), replaces: fc.array(fc.nat(), { maxLength: 3 }), body: fc.nat(9) }), { minLength: 1, maxLength: 3 }),
}), { minLength: 1, maxLength: 14 }).map((drawn) => {
  const earlier: string[] = [];
  const packs: Pack[] = [];
  const setAside = new Set<string>();
  drawn.forEach((d, n) => {
    const id = `p${n}`;
    const ops: Op[] = d.ops.map((o) => ({ record: RECORDS[o.record]!, body: { v: o.body }, ...(o.deleted ? { deleted: true } : {}), replaces: earlier.length ? [...new Set(o.replaces.map((r) => earlier[r % earlier.length]!))] : [] }));
    packs.push({ id, device: 'd', scope: SCOPES[d.scope]!, epoch: 'e', prev: null, under: 'u', ops });
    ops.forEach((_, i) => earlier.push(`${id}:${i}`));
    if (d.setAside) setAside.add(id);
  });
  return { packs, setAside };
});
const split = ({ packs, setAside }: Drawn) => [packs.filter((p) => !setAside.has(p.id)), packs.filter((p) => setAside.has(p.id))] as const;

/** The reference: an operation is replaced if some valid operation of its record reaches it through `replaces`, passing only through set-aside operations of that record. */
function reference({ packs, setAside }: Drawn) {
  const ops = new Map<string, { key: string; op: Op; valid: boolean }>();
  for (const p of packs) p.ops.forEach((op, i) => ops.set(`${p.id}:${i}`, { key: recordKey(p.scope, op.record), op, valid: !setAside.has(p.id) }));
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(ops.get(from)!.op.replaces ?? [])];
    while (stack.length) {
      const r = stack.pop()!;
      if (seen.has(r)) continue;
      seen.add(r);
      const t = ops.get(r);
      if (!t || t.key !== ops.get(from)!.key) continue;
      if (r === to) return true;
      if (!t.valid) stack.push(...(t.op.replaces ?? []));
    }
    return false;
  };
  const heads = new Map<string, string[]>();
  for (const [id, o] of ops) {
    if (!o.valid) continue;
    if ([...ops].some(([other, x]) => x.valid && x.key === o.key && reaches(other, id))) continue;
    heads.set(o.key, [...(heads.get(o.key) ?? []), id].sort());
  }
  return { ops, heads };
}

describe('B-6: records', () => {
  it('the same state for the same set of packs, in any order, with duplicates', async () => {
    await fc.assert(fc.property(graph, fc.nat(), (g, seed) => {
      const [valid, aside] = split(g);
      expect(records(shuffle([...valid, ...valid.slice(0, seed % 3)], seed), shuffle(aside, seed + 1))).toEqual(records(valid, aside));
    }), RUNS);
  });

  it('heads are exactly the valid operations no other valid operation of the record replaces, set-aside ones passed through', async () => {
    let conflicts = 0;
    await fc.assert(fc.property(graph, (g) => {
      const [valid, aside] = split(g);
      const got = records(valid, aside);
      const want = reference(g).heads;
      expect(new Map([...got].map(([k, r]) => [k, [...r.heads]]))).toEqual(new Map([...want].sort(([a], [b]) => (a < b ? -1 : 1))));
      conflicts += [...got.values()].filter((r) => r.heads.length > 1).length;
    }), RUNS);
    expect(conflicts).toBeGreaterThan(RUNS.numRuns / 4);
  });

  it('no record spans two scopes, and an operation never replaces one of another record (R6-2-05)', async () => {
    await fc.assert(fc.property(graph, (g) => {
      const [valid, aside] = split(g);
      const { ops } = reference(g);
      for (const [key, r] of records(valid, aside)) for (const h of r.heads) expect(ops.get(h)!.key).toBe(key);
    }), RUNS);
  });

  it('a deletion concurrent with an edit shows the edit; the shown head is the lowest head that is not a deletion, else the lowest', async () => {
    let concurrent = 0;
    await fc.assert(fc.property(graph, (g) => {
      const [valid, aside] = split(g);
      const { ops } = reference(g);
      for (const r of records(valid, aside).values()) {
        const kept = r.heads.filter((h) => ops.get(h)!.op.deleted !== true);
        expect(r.shown.op).toBe((kept.length ? kept : r.heads)[0]);
        expect(r.shown.deleted).toBe(kept.length === 0);
        if (kept.length && kept.length < r.heads.length) concurrent += 1;
      }
    }), RUNS);
    expect(concurrent).toBeGreaterThan(10);
  });
});

/** Folder records as a replica shows them: parents among a few ids, some deleted, some not folders. */
const folders: fc.Arbitrary<Map<string, RecordState>> = fc.array(fc.record({
  scope: fc.nat(1), id: fc.nat(7), parent: fc.option(fc.nat(8), { nil: null }), deleted: fc.nat(6).map((n) => n === 0), folder: fc.nat(8).map((n) => n !== 0),
}), { maxLength: 12 }).map((xs) => {
  const m = new Map<string, RecordState>();
  for (const x of xs) {
    const body = x.folder ? { folder: true, parent: x.parent === null ? null : `f${x.parent}` } : { note: true };
    m.set(recordKey(SCOPES[x.scope]!, `f${x.id}`), { shown: { op: 'o', body, deleted: x.deleted }, heads: ['o'] });
  }
  return m;
});

describe('B-6: folders', () => {
  it('every folder is reachable from its scope’s top, with no cycle; each cycle is broken at its highest key; other parents kept', async () => {
    let cycles = 0;
    await fc.assert(fc.property(folders, (state) => {
      const tree = folderTree(state);
      const isFolder = (k: string) => { const r = state.get(k); return r !== undefined && !r.shown.deleted && (r.shown.body as { folder?: boolean }).folder === true; };
      expect([...tree.keys()].sort()).toEqual([...state.keys()].filter(isFolder).sort());
      for (const [key, place] of tree) {
        // Reachable: following the shown parents ends at the top within as many steps as there are folders.
        let cur: string | null = key;
        for (let i = 0; i <= tree.size && cur !== null; i++) cur = tree.get(cur)!.parent;
        expect(cur, key).toBeNull();
        const scope = key.slice(0, key.indexOf('/'));
        const named = place.named === null ? null : recordKey(scope, place.named);
        if (named !== null && !isFolder(named)) expect(place.missingParent && place.parent === null).toBe(true);
        if (place.breaksCycle) {
          cycles += 1;
          // On the cycle of the named parents, and its highest key.
          const cycle: string[] = [key];
          let next = named;
          while (next !== null && next !== key && cycle.length <= tree.size) { cycle.push(next); const p = tree.get(next)!.named; next = p === null ? null : recordKey(scope, p); }
          expect(next).toBe(key);
          expect(cycle.every((k) => k <= key)).toBe(true);
        } else if (named !== null && isFolder(named)) expect(place.parent).toBe(named);
      }
    }), RUNS);
    expect(cycles).toBeGreaterThan(20);
  });

  it('whatever order the records arrive in', async () => {
    await fc.assert(fc.property(folders, fc.nat(), (state, seed) => {
      const tree = folderTree(state);
      const again = folderTree(new Map(shuffle([...state], seed)));
      expect(new Map([...again].sort(([a], [b]) => (a < b ? -1 : 1)))).toEqual(new Map([...tree].sort(([a], [b]) => (a < b ? -1 : 1))));
    }), RUNS);
  });
});
