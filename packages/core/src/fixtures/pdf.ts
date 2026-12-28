/**
 * Synthetic PDF fixtures for E1 and the reader tests (TEST_PLAN, TC-RDR-02 and
 * TC-RDR-03 fixture classes). Every text is generated from a fixed synthetic
 * vocabulary; nothing comes from a real paper. The standard 14 fonts are
 * referenced, not embedded.
 */
import { createHash } from 'node:crypto';

export interface PageSpec {
  content: string;
  rotate?: number;
  mediaBox?: [number, number, number, number];
  cropBox?: [number, number, number, number];
}

export interface BuildOptions {
  info?: { title?: string; author?: string };
  /** Standard security handler, revision 2 (40-bit RC4), with this user password. */
  userPassword?: string;
  /** Fonts after the seven of every page, as F8, F9 …; `@S0`, `@S1` … in them name the streams below. */
  fonts?: string[];
  /** Stream objects the further fonts refer to, such as a Type3 font's glyph procedures. */
  streams?: string[];
}

/** Fonts available to every page: F1 Times (WinAnsi), F2 Times bold, F3 Helvetica, F4 Symbol, F5 Courier, F6 Times with StandardEncoding (ligature codes), F7 Times italic. */
const FONTS = [
  '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic /Encoding /WinAnsiEncoding >>',
];

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');

function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i]! + key[i % key.length]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
    out[k] = data[k]! ^ s[(s[i]! + s[j]!) & 255]!;
  }
  return out;
}

const md5 = (...parts: Uint8Array[]) => {
  const h = createHash('md5');
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
};
const padPw = (pw: string) => Buffer.concat([Buffer.from(pw, 'latin1'), PAD]).subarray(0, 32);

export function buildPdf(pages: PageSpec[], opts: BuildOptions = {}): Uint8Array {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const fontBase = 3;
  const fonts = [...FONTS, ...(opts.fonts ?? [])];
  const firstPage = fontBase + fonts.length;
  const streamBase = firstPage + pages.length * 2;
  const objects: (string | { dict: string; data: Uint8Array })[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const pageIds = pages.map((_, i) => firstPage + i * 2);
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  fonts.forEach((f, i) => (objects[fontBase + i] = f.replace(/@S(\d+)/g, (_, n: string) => `${streamBase + Number(n)} 0 R`)));
  const fontRes = fonts.map((_, i) => `/F${i + 1} ${fontBase + i} 0 R`).join(' ');
  pages.forEach((p, i) => {
    const mb = p.mediaBox ?? [0, 0, 612, 792];
    const extra = `${p.rotate ? ` /Rotate ${p.rotate}` : ''}${p.cropBox ? ` /CropBox [${p.cropBox.join(' ')}]` : ''}`;
    objects[pageIds[i]!] = `<< /Type /Page /Parent 2 0 R /MediaBox [${mb.join(' ')}]${extra} /Resources << /Font << ${fontRes} >> >> /Contents ${pageIds[i]! + 1} 0 R >>`;
    objects[pageIds[i]! + 1] = { dict: '', data: new Uint8Array(Buffer.from(p.content, 'latin1')) };
  });
  (opts.streams ?? []).forEach((s, i) => (objects[streamBase + i] = { dict: '', data: new Uint8Array(Buffer.from(s, 'latin1')) }));
  let infoId: number | null = null;
  if (opts.info && !opts.userPassword) {
    infoId = objects.length;
    objects[infoId] = `<< ${opts.info.title ? `/Title (${esc(opts.info.title)}) ` : ''}${opts.info.author ? `/Author (${esc(opts.info.author)}) ` : ''}/Producer (ResearchBase synthetic fixture) >>`;
  }

  // Encryption (R2): the file key encrypts every stream with a per-object key.
  let fileKey: Uint8Array | null = null;
  let encryptId: number | null = null;
  const id0 = md5(Buffer.from(`researchbase-fixture-${pages.length}`));
  if (opts.userPassword !== undefined) {
    const owner = md5(padPw(`${opts.userPassword}-owner`)).subarray(0, 5);
    const O = rc4(owner, padPw(opts.userPassword));
    const P = -44;
    const pBytes = new Uint8Array(4);
    new DataView(pBytes.buffer).setInt32(0, P, true);
    fileKey = md5(padPw(opts.userPassword), O, pBytes, id0).subarray(0, 5);
    const U = rc4(fileKey, PAD);
    encryptId = objects.length;
    objects[encryptId] = `<< /Filter /Standard /V 1 /R 2 /O <${Buffer.from(O).toString('hex')}> /U <${Buffer.from(U).toString('hex')}> /P ${P} >>`;
  }

  const chunks: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let length = chunks[0]!.length;
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = length;
    const o = objects[id]!;
    let body: Buffer;
    if (typeof o === 'string') {
      body = Buffer.from(`${id} 0 obj\n${o}\nendobj\n`, 'latin1');
    } else {
      let data = o.data;
      if (fileKey && id !== encryptId) {
        const objKey = md5(fileKey, new Uint8Array([id & 255, (id >> 8) & 255, (id >> 16) & 255, 0, 0])).subarray(0, 10);
        data = rc4(objKey, data);
      }
      body = Buffer.concat([Buffer.from(`${id} 0 obj\n<< /Length ${data.length} >>\nstream\n`, 'latin1'), Buffer.from(data), Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    }
    chunks.push(body);
    length += body.length;
  }
  const xref = length;
  let tail = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) tail += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  const idHex = Buffer.from(id0).toString('hex');
  tail += `trailer\n<< /Size ${objects.length} /Root 1 0 R${infoId ? ` /Info ${infoId} 0 R` : ''}${encryptId ? ` /Encrypt ${encryptId} 0 R` : ''} /ID [<${idHex}> <${idHex}>] >>\nstartxref\n${xref}\n%%EOF\n`;
  chunks.push(Buffer.from(tail, 'latin1'));
  return new Uint8Array(Buffer.concat(chunks));
}

// ---------------------------------------------------------------------------
// Synthetic text

const VOCAB = (
  'replica quorum consensus latency bound protocol message partition leader ' +
  'graph spectral partitioning eigenvector matrix cut balanced heuristic sample ' +
  'estimate variance model parameter evidence claim result method analysis ' +
  'theorem lemma proof assumption network node edge weight flow cost ' +
  'experiment baseline dataset synthetic measure error rate signal noise filter ' +
  'efficient robust adaptive careful simple stable linear optimal exploration'
).split(' ');

export function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

export function sentence(r: () => number, words = 8 + Math.floor(r() * 10)): string {
  const w = Array.from({ length: words }, () => VOCAB[Math.floor(r() * VOCAB.length)]!);
  w[0] = w[0]![0]!.toUpperCase() + w[0]!.slice(1);
  return `${w.join(' ')}.`;
}

/** Break text into lines of at most `width` characters; with `hyphenate`, long words at a line end are split with a hyphen. */
export function wrap(text: string, width: number, hyphenate = false): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= width) {
      line = candidate;
      continue;
    }
    const room = width - line.length - (line ? 2 : 1);
    if (hyphenate && word.length >= 7 && room >= 3 && word.length - room >= 3) {
      lines.push(`${line ? `${line} ` : ''}${word.slice(0, room)}-`);
      line = word.slice(room);
      continue;
    }
    if (line) lines.push(line);
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/** Lines placed one below another from (x, y) with the given leading. */
export function textBlock(font: string, size: number, x: number, y: number, leading: number, lines: string[]): string {
  return ['BT', `/${font} ${size} Tf`, `${leading} TL`, `${x} ${y} Td`, ...lines.map((l) => `(${esc(l)}) Tj T*`), 'ET'].join('\n');
}

