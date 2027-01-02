import type { CoreSnapshot } from './client';
import { applyDelta, deltaIsEmpty, diffProjection, KEYED_COLLECTIONS, StaleDeltaError } from './projection';

function emptySnapshot(rev = 1): CoreSnapshot {
  const me = { id: 'm1', name: 'Local user', initials: 'LU', role: 'owner' as const, email: '', status: 'active' as const, devices: [] };
  return {
    rev, me, device: { id: 'd1', label: 'This computer', state: 'active', lastSeen: '2026-12-18T00:00:00Z' }, personas: [me],
    workspaces: [], members: [], projects: [], collections: [], memberships: [], works: [], tags: [], savedSearches: [], annotations: [], aiFragments: [],
    deletedPages: [], mergedPapers: [], sharedKeys: [], wikiPages: [], ideas: [], problems: [], nuggets: [], nuggetLinks: [], tables: [], ideaComparisons: [], discussions: [], sessions: [], citationsRev: 0, activity: [], audit: [], invitations: [],
    settings: {} as CoreSnapshot['settings'], sync: {} as CoreSnapshot['sync'], notices: [],
  };
}

/** Deterministic PRNG so failures reproduce. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) / 2 ** 32);
}

function item(name: string, k: string, v: number): unknown {
  if (name === 'works') return { work: { id: k, title: `t${v}` }, projectIds: [], collectionIds: [], versions: [], sync: {}, reader: null, locked: false };
  if (name === 'memberships') { const [w, p, c] = k.split('|'); return { workId: w, projectId: p, collectionId: c || null, addedBy: 'm1', addedAt: `${v}` }; }
  if (name === 'mergedPapers') return { from: k, to: `w${v}` };
  if (name === 'sharedKeys') return { key: k, workIds: [`w${v}`], same: false };
  return { id: k, value: v };
}

const keyOfItem = (name: string, x: Record<string, unknown>) =>
  name === 'works' ? (x.work as { id: string }).id : name === 'memberships' ? `${x.workId}|${x.projectId}|${x.collectionId ?? ''}` : ((x.id ?? x.from ?? x.key) as string);

function mutate(prev: CoreSnapshot, r: () => number): CoreSnapshot {
  const next: CoreSnapshot = { ...prev, rev: prev.rev + 1 };
  for (const name of KEYED_COLLECTIONS) {
    if (r() < 0.5) continue;
    let list = [...(prev[name] as unknown[])] as Record<string, unknown>[];
    const ops = Math.floor(r() * 6);
    for (let i = 0; i < ops; i++) {
      const op = r();
      const k = name === 'memberships' ? `w${Math.floor(r() * 9)}|p${Math.floor(r() * 3)}|${r() < 0.5 ? '' : 'c1'}` : `k${Math.floor(r() * 12)}`;
      const at = list.findIndex((x) => keyOfItem(name, x) === k);
      if (op < 0.35 && at < 0) list.splice(Math.floor(r() * (list.length + 1)), 0, item(name, k, Math.floor(r() * 100)) as Record<string, unknown>);
      else if (op < 0.55 && at >= 0) list.splice(at, 1);
      else if (op < 0.8 && at >= 0) list[at] = item(name, k, Math.floor(r() * 100)) as Record<string, unknown>;
      else if (list.length > 1) { const a = Math.floor(r() * list.length); const [x] = list.splice(a, 1); list.splice(Math.floor(r() * list.length), 0, x!); }
    }
    (next as unknown as Record<string, unknown>)[name] = list;
  }
  if (r() < 0.3) next.settings = { ...prev.settings, theme: r() < 0.5 ? 'dark' : 'light' } as CoreSnapshot['settings'];
  return next;
}

describe('projection deltas', () => {
  it('papers of groups appear, change and go again', () => {
    const none = emptySnapshot();
    const one = { ...none, rev: 2, groupPapers: [{ work: { id: 'gp_1' } }] as unknown as CoreSnapshot['groupPapers'] };
    const delta = diffProjection(none, one);
    expect(deltaIsEmpty(delta)).toBe(false);
    expect(applyDelta(none, delta)).toEqual(one);
    const gone = { ...none, rev: 3, groupPapers: undefined };
    expect(applyDelta(one, diffProjection(one, gone)).groupPapers).toBeUndefined();
  });

  it('carries the updater’s state, which once reached the window only when it connected (ADR 0064)', () => {
    const none = emptySnapshot();
    const update = { running: '1.0.0-rc.6', target: null, channel: 'prerelease', chosen: null, auto: false, lastCheck: '2027-01-01T10:00:00Z', lastCheckMissed: false, busy: null, offer: null, said: { kind: 'current', text: 'Newest.' }, page: 'https://example.invalid', keys: true } as const;
    const checked = { ...none, rev: 2, update };
    const delta = diffProjection(none, checked);
    expect(deltaIsEmpty(delta)).toBe(false);
    expect(applyDelta(none, delta).update).toEqual(update);
    const busy = { ...checked, rev: 3, update: { ...update, busy: 'checking' as const } };
    expect(applyDelta(checked, diffProjection(checked, busy)).update?.busy).toBe('checking');
  });

  it('reproduces the next projection exactly, order included, over random changes', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      let held = emptySnapshot();
      let truth = held;
      for (let step = 0; step < 25; step++) {
        const next = mutate(truth, r);
        const d = diffProjection(truth, next);
        held = applyDelta(held, JSON.parse(JSON.stringify(d)));
        expect(held, `seed ${seed} step ${step}`).toEqual(next);
        truth = next;
      }
    }
  });

  it('sends only what changed and no order when items are only appended or edited', () => {
    const a = emptySnapshot();
    a.tags = [{ id: 't1', name: 'x' }, { id: 't2', name: 'y' }];
    const b = { ...a, rev: 2, tags: [{ id: 't1', name: 'x' }, { id: 't2', name: 'z' }, { id: 't3', name: 'w' }] };
    const d = diffProjection(a, b);
    expect(d.collections).toEqual({ tags: { upsert: [{ id: 't2', name: 'z' }, { id: 't3', name: 'w' }], remove: [] } });
    expect(d.singles).toEqual({});
  });

  it('keeps unchanged collections identical by reference', () => {
    const a = emptySnapshot();
    a.tags = [{ id: 't1', name: 'x' }];
    const b = { ...a, rev: 2, ideas: [] };
    const out = applyDelta(a, diffProjection(a, b));
    expect(out.tags).toBe(a.tags);
    expect(deltaIsEmpty(diffProjection(a, b))).toBe(true);
  });

  it('refuses a delta for a different revision (the renderer then asks for the whole projection)', () => {
    const a = emptySnapshot(5);
    const d = diffProjection(emptySnapshot(4), { ...emptySnapshot(6) });
    expect(() => applyDelta(a, d)).toThrow(StaleDeltaError);
  });

  it('rejects duplicate keys instead of losing an item', () => {
    const a = emptySnapshot();
    const b = { ...a, rev: 2, tags: [{ id: 't1', name: 'x' }, { id: 't1', name: 'y' }] };
    expect(() => diffProjection(a, b)).toThrow(/duplicate keys in tags/);
  });
});
