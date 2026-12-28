import type { StoredRecord } from './records';

function deepFreeze<T>(x: T): T {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as object)) deepFreeze(v);
  }
  return x;
}

interface TypeEntry {
  byId: Map<string, unknown>;
  arr: readonly unknown[] | null;
  sorted: boolean;
  /** The greatest identifier added so far (possibly deleted since); a smaller new one means a sort is needed. */
  last: string | undefined;
}

/**
 * Parsed records of a workspace, kept between commands so that building the projection does not parse every record
 * again and unchanged records keep their object identity (the projection's diff then compares them by reference).
 * The record store reports every write; the cache re-reads exactly those records, from the database, when the type
 * is next listed. Records written in a transaction that rolls back are read again afterwards.
 */
export class RecordCache {
  private readonly types = new Map<string, TypeEntry>();
  private readonly pending = new Map<string, Set<string>>();
  private inTx: Map<string, Set<string>> | null = null;

  touched(type: string, id: string): void {
    for (const m of [this.pending, this.inTx]) {
      if (!m) continue;
      let s = m.get(type);
      if (!s) m.set(type, (s = new Set()));
      s.add(id);
    }
  }

  beginTransaction(): void {
    this.inTx = new Map();
  }

  commit(): void {
    this.inTx = null;
  }

  rollback(): void {
    const tx = this.inTx;
    this.inTx = null;
    if (tx) for (const [type, ids] of tx) for (const id of ids) this.touched(type, id);
  }

  list<T>(type: string, load: (type: string) => { id: string; data: T }[], get: (id: string) => StoredRecord<T> | null): readonly T[] {
    const entry = this.refresh(type, load, get);
    if (!entry.arr) entry.arr = Object.freeze([...entry.byId.values()]);
    return entry.arr as readonly T[];
  }

  /** The live records of a type by record identifier, in identifier order, without parsing anything again. */
  entries<T>(type: string, load: (type: string) => { id: string; data: T }[], get: (id: string) => StoredRecord<T> | null): ReadonlyMap<string, T> {
    return this.refresh(type, load, get).byId as ReadonlyMap<string, T>;
  }

  private refresh<T>(type: string, load: (type: string) => { id: string; data: T }[], get: (id: string) => StoredRecord<T> | null): TypeEntry {
    let entry = this.types.get(type);
    if (!entry) {
      this.pending.delete(type);
      const byId = new Map<string, unknown>();
      let last: string | undefined;
      for (const r of load(type)) { byId.set(r.id, deepFreeze(r.data)); last = r.id; }
      entry = { byId, arr: null, sorted: true, last };
      this.types.set(type, entry);
    }
    const ids = this.pending.get(type);
    if (ids) {
      this.pending.delete(type);
      for (const id of ids) {
        const r = get(id);
        if (!r || r.meta.deletedAt || r.meta.type !== type) entry.byId.delete(id);
        else {
          if (!entry.byId.has(id)) {
            if (entry.last !== undefined && id < entry.last) entry.sorted = false;
            else entry.last = id;
          }
          entry.byId.set(id, deepFreeze(r.data));
        }
      }
      entry.arr = null;
    }
    if (!entry.sorted) {
      entry.byId = new Map([...entry.byId].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
      entry.sorted = true;
    }
    return entry;
  }
}