function paragraphs(seed: number, count: number, sentences: number): string[] {
  const r = rng(seed);
  return Array.from({ length: count }, () => Array.from({ length: sentences }, () => sentence(r)).join(' '));
}

export interface Fixture {
  name: string;
  /** The TEST_PLAN fixture class. */
  cls: string;
  bytes: Uint8Array;
  /** Set for files that must be refused with a clear message. */
  expectError?: 'password' | 'invalid';
}

function singleColumnPages(paras: string[], linesPerPage = 48, width = 90): PageSpec[] {
  const lines = paras.flatMap((p) => [...wrap(p, width, true), '']);
  const pages: PageSpec[] = [];
  for (let i = 0; i < lines.length; i += linesPerPage) {
    pages.push({ content: textBlock('F1', 10, 72, 730, 13, lines.slice(i, i + linesPerPage)) });
  }
  return pages;
}

/** The E1 synthetic corpus. Deterministic: the same bytes on every run. */
export function e1Corpus(): Fixture[] {
  const out: Fixture[] = [];

  // Two columns with a footnote and hyphenated line ends.
  {
    const paras = paragraphs(11, 8, 5);
    const left = paras.slice(0, 4).flatMap((p) => [...wrap(p, 48, true), '']);
    const right = paras.slice(4).flatMap((p) => [...wrap(p, 48, true), '']);
    const pages: PageSpec[] = [];
    for (let i = 0; i < Math.max(left.length, right.length); i += 50) {
      pages.push({
        content: [
          textBlock('F2', 14, 72, 750, 16, i === 0 ? ['A synthetic two-column paper'] : []),
          textBlock('F1', 9.5, 72, 720, 12, left.slice(i, i + 50)),
          textBlock('F1', 9.5, 320, 720, 12, right.slice(i, i + 50)),
          textBlock('F1', 7, 72, 60, 8, [`1 Footnote: ${sentence(rng(99 + i))}`]),
        ].join('\n'),
      });
    }
    out.push({ name: 'two-column', cls: 'two columns, footnotes, hyphens', bytes: buildPdf(pages, { info: { title: 'A synthetic two-column paper' } }) });
  }

  // Ligatures through StandardEncoding codes 0xAE (fi) and 0xAF (fl) in F6.
  {
    const lig = (s: string) => esc(s).replace(/fi/g, '\\256').replace(/fl/g, '\\257');
    const lines = ['The first fine flow of efficient filters.', 'Reflections on fluid field files, briefly.', 'No ligature in this line at all.'];
    const content = ['BT', '/F6 12 Tf', '14 TL', '72 700 Td', ...lines.map((l) => `(${lig(l)}) Tj T*`), 'ET'].join('\n');
    out.push({ name: 'ligatures', cls: 'ligatures', bytes: buildPdf([{ content }]) });
  }

  // Inline and display mathematics: Symbol glyphs, superscripts by text rise, a centred display.
  {
    const content = [
      'BT /F1 11 Tf 72 700 Td (The bound holds for n ) Tj /F4 11 Tf (\\263) Tj /F1 11 Tf ( 4 and fails for x) Tj 3 Ts /F1 8 Tf (2) Tj 0 Ts /F1 11 Tf ( ) Tj /F4 11 Tf (-) Tj /F1 11 Tf ( 1 < 0.) Tj ET',
      'BT /F4 14 Tf 250 650 Td (\\345) Tj /F1 11 Tf ( w) Tj -2 Ts /F1 8 Tf (i) Tj 0 Ts /F1 11 Tf ( x) Tj -2 Ts /F1 8 Tf (i) Tj 0 Ts /F1 11 Tf ( = ) Tj /F4 11 Tf (a) Tj /F1 11 Tf ( + ) Tj /F4 11 Tf (b) Tj /F1 11 Tf (     \\(1\\)) Tj ET',
      'BT /F1 11 Tf 72 610 Td (The estimate is not unbiased when ) Tj /F4 11 Tf (s) Tj /F1 11 Tf ( is unknown.) Tj ET',
    ].join('\n');
    out.push({ name: 'math', cls: 'inline and display math', bytes: buildPdf([{ content }]) });
  }

  // A table of numbers, positioned cell by cell.
  {
    const r = rng(7);
    const rows = [['Method', 'Error', 'Time (s)', 'Memory'], ...Array.from({ length: 12 }, (_, i) => [`Variant ${i + 1}`, (r() * 0.1).toFixed(3), (r() * 100).toFixed(1), `${Math.floor(r() * 900 + 100)} MB`])];
    const cells = rows.flatMap((row, i) => row.map((c, j) => `BT /${i === 0 ? 'F2' : 'F1'} 10 Tf ${100 + j * 110} ${700 - i * 16} Td (${esc(c)}) Tj ET`));
    out.push({ name: 'table', cls: 'tables', bytes: buildPdf([{ content: [textBlock('F1', 10, 72, 730, 13, ['Table 1: Synthetic results.']), ...cells].join('\n') }]) });
  }

  // Content stream order differs from reading order (second column and lower lines first).
  {
    const paras = paragraphs(21, 2, 4);
    const a = wrap(paras[0]!, 48);
    const b = wrap(paras[1]!, 48);
    const content = [textBlock('F1', 10, 320, 720, 13, b), ...a.map((l, i) => ({ l, i })).reverse().map(({ l, i }) => `BT /F1 10 Tf 72 ${720 - i * 13} Td (${esc(l)}) Tj ET`)].join('\n');
    out.push({ name: 'reordered', cls: 'reordered streams', bytes: buildPdf([{ content }]) });
  }

  // Rotation and crop offsets.
  {
    const r = rng(31);
    const pages: PageSpec[] = [
      { rotate: 90, content: textBlock('F1', 11, 72, 700, 14, wrap(sentence(r, 30), 70)) },
      { content: `BT /F1 12 Tf 0.866 0.5 -0.5 0.866 150 300 Tm (${esc(sentence(r, 10))}) Tj ET\n${textBlock('F1', 11, 72, 700, 14, wrap(sentence(r, 20), 70))}` },
      { mediaBox: [-50, -40, 562, 752], cropBox: [0, 0, 500, 700], content: textBlock('F1', 11, 30, 650, 14, wrap(sentence(r, 25), 60)) },
      { rotate: 270, mediaBox: [0, 0, 792, 612], content: textBlock('F1', 11, 72, 540, 14, wrap(sentence(r, 25), 90)) },
    ];
    out.push({ name: 'rotation-crop', cls: 'rotation, crop offsets', bytes: buildPdf(pages) });
  }

  // A scanned page stand-in: a grey area with an invisible text layer, including OCR-like errors.
  {
    const lines = ['Tbe rcsult of tlie scanned page is noisy.', 'Some w0rds are misread by the 0CR engine.', sentence(rng(41))];
    const content = ['0.85 g 60 560 480 180 re f 0 g', 'BT 3 Tr /F1 11 Tf 14 TL 72 700 Td', ...lines.map((l) => `(${esc(l)}) Tj T*`), 'ET'].join('\n');
    out.push({ name: 'ocr-layer', cls: 'scans, bad OCR', bytes: buildPdf([{ content }]) });
  }

  // Run 5 M3: what else makes text hard to select (REQ-RDR-14). A Type3 font whose glyph names mean nothing and that has
  // no ToUnicode, between two lines that can be read.
  {
    const glyph = '500 0 0 0 450 700 d1\n0 0 450 700 re f';
    const type3 = '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 500 700] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /q7 @S0 /q8 @S1 >> /Encoding << /Type /Encoding /Differences [65 /q7 /q8] >> /FirstChar 65 /LastChar 66 /Widths [500 500] >>';
    const content = [textBlock('F1', 12, 72, 700, 14, ['A readable line above the symbols.']), 'BT /F8 12 Tf 72 670 Td (ABBA BAAB AB) Tj ET', textBlock('F1', 12, 72, 640, 14, ['A readable line below the symbols.'])].join('\n');
    out.push({ name: 'type3-no-unicode', cls: 'a font without Unicode mapping', bytes: buildPdf([{ content }], { fonts: [type3], streams: [glyph, glyph] }) });
  }
  // Another encoding: MacRoman, with é (0x8E), ü (0x9F) and ñ (0x96).
  {
    const macRoman = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /MacRomanEncoding >>';
    const content = ['BT /F8 12 Tf 14 TL 72 700 Td', '(Caf\\216 and na\\237ve words.) Tj T*', '(Ma\\226ana is a plain line.) Tj T*', '(A line in plain letters.) Tj T*', 'ET'].join('\n');
    out.push({ name: 'mac-roman', cls: 'another encoding', bytes: buildPdf([{ content }], { fonts: [macRoman] }) });
  }
  // A page with nothing but a picture, as a scan without a text layer, and a page of text after it.
  out.push({ name: 'image-only', cls: 'image-only page', bytes: buildPdf([{ content: '0.3 g 72 300 468 400 re f 0 g' }, { content: textBlock('F1', 12, 72, 700, 14, ['The second page has text.']) }]) });
  // Cells that repeat the same string: a search for the string cannot tell them apart.
  {
    const cells = Array.from({ length: 4 }, (_, i) => `BT /F1 10 Tf 100 ${700 - i * 16} Td (0.5) Tj ET BT /F1 10 Tf 200 ${700 - i * 16} Td (0.5) Tj ET`);
    out.push({ name: 'repeated-cells', cls: 'repeated tokens', bytes: buildPdf([{ content: cells.join('\n') }]) });
  }
  // Two short pages, for a selection that crosses from one to the other.
  out.push({ name: 'two-pages', cls: 'selection across pages', bytes: buildPdf([{ content: textBlock('F1', 12, 72, 120, 14, ['First page, its last line.']) }, { content: textBlock('F1', 12, 72, 740, 14, ['Second page, its first line.']) }]) });

  // A long document.
  out.push({ name: 'long-320', cls: '300-plus pages', bytes: buildPdf(singleColumnPages(paragraphs(51, 3100, 3))) });

  // Two versions of one paper: v2 adds an opening paragraph (pagination changes), removes one and keeps a repeated sentence.
  {
    const base = paragraphs(61, 30, 4);
    const repeated = 'The same sentence appears twice in this paper.';
    base[3] = `${base[3]} ${repeated}`;
    base[20] = `${repeated} ${base[20]}`;
    const v2 = [paragraphs(62, 1, 6)[0]!, ...base.slice(0, 10), ...base.slice(11)];
    out.push({ name: 'paper-v1', cls: 'version 1', bytes: buildPdf(singleColumnPages(base), { info: { title: 'Synthetic paper, version 1' } }) });
    out.push({ name: 'paper-v2', cls: 'changed pagination, removed paragraph, repeated quote', bytes: buildPdf(singleColumnPages(v2), { info: { title: 'Synthetic paper, version 2' } }) });
  }

  out.push({ name: 'encrypted', cls: 'password-protected', bytes: buildPdf([{ content: textBlock('F1', 12, 72, 700, 14, ['Secret synthetic text.']) }], { userPassword: 'synthetic' }), expectError: 'password' });
  {
    const good = buildPdf(singleColumnPages(paragraphs(71, 6, 4)));
    out.push({ name: 'truncated', cls: 'malformed', bytes: good.subarray(0, Math.floor(good.length * 0.4)), expectError: 'invalid' });
  }
  return out;
}
