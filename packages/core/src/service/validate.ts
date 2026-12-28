/**
 * Minimal runtime validation for messages from the renderer (ADR 0008: the core treats the renderer as untrusted).
 * A validator returns the value or throws InvalidInput; nothing unvalidated reaches the core's commands.
 */
export class InvalidInput extends Error {}

export type V<T> = (x: unknown, at: string) => T;

const fail = (at: string, what: string): never => { throw new InvalidInput(`${at}: expected ${what}`); };

export const str = (max = 10_000): V<string> => (x, at) => (typeof x === 'string' && x.length <= max ? x : fail(at, `a string of at most ${max} characters`));
/** A backup's folder name as `runBackup` writes it; never a path (restore.ts checks it again). */
export const backupName: V<string> = (x, at) => (typeof x === 'string' && /^backup-[0-9TZ-]{10,40}$/.test(x) ? x : fail(at, 'the name of a backup'));
/** The name of an interface preference the renderer keeps (panel widths, zoom, columns, open tabs). */
export const uiPrefKey: V<string> = (x, at) => (typeof x === 'string' && /^researchbase\.[A-Za-z0-9._:-]{1,100}$/.test(x) ? x : fail(at, 'the name of an interface preference'));
export const id: V<string> = (x, at) => (typeof x === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(x) ? x : fail(at, 'an identifier'));
export const int = (min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): V<number> => (x, at) => (Number.isInteger(x) && (x as number) >= min && (x as number) <= max ? (x as number) : fail(at, `an integer in ${min}..${max}`));
export const bool: V<boolean> = (x, at) => (typeof x === 'boolean' ? x : fail(at, 'true or false'));
export const nul: V<null> = (x, at) => (x === null ? null : fail(at, 'null'));
export function oneOf<const T extends readonly (string | number | boolean)[]>(...values: T): V<T[number]> {
  return (x, at) => (values.includes(x as T[number]) ? (x as T[number]) : fail(at, `one of ${values.join(', ')}`));
}
export const or = <A, B>(a: V<A>, b: V<B>): V<A | B> => (x, at) => { try { return a(x, at); } catch { return b(x, at); } };
export const nullable = <T>(v: V<T>): V<T | null> => or(nul, v);
export const arr = <T>(v: V<T>, max = 10_000): V<T[]> => (x, at) => {
  if (!Array.isArray(x) || x.length > max) return fail(at, `a list of at most ${max} items`);
  return x.map((e, i) => v(e, `${at}[${i}]`));
};
export const bytes = (max: number): V<Uint8Array> => (x, at) => {
  if (x instanceof Uint8Array && x.byteLength <= max) return x;
  if (x instanceof ArrayBuffer && x.byteLength <= max) return new Uint8Array(x);
  return fail(at, `bytes (at most ${max})`);
};

type Shape = Record<string, V<unknown>>;
type Out<S extends Shape> = { [K in keyof S as undefined extends ReturnType<S[K]> ? never : K]: ReturnType<S[K]> } & { [K in keyof S as undefined extends ReturnType<S[K]> ? K : never]?: Exclude<ReturnType<S[K]>, undefined> };

export const optional = <T>(v: V<T>): V<T | undefined> => (x, at) => (x === undefined ? undefined : v(x, at));

/** An object with exactly these keys (unknown keys are refused, so nothing unexpected is stored). */
export function obj<S extends Shape>(shape: S, opts: { partial?: boolean } = {}): V<Out<S>> {
  return (x, at) => {
    if (typeof x !== 'object' || x === null || Array.isArray(x)) return fail(at, 'an object');
    const extra = Object.keys(x).filter((k) => !Object.hasOwn(shape, k));
    if (extra.length) return fail(at, `no field ${extra[0]}`);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(shape)) {
      const value = (x as Record<string, unknown>)[k];
      if (opts.partial && value === undefined) continue;
      const r = v(value, `${at}.${k}`);
      if (r !== undefined) out[k] = r;
    }
    return out as Out<S>;
  };
}

export const record = <T>(key: V<string>, v: V<T>, max = 1000): V<Record<string, T>> => (x, at) => {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return fail(at, 'an object');
  const entries = Object.entries(x);
  if (entries.length > max) return fail(at, `at most ${max} entries`);
  // Keys that name parts of the object model are refused (review M2-09); the result has no prototype.
  const out: Record<string, T> = Object.create(null) as Record<string, T>;
  for (const [k, e] of entries) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return fail(`${at} key`, 'an ordinary key');
    out[key(k, `${at} key`)] = v(e, `${at}.${k}`);
  }
  return out;
};
