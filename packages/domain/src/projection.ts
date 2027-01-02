import type { CoreSnapshot } from './client';
import type { Id } from './types';

/**
 * Entity-level deltas of the renderer's read model (D-51, ADR 0009). The core computes `diffProjection(previous,
 * next)` after each command and sends it over the brokered port; the renderer applies it with `applyDelta`. The
 * invariant, tested for every collection: applyDelta(a, diffProjection(a, b)) deep-equals b, including order.
 */

type Keyed = {
  [K in keyof CoreSnapshot]-?: CoreSnapshot[K] extends readonly (infer T)[] ? (T extends object ? K : never) : never;
}[keyof CoreSnapshot];

const keyOf: { [K in Keyed]: (item: CoreSnapshot[K][number]) => string } = {
  personas: (m) => m.id,
  workspaces: (w) => w.id,
  members: (m) => m.id,
  projects: (p) => p.id,
  collections: (c) => c.id,
  memberships: (m) => `${m.workId}|${m.projectId}|${m.collectionId ?? ''}`,
  works: (w) => w.work.id,
  tags: (t) => t.id,
  savedSearches: (s) => s.id,
  annotations: (a) => a.id,
  aiFragments: (f) => f.id,
  wikiPages: (p) => p.id,
  deletedPages: (p) => p.id,
  mergedPapers: (m) => m.from,
  sharedKeys: (s) => s.key.trim().toLowerCase(),
  ideas: (i) => i.id,
  problems: (p) => p.id,
  nuggets: (n) => n.id,
  nuggetLinks: (l) => l.id,
  tables: (t) => t.id,
  ideaComparisons: (c) => c.id,
  discussions: (d) => d.id,
  sessions: (s) => s.id,
  activity: (a) => a.id,
  audit: (a) => a.id,
  invitations: (i) => i.id,
  notices: (n) => n.id,
};

export const KEYED_COLLECTIONS = Object.keys(keyOf) as Keyed[];
export const SINGLE_FIELDS = ['me', 'device', 'settings', 'sync', 'capabilities', 'groups', 'groupPapers', 'citationsRev', 'serving', 'update', 'serverFiles'] as const satisfies readonly (keyof CoreSnapshot)[];
type Single = (typeof SINGLE_FIELDS)[number];
/**
 * Every field of the snapshot reaches the window in a delta, as a collection, a single field or the revision. A field
 * left out of all three does not compile here: the updater's state once reached the window only when it connected.
 */
const everyFieldCarried: Record<Exclude<keyof CoreSnapshot, Keyed | Single | 'rev'>, never> = {};
void everyFieldCarried;

export interface CollectionDelta<T> {
  upsert: T[];
  remove: string[];
  /** Full key order, sent only when it differs from "old order without removed, new items appended". */
  order?: string[];
}

export interface ProjectionDelta {
  /** Revision of the resulting projection. */
  rev: number;
  /** Revision the delta applies to; the renderer asks for a full projection when it does not hold it. */
  baseRev: number;
  collections: Partial<{ [K in Keyed]: CollectionDelta<CoreSnapshot[K][number]> }>;
  singles: Partial<Pick<CoreSnapshot, Single>>;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function diffProjection(prev: CoreSnapshot, next: CoreSnapshot): ProjectionDelta {
  const delta: ProjectionDelta = { rev: next.rev, baseRev: prev.rev, collections: {}, singles: {} };
  for (const name of KEYED_COLLECTIONS) {
    const key = keyOf[name] as (x: unknown) => string;
    const before = prev[name] as unknown[];
    const after = next[name] as unknown[];
    if (before === after) continue;
    const old = new Map(before.map((x) => [key(x), x]));
    const nextKeys = after.map(key);
    const nextSet = new Set(nextKeys);
    if (nextSet.size !== nextKeys.length) throw new Error(`duplicate keys in ${name}`);
    const upsert = after.filter((x) => { const o = old.get(key(x)); return o === undefined || !same(o, x); });
    const remove = [...old.keys()].filter((k) => !nextSet.has(k));
    const expected = [...before.map(key).filter((k) => nextSet.has(k)), ...nextKeys.filter((k) => !old.has(k))];
    const orderChanged = expected.length !== nextKeys.length || expected.some((k, i) => k !== nextKeys[i]);
    if (upsert.length || remove.length || orderChanged) {
      (delta.collections as Record<string, CollectionDelta<unknown>>)[name] = { upsert, remove, ...(orderChanged ? { order: nextKeys } : {}) };
    }
  }
  for (const f of SINGLE_FIELDS) if (!same(prev[f], next[f])) (delta.singles as Record<string, unknown>)[f] = next[f];
  return delta;
}

export class StaleDeltaError extends Error {}

/** Applies a delta, returning a new snapshot; unchanged collections keep their identity (cheap React memo keys). */
export function applyDelta(snap: CoreSnapshot, delta: ProjectionDelta): CoreSnapshot {
  if (delta.baseRev !== snap.rev) throw new StaleDeltaError(`delta for revision ${delta.baseRev}, projection is at ${snap.rev}`);
  const out: CoreSnapshot = { ...snap, ...delta.singles, rev: delta.rev };
  for (const [name, d] of Object.entries(delta.collections) as [Keyed, CollectionDelta<unknown>][]) {
    const key = keyOf[name] as (x: unknown) => string;
    const removed = new Set(d.remove);
    const items = new Map((snap[name] as unknown[]).filter((x) => !removed.has(key(x))).map((x) => [key(x), x]));
    const order = d.order ?? [...items.keys(), ...d.upsert.map(key).filter((k) => !items.has(k))];
    for (const u of d.upsert) items.set(key(u), u);
    (out as unknown as Record<string, unknown[]>)[name] = order.map((k) => {
      const v = items.get(k);
      if (v === undefined) throw new StaleDeltaError(`delta order names unknown ${name} ${k}`);
      return v;
    });
  }
  return out;
}

export function deltaIsEmpty(d: ProjectionDelta): boolean {
  return Object.keys(d.collections).length === 0 && Object.keys(d.singles).length === 0;
}

export type { Id };
