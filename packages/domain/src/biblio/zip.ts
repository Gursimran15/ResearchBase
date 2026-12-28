/**
 * A ZIP archive writer for portable exports (REQ-EXP-05): entries stored without compression (PDFs are compressed
 * already), names in UTF-8, CRC-32 for each entry. Written as a list of chunks, so an archive of large files is never
 * copied into one buffer; the window joins them in a Blob. A large file need not be in memory either: a `Held` one is
 * known by its size and sum, and put in its place as it is (review M31-01). ZIP64 is not written: an archive whose sizes or offsets
 * reach 4 GiB less one byte, or with 65,535 entries or more (the values that announce ZIP64), is refused (review
 * M20-09).
 */

/** Bytes kept somewhere else, such as a Blob. */
export interface Held<T> {
  size: number;
  /** CRC-32 of the bytes (`crc32Async`). */
  crc: number;
  part: T;
}

export const sizeOf = (bytes: Uint8Array | Held<unknown>): number => ('part' in bytes ? bytes.size : bytes.length);

export interface ZipEntry<T = never> {
  /** A relative path with `/` between folders. */
  name: string;
  bytes: Uint8Array | Held<T>;
  modified?: Date;
}

export class ZipLimitError extends Error {}

/** Sizes and offsets must stay below this value: it announces ZIP64. */
const LIMIT = 0xffff_ffff;
/** At most this many entries: 0xFFFF announces ZIP64. */
export const MAX_ENTRIES = 0xfffe;
/** CRC-32 is computed in slices of this size; the asynchronous writer lets the window breathe between them. */
const SLICE = 4 * 1024 * 1024;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crcUpdate(c: number, bytes: Uint8Array): number {
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return c;
}

export function crc32(bytes: Uint8Array): number {
  return (crcUpdate(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}

/** The same, in slices, with the caller's `pause` between them so a window stays responsive (review M20-09). */
export async function crc32Async(bytes: Uint8Array, pause: () => Promise<void>): Promise<number> {
  let c = 0xffffffff;
  for (let at = 0; at < bytes.length; at += SLICE) {
    if (at) await pause();
    c = crcUpdate(c, bytes.subarray(at, at + SLICE));
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** UTF-8 bytes of a string (the domain has no TextEncoder); a lone surrogate becomes U+FFFD. */
export function utf8(s: string): Uint8Array {
  // At most three bytes for each unit: a pair of two takes four.
  const out = new Uint8Array(s.length * 3);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i++;
      } else c = 0xfffd;
    } else if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out[n++] = c;
    else {
      if (c < 0x800) out[n++] = 0xc0 | (c >> 6);
      else {
        if (c < 0x10000) out[n++] = 0xe0 | (c >> 12);
        else {
          out[n++] = 0xf0 | (c >> 18);
          out[n++] = 0x80 | ((c >> 12) & 63);
        }
        out[n++] = 0x80 | ((c >> 6) & 63);
      }
      out[n++] = 0x80 | (c & 63);
    }
  }
  return out.slice(0, n);
}

/** Names Windows keeps for devices, with or without an extension (review M20-09). */
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(\.|$)/i;

/**
 * A safe name inside the archive: no absolute path, drive, `..`, empty segment, character Windows refuses in a file
 * name, name Windows keeps for a device, or segment ending in a dot or space (also after it is cut); each segment
 * at most 100 characters, its extension kept, so a paper's file (`papers/<folder>/<file>`) stays near 200. Unpacking
 * it never writes outside the folder chosen. A safe name stays as it is (review M21-10).
 */
export function safeEntryName(name: string): string {
  const segments = name
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.replace(/[<>:"|?*\u0000-\u001f]/g, '_').trim().replace(/[. ]+$/, ''))
    .filter((s) => s)
    .map((s) => fit(RESERVED.test(s) ? `_${s}` : s, ''));
  return segments.join('/') || 'file';
}

const SEGMENT_MAX = 100;

/** A segment with `suffix` before its extension, its stem cut so that the whole stays within the limit. */
function fit(segment: string, suffix: string, keepExtension = true): string {
  const ext = keepExtension ? (/(?<=.)\.[^.\s]{1,16}$/.exec(segment)?.[0] ?? '') : '';
  let stem = segment.slice(0, segment.length - ext.length);
  const room = SEGMENT_MAX - suffix.length - ext.length;
  if (stem.length > room) {
    stem = stem.slice(0, room);
    // Not half of a character outside the basic plane.
    if (/[\ud800-\udbff]$/.test(stem)) stem = stem.slice(0, -1);
    stem = stem.replace(/[. ]+$/, '');
  }
  return `${stem}${suffix}${ext}`;
}

/** A safe name's last segment numbered: "a (2).pdf"; a folder's number goes at its end. */
export function numberedName(name: string, n: number, folder = false): string {
  const slash = name.lastIndexOf('/') + 1;
  return name.slice(0, slash) + fit(name.slice(slash), ` (${n})`, !folder);
}

/**
 * The names entries are written under: each made safe, and a name used before (letter case aside, as Windows and
 * macOS see it) numbered ("a.pdf", then "a (2).pdf"). The archive's manifest uses the same names (review M20-06).
 */
export function uniqueEntryNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const base = safeEntryName(raw);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = numberedName(base, n);
    used.add(name.toLowerCase());
    return name;
  });
}

function dosTime(d: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const TOO_LARGE = 'The archive would be larger than 4 GB. Export fewer papers at a time.';

/** The archive as chunks, in order. Names are made safe and unique (a second "a.pdf" becomes "a (2).pdf"). */
export function zipStored<T = never>(entries: readonly ZipEntry<T>[]): (Uint8Array | T)[] {
  if (entries.length > MAX_ENTRIES) throw new ZipLimitError(`An archive holds at most ${MAX_ENTRIES.toLocaleString('en')} files. Export fewer papers at a time.`);
  const chunks: (Uint8Array | T)[] = [];
  const central: Uint8Array[] = [];
  const names = uniqueEntryNames(entries.map((e) => e.name));
  let offset = 0;
  for (const [i, e] of entries.entries()) {
    const nameBytes = utf8(names[i]!);
    const size = sizeOf(e.bytes);
    if (size >= LIMIT || offset >= LIMIT) throw new ZipLimitError(TOO_LARGE);
    // Summed only once its size is known to fit.
    const { crc, part } = 'part' in e.bytes ? e.bytes : { crc: crc32(e.bytes), part: e.bytes };
    const { time, date } = dosTime(e.modified ?? new Date(1980, 0, 1));
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, part);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true); // version made by
    dir.setUint16(6, 20, true);
    dir.setUint16(8, 0x0800, true);
    dir.setUint16(10, 0, true);
    dir.setUint16(12, time, true);
    dir.setUint16(14, date, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, size, true);
    dir.setUint32(24, size, true);
    dir.setUint16(28, nameBytes.length, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), nameBytes);
    offset += 30 + nameBytes.length + size;
  }
  const dirSize = central.reduce((n, c) => n + c.length, 0);
  if (offset >= LIMIT || dirSize >= LIMIT || offset + dirSize >= LIMIT) throw new ZipLimitError(TOO_LARGE);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  return [...chunks, ...central, new Uint8Array(end.buffer)];
}
