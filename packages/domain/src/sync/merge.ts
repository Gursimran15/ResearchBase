/**
 * Field-level three-way merge of a structured record (paper, folder, place), SYNC_PROTOCOL "Conflicts": when a change
 * is answered `conflict(current)`, the client merges its own edit and the server's current version against the base
 * both started from.
 *
 * - A field changed on one side only takes that side's value.
 * - A field changed on both sides to the same value takes it.
 * - A field changed on both sides to different values keeps the server's value, and the local value is returned as a
 *   conflict copy for the person to choose; nothing is lost and nothing is overwritten silently.
 *
 * Values are compared by content (objects by their keys in any order, arrays in order). Clocks never decide.
 */

export type Fields = Readonly<Record<string, unknown>>;

export interface FieldConflict {
  field: string;
  base: unknown;
  mine: unknown;
  theirs: unknown;
}

export interface MergeResult {
  merged: Record<string, unknown>;
  conflicts: FieldConflict[];
  /** True when the merge holds a change of ours that the server's version does not: it must be pushed. */
  changed: boolean;
}

/** A canonical form of a JSON value: object keys sorted, `undefined` members left out. */
export function canonical(v: unknown): string {
  if (v === undefined) return 'undefined';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonical(x))).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

export const sameValue = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/** A field's own value: an inherited one (`valueOf`, `toString`) is no value (review M20-11). */
const own = (o: Fields, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

export function mergeFields(base: Fields, mine: Fields, theirs: Fields): MergeResult {
  // Without a prototype, so a field named `__proto__` (which `JSON.parse` makes an own key) is a field like any other.
  const merged: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const conflicts: FieldConflict[] = [];
  let changed = false;
  const keys = [...new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)])].sort();
  for (const k of keys) {
    const b = own(base, k);
    const m = own(mine, k);
    const t = own(theirs, k);
    let value: unknown;
    if (sameValue(m, b) || sameValue(m, t)) value = t;
    else if (sameValue(t, b)) {
      value = m;
      changed = true;
    } else {
      value = t;
      conflicts.push({ field: k, base: b, mine: m, theirs: t });
    }
    if (value !== undefined) merged[k] = value;
  }
  return { merged, conflicts, changed };
}
