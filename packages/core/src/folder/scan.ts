import { FolderError, TEMP_PREFIX, type FolderEntry, type FolderFailure, type FolderFs } from './folderFs';
import { FOLDER_FILE_MAX, isName, MARKER, pathOf, placeByExtension, placeOf, PLACES, type Place } from './layout';
import { headerOf, nameOf, wellFormed, type ObjectKind } from './seal';
import { wrapHeaderOf } from './wrap';

/**
 * Reading a shared folder into a replica's own copy (ADR 0062 §9, §12, §14.1). The folder is only ever a meeting place:
 * a file is taken into the replica's cache only under the name its bytes give (`nameOf`), so a name is never trusted;
 * what a file means (its seal, its signature, its authority) is decided later, by the replica and the model.
 *
 * `scan` decides and changes nothing; `applyScan` writes what it decided. Both are separate so the rules can be tested
 * alone, and so a person can be asked before anything is published (`massMissing`).
 *
 * Kept from ADR 0058 §2 (restated in §9):
 * - only names the replica does not hold are read, and strays only when their size or time changed;
 * - conflict copies and renamed files are read by content, published under their right name, then removed;
 * - wrong bytes under a right name are replaced after 24 hours plus 0 to 6 hours;
 * - placeholders and locked files are retried, never taken for damaged;
 * - every file the replica holds and the folder lacks is published again after 10 to 30 minutes;
 * - when more than half of the files the replica holds are missing, nothing is published until the person says so;
 * - a folder that holds neither the founding statement nor the marker is *away*.
 */

/** What a replica remembers between scans; plain JSON, kept in its data folder. */
export interface ScanMemory {
  /** Files read once and found to be strays (by path), with what made them so, read again only when they change. */
  strays: Record<string, { size: number; mtimeMs: number; why: string }>;
  /** Files of the cache that the folder lacked, by `place/name`, since when, and after how long to publish them again. */
  missing: Record<string, { since: number; after: number }>;
  /** Right names holding wrong bytes, by path, since when and after how long to write the right bytes over them. */
  wrong: Record<string, { since: number; after: number }>;
  /** Right names found holding the right bytes, by path, with their size and time: read again only when these change. */
  seen: Record<string, { size: number; mtimeMs: number }>;
  /** This device's own writes that the folder refused (`place/name`): its outbox, published at the next scan. */
  unsent: Record<string, true>;
}
export const emptyMemory = (): ScanMemory => ({ strays: {}, missing: {}, wrong: {}, seen: {}, unsent: {} });
/** Records an own write the folder refused (`publish` gave a failure), so the next scan publishes it. */
export const noteUnsent = (memory: ScanMemory, place: Place, name: string): ScanMemory => ({ ...memory, unsent: { ...memory.unsent, [`${place}/${name}`]: true } });

export interface ScanResult {
  /** Files newly taken into the cache, under the names their bytes give. */
  added: { place: Place; name: string }[];
  /** Files the cache holds that are due to be published again (empty when `massMissing`). */
  republish: { place: Place; name: string }[];
  /** Right names holding wrong bytes, due to be written over with the cache's bytes. */
  replace: { place: Place; name: string }[];
  /**
   * Copies (conflict copies, renamed files) whose content the cache now holds: to publish under its name, then remove.
   * `caseOnly`: the copy's path is the right one in another case, and the right one is not listed beside it (R6-4-08). On
   * a system that ignores case they are one file: it is renamed (removed, then written under its name at once), never
   * left missing until the next publication.
   */
  copies: { rel: string; place: Place; name: string; caseOnly?: true }[];
  /** Files that could not be read now; retried at the next scan. */
  waiting: { rel: string; failure: FolderFailure }[];
  /** Every file the folder lists was read or known, and none waits (contract 6: only then is a leave "the plain case"). */
  complete: boolean;
  /** More than half of the files the cache holds are missing from the folder: ask the person before publishing. */
  massMissing: boolean;
  /** The folder holds neither the founding statement (when its name is known) nor the marker. */
  away: boolean;
  /** The marker's bytes, if the folder has one; never trusted. */
  marker: Uint8Array | null;
  memory: ScanMemory;
}

