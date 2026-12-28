import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { PICTURE_BYTES, plainPng, testPicture } from './picture';

/** A part of a PNG, with its checksum. */
function chunk(kind: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
  const [n, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  n.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([n, body, sum]);
}
const real = () => Buffer.from(testPicture().data, 'base64');
const b64 = (b: Buffer) => b.toString('base64');
function header(w: number, h: number): Buffer {
  const b = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0]);
  b.writeUInt32BE(w, 0);
  b.writeUInt32BE(h, 4);
  return chunk('IHDR', b);
}
/** A picture of one colour. */
const made = (w: number, h: number, o: { points?: Buffer | undefined } = {}) =>
  Buffer.concat([real().subarray(0, 8), header(w, h), chunk('IDAT', deflateSync(o.points ?? Buffer.alloc(h * (1 + w * 3)))), chunk('IEND', Buffer.alloc(0))]);

describe('a picture on its way to a model', () => {
  it('keeps its points and size, and nothing written into it beside them', () => {
    const png = real();
    const told = Buffer.concat([png.subarray(0, 33), chunk('tEXt', Buffer.from('Author\0a synthetic name')), png.subarray(33), Buffer.from('after the end')]);
    const out = plainPng(b64(told))!;
    expect(out).toMatchObject({ width: 224, height: 224, data: b64(png) });
    expect(Buffer.from(out.data, 'base64').includes('synthetic name')).toBe(false);
    expect(Buffer.from(out.data, 'base64').includes('after the end')).toBe(false);
  });

  it('is refused when it is no PNG, is broken, has no points or is too large', () => {
    const png = real();
    const sized = (w: number, h: number) => made(w, h, { points: w * h <= 8_000_000 && w <= 5_000 ? undefined : Buffer.alloc(10) });
    const flipped = Buffer.from(png);
    flipped[50] = flipped[50]! ^ 1;
    expect(plainPng(b64(sized(4_096, 1_000)))).not.toBeNull();
    for (const bad of [
      '', 'not base64 at all', b64(Buffer.from('%PDF-1.7 a file that is no picture')), b64(png.subarray(0, 60)), b64(flipped),
      b64(Buffer.concat([png.subarray(0, 33), chunk('IEND', Buffer.alloc(0))])), b64(png.subarray(0, png.length - 12)),
      b64(sized(0, 10)), b64(sized(5_000, 10)), b64(sized(4_000, 4_000)), 'A'.repeat(Math.ceil(PICTURE_BYTES / 3) * 4 + 4),
      // Whole and small to look at, with far too much in it.
      b64(Buffer.concat([png.subarray(0, png.length - 12), chunk('IDAT', Buffer.alloc(PICTURE_BYTES)), chunk('IEND', Buffer.alloc(0))])),
    ]) expect(plainPng(bad)).toBeNull();
  });

  it('has the size it says: the header comes first, once, and as many points as it names follow, and no more (review M35-02)', () => {
    const [head, end] = [header(1, 1), chunk('IEND', Buffer.alloc(0))];
    const idat = (b: Buffer) => chunk('IDAT', b);
    const one = idat(deflateSync(Buffer.alloc(4)));
    const file = (...parts: Buffer[]) => plainPng(b64(Buffer.concat([real().subarray(0, 8), ...parts])));
    expect(file(head, one, end)).toMatchObject({ width: 1, height: 1 });
    expect(file(chunk('IHDR', Buffer.from([0, 0, 0, 2, 0, 0, 0, 1, 8, 6, 0, 0, 0])), idat(deflateSync(Buffer.alloc(9))), end)).toMatchObject({ width: 2, height: 1 });
    // In two parts, as a window writes a larger one.
    const packed = deflateSync(Buffer.alloc(4));
    expect(file(head, idat(packed.subarray(0, 3)), idat(packed.subarray(3)), end)).not.toBeNull();
    const huge = header(60_000, 60_000);
    const bad: Record<string, Buffer[]> = {
      'a text that looks like a small header before the real one': [chunk('tEXt', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])), huge, one, end],
      'two headers': [head, huge, one, end], 'the same header twice': [head, head, one, end], 'a header after the points': [head, one, huge, end], 'a longer header': [chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0])), one, end],
      'more points than it says': [head, idat(deflateSync(Buffer.alloc(5))), end], 'fewer': [head, idat(deflateSync(Buffer.alloc(3))), end],
      'something behind the points': [head, idat(Buffer.concat([deflateSync(Buffer.alloc(4)), Buffer.from('a synthetic name')])), end],
      'points that cannot be read': [head, idat(Buffer.from('no points')), end], 'a palette': [chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 3, 0, 0, 0])), chunk('PLTE', Buffer.alloc(3)), idat(deflateSync(Buffer.alloc(2))), end],
      'lines in another order': [chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 1])), one, end], 'sixteen bits in the header, eight in the points': [chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 16, 2, 0, 0, 0])), one, end], 'sixteen bits': [chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 16, 2, 0, 0, 0])), idat(deflateSync(Buffer.alloc(7))), end],
      'no end': [head, one],
    };
    for (const [what, parts] of Object.entries(bad)) expect([what, file(...parts)]).toEqual([what, null]);
  });

  it('for the test of a model has two halves of different colours', () => {
    const { data, left, right } = testPicture((n) => n - 1);
    expect([left, right]).toEqual(['white', 'black']);
    const b = Buffer.from(data, 'base64');
    const idat = b.indexOf('IDAT');
    const line = inflateSync(b.subarray(idat + 4, idat + 4 + b.readUInt32BE(idat - 4))).subarray(0, 1 + 224 * 3);
    expect([...line.subarray(1, 4)]).toEqual([255, 255, 255]);
    expect([...line.subarray(-3)]).toEqual([0, 0, 0]);
    for (let i = 0; i < 50; i++) { const p = testPicture(); expect(p.left).not.toBe(p.right); }
  });
});
