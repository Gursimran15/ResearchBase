import { keyMark } from '../biblio/bibtex';
import type { Id, Work } from '../types';

/**
 * Citation keys of libraries of 1.0.0-rc.1 (U-31, U-37, D-101). That version wrote a key into an export without storing
 * it, so a manuscript may cite a key that the library does not know. Each paper without a key gets, as an earlier key,
 * the one that version proposed for it alone. Where several papers share one, nobody can know which was cited: none
 * gets it, and the person decides. The same for two papers that stored one key.
 */
const STOP = new Set(['a', 'an', 'the', 'on', 'of', 'for', 'in', 'to', 'and', 'with', 'towards', 'toward', 'via', 'at', 'by']);
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/ø/gi, 'o').replace(/ł/gi, 'l');

/** The key 1.0.0-rc.1 proposed: a copy of its rule, never to be changed with `proposeKey`, as it says what stands in manuscripts. */
export function rc1Key(work: Pick<Work, 'authors' | 'year' | 'title'>): string {
  const first = work.authors[0];
  const familyRaw = first ? (first.corporate ? first.family.split(/\s+/)[0] ?? 'anon' : first.family.split(/\s+/).pop() ?? 'anon') : 'anon';
  const family = fold(familyRaw).toLowerCase().replace(/[^a-z0-9]/g, '') || 'anon';
  const word = fold(work.title).toLowerCase().split(/[^a-z0-9]+/).find((w) => w.length > 2 && !STOP.has(w)) ?? '';
  return `${family}${work.year ?? ''}${word}`;
}

/** A key that may mean several papers. */
export interface SharedKey { key: string; workIds: Id[] }
type Keyed = Pick<Work, 'id' | 'citationKey' | 'keyAliases' | 'authors' | 'year' | 'title'>;

/** `trashed` papers get nothing, but a key of theirs is not given to another paper either. */
export function earlierKeys(works: readonly Keyed[], trashed: readonly Keyed[] = []): { aliases: Map<Id, string>; shared: SharedKey[] } {
  const by = new Map<string, { key: string; own: Id[]; others: Id[] }>();
  const at = (key: string) => by.get(keyMark(key)) ?? by.set(keyMark(key), { key, own: [], others: [] }).get(keyMark(key))!;
  for (const w of works) {
    if (!w.citationKey) at(rc1Key(w)).own.push(w.id);
    for (const k of new Set([w.citationKey, ...w.keyAliases].filter(Boolean))) at(k).others.push(w.id);
  }
  for (const w of trashed) for (const k of new Set([w.citationKey || rc1Key(w), ...w.keyAliases].filter(Boolean))) at(k).others.push(w.id);
  const gone = new Set(trashed.map((w) => w.id));
  const aliases = new Map<Id, string>();
  const shared: SharedKey[] = [];
  for (const { key, own, others } of by.values()) {
    const all = [...new Set([...own, ...others])];
    if (own.length === 1 && all.length === 1) aliases.set(own[0]!, key);
    else if (own.length && all.length > 1) shared.push({ key, workIds: all.filter((id) => !gone.has(id)) });
  }
  return { aliases, shared };
}

/**
 * What the person still has to decide: keys kept from an earlier version, and keys that mean several papers now (`same`),
 * also where one of them had the key earlier: a manuscript may cite it (M51-05).
 */
export function sharedNow(works: readonly Pick<Work, 'id' | 'citationKey' | 'keyAliases'>[], kept: readonly SharedKey[]): (SharedKey & { same: boolean })[] {
  const here = new Set(works.map((w) => w.id));
  const out = new Map<string, SharedKey & { same: boolean }>();
  for (const s of kept) {
    const workIds = s.workIds.filter((id) => here.has(id));
    if (workIds.length) out.set(keyMark(s.key), { key: s.key, workIds, same: false });
  }
  const by = new Map<string, { key: string; ids: Id[] }>();
  for (const w of works) {
    for (const [mark, key] of new Map([w.citationKey, ...w.keyAliases].filter(Boolean).map((k) => [keyMark(k), k]))) {
      const s = by.get(mark);
      if (s) s.ids.push(w.id);
      else by.set(mark, { key, ids: [w.id] });
    }
  }
  for (const [mark, { key, ids }] of by) if (ids.length > 1) out.set(mark, { key, workIds: [...new Set([...ids, ...(out.get(mark)?.workIds ?? [])])], same: true });
  return [...out.values()];
}