export interface ScanOptions {
  now: number;
  /** A random number in [0, 1), for the delays; injected so tests are repeatable. */
  random: () => number;
  /** The founding statement's file name in `charter/`, once known. */
  founding?: string;
  /** Whether to take a file of this place into the cache now (§12: a PDF only when it is kept); default all but `files`. */
  want?: (place: Place, name: string) => boolean;
  /**
   * Whether bytes found under a name other than their own (a conflict copy, a renamed file, another file's name) are a
   * file of the group, to be taken in and published under their own name: the replica opens them with the keys it holds.
   * Without it, only sealed objects of the right shape are; wraps and PDFs never, as only their reader can check them.
   */
  accept?: (place: Place, bytes: Uint8Array) => boolean;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SPREAD: ReadonlySet<Place> = new Set(['ops', 'files']);
/** Names the providers' applications leave in a synchronized folder (desktop.ini, Thumbs.db, lock and partial files). */
const PROVIDER = /^(desktop\.ini|thumbs\.db|\.ds_store|icon\r|~\$.*|\.~lock\..*|.*\.tmp\.drivedownload|\.tmp\.drivedownload|.*\.partial|\.dropbox.*)$/i;
const key = (place: Place, name: string) => `${place}/${name}`;
/**
 * The largest file a place holds as the group's own writers make it (R6-4b-02): a sealed PDF of up to
 * `FOLDER_FILE_MAX` with its blocks' overhead; a pack of one push (at most `PUSH_BYTES` of changes, or one change of up
 * to `BODY_MAX`), and the smaller statements, wraps and requests, all well within 16 MB. A larger file is not the group's,
 * and is neither read nor waited for.
 */
export const PLACE_MAX: Record<Place, number> = { charter: 16 * 2 ** 20, keys: 16 * 2 ** 20, requests: 16 * 2 ** 20, ops: 16 * 2 ** 20, files: FOLDER_FILE_MAX + 16 * 2 ** 20 };
const failure = (e: unknown): FolderFailure => (e instanceof FolderError ? e.failure : 'other');
const KIND: Partial<Record<Place, ObjectKind>> = { charter: 'statement', requests: 'request', ops: 'pack', files: 'file' };
/**
 * Whether bytes under a name not their own are a file of the group (§9: read by content). A sealed object must have the
 * shape of its place's kind, so a delivery cut short is not taken for a new file and spread to every device.
 */
/** Whether bytes have the shape of what their place holds: a sealed object of its kind, or a wrap (R6-3b-10). */
const shaped = (place: Place, bytes: Uint8Array): boolean => {
  if (place === 'keys') return wrapHeaderOf(bytes) !== null;
  const kind = KIND[place];
  return !kind || (wellFormed(bytes) && headerOf(bytes)?.kind === kind);
};
const takes = (place: Place, bytes: Uint8Array, accept: ScanOptions['accept']) => {
  const kind = KIND[place];
  if (!shaped(place, bytes)) return false;
  // Wraps and papers' files only when the replica accepts them (§12: a PDF only when it is kept).
  return accept ? accept(place, bytes) : kind !== undefined && place !== 'files';
};

async function listAll(folder: FolderFs): Promise<{ files: { rel: string; entry: FolderEntry }[]; failed: { rel: string; failure: FolderFailure }[] }> {
  const files: { rel: string; entry: FolderEntry }[] = [];
  const failed: { rel: string; failure: FolderFailure }[] = [];
  const walk = async (dir: string, depth: number) => {
    let entries: FolderEntry[];
    try {
      entries = await folder.list(dir);
    } catch (e) {
      failed.push({ rel: dir, failure: failure(e) });
      return;
    }
    for (const entry of entries) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.kind === 'folder' && depth > 0) await walk(rel, depth - 1);
      else if (entry.kind === 'file') files.push({ rel, entry });
      // An entry that cannot be looked at (a placeholder the provider is still bringing, R6-3-12) is waited for: the
      // read is not complete while it is there.
      else if (entry.kind === 'other') failed.push({ rel, failure: 'placeholder' });
    }
  };
  const top = await folder.list('').catch((e: unknown) => {
    failed.push({ rel: '', failure: failure(e) });
    return [] as FolderEntry[];
  });
  for (const entry of top) if (entry.kind === 'file') files.push({ rel: entry.name, entry });
  // A place's folder named in another case is walked too, under its own name: a provider's download where case is ignored
  // (R6-4c-06). Its files are then right names in another case, taken as R6-4b-09 says.
  for (const place of PLACES) for (const e of top) if (e.kind === 'folder' && e.name.toLowerCase() === place) await walk(e.name, SPREAD.has(place) ? 1 : 0);
  return { files, failed };
}

