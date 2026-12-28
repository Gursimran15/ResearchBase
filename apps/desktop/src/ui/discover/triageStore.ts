import { useSyncExternalStore } from 'react';
import type { CoreClient, WorkView } from '@researchbase/domain/client';
import type { Id } from '@researchbase/domain/types';

/** Which papers are triaged and which of them are being read first, kept while the program runs. Nothing of it is recorded. */
export interface TriageState {
  /** `all`, `chosen`, `project:…` or `folder:…`. */
  of: string;
  chosen: Id[];
  /** Only papers the reader has not met yet. */
  fresh: boolean;
  /** The papers of this round, in their order. */
  queue: Id[];
}

export class TriageStore {
  private state: TriageState = { of: 'all', chosen: [], fresh: true, queue: [] };
  private readonly listeners = new Set<() => void>();
  get = (): TriageState => this.state;
  subscribe = (f: () => void): (() => void) => { this.listeners.add(f); return () => { this.listeners.delete(f); }; };
  set(patch: Partial<TriageState>): void {
    this.state = { ...this.state, ...patch };
    for (const f of this.listeners) f();
  }
}
const stores = new WeakMap<object, TriageStore>();
export function triageOf(core: Pick<CoreClient, 'triage'>): TriageStore {
  let s = stores.get(core);
  if (!s) stores.set(core, (s = new TriageStore()));
  return s;
}
export const useTriage = (store: TriageStore): TriageState => useSyncExternalStore(store.subscribe, store.get);

const MET = ['read', 'skimmed', 'reading', 'reference'];
export const decided = (w: WorkView): boolean => (w.reader?.pass1.decision ?? 'undecided') !== 'undecided';
/** Not read, and no first pass that ended in a decision. */
export const isFresh = (w: WorkView): boolean => !MET.includes(w.reader?.status ?? 'unread') && !decided(w);
