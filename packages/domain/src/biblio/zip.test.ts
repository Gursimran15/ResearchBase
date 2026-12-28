import { crc32, crc32Async, MAX_ENTRIES, safeEntryName, uniqueEntryNames, utf8, zipStored, ZipLimitError } from './zip';

/** Joins the chunks, then reads the archive back through its central directory, checking every entry's CRC. */
function unzip(chunks: Uint8Array[]): { name: string; bytes: Uint8Array }[] {
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  const v = new DataView(all.buffer);
  const end = all.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const out: { name: string; bytes: Uint8Array }[] = [];
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    expect(v.getUint16(p + 8, true) & 0x0800).toBe(0x0800);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const local = v.getUint32(p + 42, true);
    const name = decodeURIComponent(Array.from(all.subarray(p + 46, p + 46 + nameLen), (b) => `%${b.toString(16).padStart(2, '0')}`).join(''));
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    const localNameLen = v.getUint16(local + 26, true);
    const bytes = all.subarray(local + 30 + localNameLen, local + 30 + localNameLen + size);
    expect(crc32(bytes)).toBe(v.getUint32(p + 16, true));
    out.push({ name, bytes });
    p += 46 + nameLen;
  }
  return out;
}

describe('portable ZIP archives (REQ-EXP-05)', () => {
  it('computes the standard CRC-32 and UTF-8', () => {
    expect(crc32(utf8('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
    expect(Array.from(utf8('aé€😀'))).toEqual([0x61, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]);
    expect(Array.from(utf8('\ud800x'))).toEqual([0xef, 0xbf, 0xbd, 0x78]);
  });

  it('stores entries that read back byte for byte, with Unicode names', () => {
    const pdf = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31) % 256);
    const back = unzip(zipStored([
      { name: 'references.bib', bytes: utf8('@article{a, title={Ü}}') },
      { name: 'files/Müller 2024/paper.pdf', bytes: pdf },
      { name: 'empty.txt', bytes: new Uint8Array() },
    ]));
    expect(back.map((e) => e.name)).toEqual(['references.bib', 'files/Müller 2024/paper.pdf', 'empty.txt']);
    expect(back[1]!.bytes).toEqual(pdf);
    expect(back[2]!.bytes).toHaveLength(0);
  });

  it('never names a path outside the folder it is unpacked into, and keeps names unique', () => {
    expect(safeEntryName('../../etc/passwd')).toBe('etc/passwd');
    expect(safeEntryName('/abs/x.pdf')).toBe('abs/x.pdf');
    expect(safeEntryName('C:\\Users\\x\\a.pdf')).toBe('C_/Users/x/a.pdf');
    expect(safeEntryName('a/./b/../c')).toBe('a/b/c');
    expect(safeEntryName('what? <a>|b*.pdf')).toBe('what_ _a__b_.pdf');
    expect(safeEntryName('trailing. ')).toBe('trailing');
    expect(safeEntryName('..')).toBe('file');
    const names = unzip(zipStored([{ name: 'a.pdf', bytes: utf8('1') }, { name: 'A.pdf', bytes: utf8('2') }, { name: 'a.pdf', bytes: utf8('3') }, { name: 'notes', bytes: utf8('4') }, { name: 'notes', bytes: utf8('5') }])).map((e) => e.name);
    expect(names).toEqual(['a.pdf', 'A (2).pdf', 'a (3).pdf', 'notes', 'notes (2)']);
  });

  it('refuses more entries than an archive without ZIP64 holds: 0xFFFF itself announces ZIP64 (review M20-09)', () => {
    expect(MAX_ENTRIES).toBe(0xfffe);
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i}`, bytes: new Uint8Array() }));
    expect(() => zipStored(many(0xffff))).toThrow(ZipLimitError);
    expect(() => zipStored(many(0x10000))).toThrow(ZipLimitError);
    const most = unzip(zipStored(many(0xfffe)));
    expect(most).toHaveLength(0xfffe);
  });

  it('refuses a file of 4 GiB less one byte, the size that announces ZIP64 (review M20-09)', () => {
    // A view whose length is the limit; its bytes are never read, as the size is checked first.
    const huge = { length: 0xffff_ffff } as unknown as Uint8Array;
    expect(() => zipStored([{ name: 'big.pdf', bytes: huge }])).toThrow(ZipLimitError);
  });

  it('keeps Windows device names and cut names that end in a dot or space out of the archive (review M20-09)', () => {
    for (const n of ['CON', 'con.pdf', 'Aux.txt', 'NUL', 'com1.pdf', 'LPT9', 'COM\u00b9.pdf', 'conin$']) expect(safeEntryName(`a/${n}`)).toBe(`a/_${n}`);
    for (const n of ['console.pdf', 'auxiliary', 'nul-results.pdf', 'com10.pdf']) expect(safeEntryName(n)).toBe(n);
    // Cut at 100 characters where the 100th is a dot or space: the cut name loses them.
    expect(safeEntryName(`${'a'.repeat(98)}. tail of it`)).toBe('a'.repeat(98));
    expect(safeEntryName(`${'a'.repeat(95)}. tail.pdf`)).toBe(`${'a'.repeat(95)}.pdf`);
    expect(safeEntryName(`${'b'.repeat(150)}.pdf`)).toHaveLength(100);
    // Idempotent, so names made safe once are written as they are.
    for (const n of ['CON.pdf', `${'a'.repeat(98)}. x`, 'what? <a>', `con.${'x'.repeat(120)}`, `${'\ud83d\ude00'.repeat(60)}.pdf`]) expect(safeEntryName(safeEntryName(n))).toBe(safeEntryName(n));
  });

  it('keeps the extension of a long name, and makes room for its number (review M21-10)', () => {
    const long = `${'b'.repeat(150)}.pdf`;
    const names = uniqueEntryNames([`papers/x/${long}`, `papers/x/${long}`, `papers/x/${long.toUpperCase()}`]);
    expect(names).toEqual([`papers/x/${'b'.repeat(96)}.pdf`, `papers/x/${'b'.repeat(92)} (2).pdf`, `papers/x/${'B'.repeat(92)} (3).PDF`]);
    // The writer applies the same rule to the names it is given: nothing changes the second time.
    expect(uniqueEntryNames(names)).toEqual(names);
    expect(utf8(safeEntryName(`${'\ud83d\ude00'.repeat(60)}.pdf`)).join(',')).not.toContain('239,191,189');
  });

  it('sums a large file in slices with pauses between them, and takes one kept elsewhere as it is (review M20-09, M31-01)', async () => {
    const big = Uint8Array.from({ length: 9 * 1024 * 1024 }, (_, i) => (i * 7) % 251);
    let pauses = 0;
    const crc = await crc32Async(big, async () => { pauses++; });
    expect([crc, pauses]).toEqual([crc32(big), 2]);
    expect(await crc32Async(new Uint8Array(0), async () => { pauses++; })).toBe(crc32(new Uint8Array(0)));
    const whole = [{ name: 'big.pdf', bytes: big }, { name: 'small.txt', bytes: utf8('x') }];
    const elsewhere = { the: 'blob' };
    const chunks = zipStored<typeof elsewhere>([{ name: 'big.pdf', bytes: { size: big.length, crc, part: elsewhere } }, whole[1]!]);
    expect(chunks[2]).toBe(elsewhere);
    const filled = chunks.map((c) => (c === elsewhere ? big : (c as Uint8Array)));
    expect(filled).toEqual(zipStored(whole));
    expect(unzip(filled)[0]!.bytes).toEqual(big);
    expect(() => zipStored([{ name: 'a', bytes: { size: 0xffff_ffff, crc, part: elsewhere } }])).toThrow(ZipLimitError);
  });
});