/** What the cache holds, by place and name. */
async function cached(cache: FolderFs): Promise<Set<string>> {
  const held = new Set<string>();
  for (const place of PLACES) {
    const dirs = SPREAD.has(place) ? (await cache.list(place)).filter((e) => e.kind === 'folder').map((e) => `${place}/${e.name}`) : [place];
    for (const dir of dirs) for (const e of await cache.list(dir)) {
      const p = placeOf(`${dir}/${e.name}`);
      if (p) held.add(key(p.place, p.name));
    }
  }
  return held;
}

/** Reads the folder against the replica's cache and decides what to take in, publish again, replace or wait for. */
export async function scan(folder: FolderFs, cache: FolderFs, before: ScanMemory, o: ScanOptions): Promise<ScanResult> {
  const want = o.want ?? ((place: Place) => place !== 'files');
  const memory: ScanMemory = { strays: { ...before.strays }, missing: { ...before.missing }, wrong: { ...before.wrong }, seen: { ...(before.seen ?? {}) }, unsent: { ...(before.unsent ?? {}) } };
  const held = await cached(cache);
  const { files, failed } = await listAll(folder);
  const r: ScanResult = { added: [], republish: [], replace: [], copies: [], waiting: [...failed], complete: true, massMissing: false, away: false, marker: null, memory };
  const present = new Set<string>();
  const listedAt = new Set(files.map((f) => f.rel));

  for (const { rel, entry } of files) {
    if (rel === MARKER) {
      try {
        r.marker = await folder.read(rel);
      } catch (e) {
        r.waiting.push({ rel, failure: failure(e) });
      }
      continue;
    }
    const file = rel.split('/').at(-1)!;
    if (file.startsWith(TEMP_PREFIX) || PROVIDER.test(file)) continue;
    const at = placeOf(rel);
    if (at) present.add(key(at.place, at.name));
    // A right name in another case, in the file's name or its folder's (a provider's download on a disk that ignores case,
    // R6-4-01, R6-4b-09): every right path is in lower case.
    const cased = at ? null : placeOf(rel.toLowerCase());
    // Only its folder's name differs: where case is ignored, writing the right path writes this very file (R6-4b-09).
    const folderOnly = !!cased && rel.split('/').at(-1) === pathOf(cased.place, cased.name).split('/').at(-1);
    // The file of a right name: under it, or under it with only its folder in another case, which is the same file where
    // case is ignored. Wrong or oversized bytes there are replaced alike (R6-4d-03).
    const own = at ?? (folderOnly ? cased : null);
    // A held name whose wrong bytes wait to be replaced is the group's file, there: present also on the looks that skip
    // the file as a known stray, as a right path is above (R6-4e-01).
    if (own && !at && memory.wrong[rel] && held.has(key(own.place, own.name))) present.add(key(own.place, own.name));
    const known = memory.strays[rel];
    if (known && known.size === entry.size && known.mtimeMs === entry.mtimeMs) {
      continue;
    }
    // A right name the cache holds, found right before and unchanged since, is not read again.
    const was = memory.seen[rel];
    const same = was && was.size === entry.size && was.mtimeMs === entry.mtimeMs;
    if (at && held.has(key(at.place, at.name)) && !memory.wrong[rel] && !known && same) continue;
    if (folderOnly && held.has(key(cased!.place, cased!.name)) && !memory.wrong[rel] && !known && same) {
      present.add(key(cased!.place, cased!.name));
      continue;
    }
    delete memory.seen[rel];
    const place = at?.place ?? cased?.place ?? placeByExtension(rel);
    if (!place) {
      memory.strays[rel] = { size: entry.size, mtimeMs: entry.mtimeMs, why: 'not a file of the group' };
      continue;
    }
    // Larger than any file of the group: not read, so that it cannot hold every look from being whole (R6-4b-02).
    if (entry.size > PLACE_MAX[place]) {
      // Under a right name the cache holds, it is wrong bytes, by its size alone: replaced at once, as no write of the
      // group's, cut short or not, is that large (R6-4c-03). Otherwise kept aside, until a computer that holds it has.
      if (own && held.has(key(own.place, own.name))) {
        // At once, also when wrong bytes before had set a day's wait (R6-4d-03).
        if (memory.wrong[rel]?.after !== 0) memory.wrong[rel] = { since: o.now, after: 0 };
        present.add(key(own.place, own.name));
      } else memory.strays[rel] = { size: entry.size, mtimeMs: entry.mtimeMs, why: 'larger than any file of the group' };
      continue;
    }
    if (at && !held.has(key(at.place, at.name)) && !want(at.place, at.name)) continue;
    // A right name in another case: wanted or not as that name, and never set aside for good while it is not (R6-4-01: a
    // wrap for this computer arriving so was lost).
    if (cased && !held.has(key(cased.place, cased.name)) && !want(cased.place, cased.name)) continue;
    let bytes: Uint8Array;
    try {
      bytes = await folder.read(rel);
    } catch (e) {
      const f = failure(e);
      // Gone between listing and reading: not there, and not waiting.
      if (f !== 'missing') r.waiting.push({ rel, failure: f });
      continue;
    }
    const name = nameOf(bytes);
    // A right name says nothing of the shape (R6-3-13): bytes that are not a well-formed object of the place's kind are a
    // stray, neither kept nor published again, nor counted among the group's files.
    if (at && name === at.name && !shaped(at.place, bytes)) {
      memory.strays[rel] = { size: entry.size, mtimeMs: entry.mtimeMs, why: 'not a file of the group' };
      continue;
    }
    if (at && name === at.name) {
      delete memory.wrong[rel];
      delete memory.strays[rel];
      memory.seen[rel] = { size: entry.size, mtimeMs: entry.mtimeMs };
      if (!held.has(key(at.place, name))) {
        await cache.write(pathOf(at.place, name), bytes);
        held.add(key(at.place, name));
        r.added.push({ place: at.place, name });
      }
      continue;
    }
    if (cased && name === cased.name && shaped(cased.place, bytes)) {
      // The file itself, its bytes giving exactly its name: taken in as under that name, whatever its place (a wrap or a
      // PDF too, which no copy is), then renamed to it (R6-4-08). Right bytes again where wrong ones were (R6-4d-03).
      delete memory.strays[rel];
      delete memory.wrong[rel];
      if (!held.has(key(cased.place, name))) {
        await cache.write(pathOf(cased.place, name), bytes);
        held.add(key(cased.place, name));
        r.added.push({ place: cased.place, name });
      }
      if (folderOnly) {
        // Left where it is: present, and not read again while unchanged (R6-4b-09).
        present.add(key(cased.place, name));
        memory.seen[rel] = { size: entry.size, mtimeMs: entry.mtimeMs };
        continue;
      }
      const right = pathOf(cased.place, name);
      const caseOnly = !listedAt.has(right);
      if (caseOnly) present.add(key(cased.place, name));
      r.copies.push({ rel, place: cased.place, name, ...(caseOnly ? { caseOnly: true as const } : {}) });
      continue;
    }
    if (own) {
      // Wrong bytes under a right name: a write cut short, or someone else's. Replaced after a day if the cache has the
      // right bytes; meanwhile the copy under its own name (if it is ours) is taken in like any copy.
      if (held.has(key(own.place, own.name))) {
        memory.wrong[rel] ??= { since: o.now, after: 24 * HOUR + o.random() * 6 * HOUR };
        present.add(key(own.place, own.name));
      } else memory.strays[rel] = { size: entry.size, mtimeMs: entry.mtimeMs, why: 'its bytes do not give its name' };
    }
    if (!takes(place, bytes, o.accept)) {
      memory.strays[rel] = { size: entry.size, mtimeMs: entry.mtimeMs, why: 'not a file of the group' };
      continue;
    }
    // Its content is taken in under its own name: a conflict copy, a renamed file, or a file written under another's name.
    if (!held.has(key(place, name))) {
      await cache.write(pathOf(place, name), bytes);
      held.add(key(place, name));
      r.added.push({ place, name });
    }
    // A copy is published under its right name, then removed; a right name holding it is written over later (above),
    // and its content, now held, is published again under its own name when the folder lacks it.
    if (!own) {
      const right = pathOf(place, name);
      const caseOnly = right !== rel && right.toLowerCase() === rel.toLowerCase() && !listedAt.has(right);
      // The right name in another case is the file itself where case is ignored: present, never counted missing.
      if (caseOnly) present.add(key(place, name));
      r.copies.push({ rel, place, name, ...(caseOnly ? { caseOnly: true as const } : {}) });
    }
  }

  const listed = new Set(files.map((f) => f.rel));
  // Missing files: what the cache holds and the folder does not.
  const heldKeys = [...held];
  for (const k of Object.keys(memory.unsent)) if (present.has(k) || !held.has(k)) delete memory.unsent[k];
  // The device's own unsent writes are its outbox: not evidence that the folder lost anything.
  const counted = heldKeys.filter((k) => !memory.unsent[k]);
  const absent = counted.filter((k) => !present.has(k));
  for (const k of Object.keys(memory.missing)) if (!absent.includes(k)) delete memory.missing[k];
  r.massMissing = counted.length > 0 && absent.length * 2 > counted.length;
  for (const k of absent) {
    const m = (memory.missing[k] ??= { since: o.now, after: 10 * MINUTE + o.random() * 20 * MINUTE });
    if (!r.massMissing && o.now - m.since >= m.after) {
      const [place, name] = k.split('/') as [Place, string];
      r.republish.push({ place, name });
    }
  }
  for (const [rel, w] of Object.entries(memory.wrong)) {
    // Its folder may be named in another case (R6-4d-03): only such a file, the same where case is ignored, is kept here.
    const at = placeOf(rel) ?? placeOf(rel.toLowerCase());
    if (!at || !listed.has(rel)) {
      delete memory.wrong[rel];
      continue;
    }
    if (o.now - w.since >= w.after && held.has(key(at.place, at.name))) r.replace.push(at);
  }
  // Strays and right names no longer listed are forgotten.
  for (const rel of Object.keys(memory.strays)) if (!listed.has(rel)) delete memory.strays[rel];
  for (const rel of Object.keys(memory.seen)) if (!listed.has(rel)) delete memory.seen[rel];

  r.complete = r.waiting.length === 0;
  r.away = r.marker === null && !(o.founding !== undefined && isName(o.founding) && present.has(key('charter', o.founding)));
  // The outbox goes at once, but never into a folder that is away (another folder may be mounted in its place).
  if (!r.away) for (const k of Object.keys(memory.unsent)) {
    const [place, name] = k.split('/') as [Place, string];
    r.republish.push({ place, name });
  }
  return r;
}

