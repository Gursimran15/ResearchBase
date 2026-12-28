import { randomInt } from 'node:crypto';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

/** Larger pictures are refused: the window draws a marked part within these limits. */
export const PICTURE_BYTES = 3_000_000;
const SIDE = 4_096;
const PIXELS = 8_000_000;

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Bytes for each point: the window draws 8 bits a colour, with transparency or without, and nothing else is taken. */
const POINT: Record<number, number | undefined> = { 2: 3, 6: 4 };

/**
 * A PNG with nothing in it but its points, or null when it is none, is broken or is too large. Texts, times and
 * profiles are left out. The size is the real one: as many points as it says are in it, and not a byte more (review M35-02).
 */
export function plainPng(base64: string): { data: string; width: number; height: number } | null {
  if (base64.length > Math.ceil(PICTURE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
  const b = Buffer.from(base64, 'base64');
  if (!b.subarray(0, 8).equals(SIGNATURE)) return null;
  const out = [SIGNATURE];
  const points: Buffer[] = [];
  let size: { width: number; height: number; line: number } | null = null;
  let ended = false;
  for (let at = 8; at < b.length; ) {
    if (at + 12 > b.length) return null;
    const end = at + 12 + b.readUInt32BE(at);
    if (end > b.length) return null;
    const kind = b.toString('latin1', at + 4, at + 8);
    if (b.readUInt32BE(end - 4) !== crc32(b.subarray(at + 4, end - 4))) return null;
    const data = b.subarray(at + 8, end - 4);
    // The header is the first part and the only one of its kind.
    if ((kind === 'IHDR') !== (at === 8)) return null;
    if (kind === 'IHDR') {
      if (data.length !== 13) return null;
      const [width, height, point] = [data.readUInt32BE(0), data.readUInt32BE(4), POINT[data[9]!]];
      if (!width || !height || width > SIDE || height > SIDE || width * height > PIXELS || data[8] !== 8 || !point || data[10] || data[11] || data[12]) return null;
      size = { width, height, line: 1 + width * point };
    }
    if (kind === 'IDAT') points.push(data);
    if (kind === 'IHDR' || kind === 'IDAT' || kind === 'IEND') out.push(b.subarray(at, end));
    at = end;
    ended = kind === 'IEND';
    if (ended) break;
  }
  if (!size || !ended || !points.length) return null;
  const packed = Buffer.concat(points);
  try {
    const { buffer, engine } = inflateSync(packed, { maxOutputLength: size.height * size.line, info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    if (buffer.length !== size.height * size.line || engine.bytesWritten !== packed.length) return null;
  } catch {
    return null;
  }
  return { data: Buffer.concat(out).toString('base64'), width: size.width, height: size.height };
}

const COLOURS = { red: [220, 30, 30], green: [20, 160, 60], blue: [30, 70, 220], yellow: [250, 220, 20], black: [0, 0, 0], white: [255, 255, 255] } as const;
type Colour = keyof typeof COLOURS;

/**
 * A picture of two halves in colours taken at random: who names both has seen it. A model that reads only text would
 * guess them once in thirty times.
 */
export function testPicture(pick: (n: number) => number = randomInt): { data: string; left: Colour; right: Colour } {
  const names = Object.keys(COLOURS) as Colour[];
  const left = names.splice(pick(names.length), 1)[0]!;
  const right = names[pick(names.length)]!;
  const size = 224;
  const half = (c: Colour) => Buffer.concat(Array.from({ length: size / 2 }, () => Buffer.from(COLOURS[c])));
  const line = Buffer.concat([Buffer.from([0]), half(left), half(right)]);
  const chunk = (kind: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const png = Buffer.concat([SIGNATURE, chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => line)))), chunk('IEND', Buffer.alloc(0))]);
  return { data: png.toString('base64'), left, right };
}