/** Writes what a scan decided: copies under their right names (then removes them), files published again, wrong bytes replaced. */
export async function applyScan(folder: FolderFs, cache: FolderFs, r: ScanResult): Promise<{ written: string[]; removed: string[]; failed: { rel: string; failure: FolderFailure }[] }> {
  const out = { written: [] as string[], removed: [] as string[], failed: [] as { rel: string; failure: FolderFailure }[] };
  const put = async (place: Place, name: string, replace: boolean) => {
    const rel = pathOf(place, name);
    try {
      const bytes = await cache.read(rel);
      if ((await folder.write(rel, bytes, { replace })) === 'written') out.written.push(rel);
      return true;
    } catch (e) {
      out.failed.push({ rel, failure: failure(e) });
      return false;
    }
  };
  for (const c of r.copies) {
    if (c.caseOnly) {
      // One file under two spellings (R6-4-08): writing the right one would find it present, and removing the copy would
      // remove it. Removed, then written at once from the cache under its name.
      try {
        await folder.remove(c.rel);
        out.removed.push(c.rel);
      } catch (e) {
        out.failed.push({ rel: c.rel, failure: failure(e) });
        continue;
      }
      await put(c.place, c.name, false);
      continue;
    }
    if (!(await put(c.place, c.name, false))) continue;
    try {
      await folder.remove(c.rel);
      out.removed.push(c.rel);
    } catch (e) {
      out.failed.push({ rel: c.rel, failure: failure(e) });
    }
  }
  for (const f of r.republish) await put(f.place, f.name, false);
  for (const f of r.replace) await put(f.place, f.name, true);
  return out;
}
