import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DetectedMetadata } from '@researchbase/domain/pdfmeta';

/** A fresh temporary directory for one test, removed afterwards by the returned function. */
export function tempDir(prefix = 'rb-core-'): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) };
}

/** An image drawn on a page of `syntheticPdf`: its dictionary entries (without /Length), its encoded bytes, its box. */
export interface SyntheticImage {
  /** 1-based page. */
  page: number;
  dict: string;
  data: Uint8Array;
  /** x, y, width, height in PDF points from the bottom left. */
  box: readonly [number, number, number, number];
}

/**
 * A hand-encoded CCITT Group 4 image (review M8-03), written without an encoder: every row of an all-white image is the
 * one-bit vertical-0 code against the all-white reference line, then the end-of-block code (two EOLs). With
 * /BlackIs1 true the decoded white is drawn black, so the image is a solid dark square when, and only when, it is
 * decoded. With `twoTone`, its left half is dark and its right half light.
 */
export function ccittG4Square(page: number, box: SyntheticImage['box'], size = 64, twoTone = false): SyntheticImage {
  // Two-tone (review M9-09): the first row is horizontal mode (001), a white run of 32 (00011011) and a black run of 32
  // (000001101010), codes from ITU-T T.4 tables 2 and 3; every later row repeats it, two vertical-0 codes (one per
  // change of colour). Decoded, the left half is drawn dark and the right half light: both kinds of run and both
  // modes are decoded, not only the one code a solid square needs.
  if (twoTone && size !== 64) throw new Error('the two-tone image is 64 pixels wide');
  const rows = twoTone ? '001' + '00011011' + '000001101010' + '11'.repeat(size - 1) : '1'.repeat(size);
  const bits = rows + '000000000001'.repeat(2);
  const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const data = new Uint8Array(padded.length / 8);
  for (let i = 0; i < data.length; i++) data[i] = parseInt(padded.slice(i * 8, i * 8 + 8), 2);
  return {
    page,
    box,
    dict: `/Type /XObject /Subtype /Image /Width ${size} /Height ${size} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns ${size} /Rows ${size} /BlackIs1 true >>`,
    data,
  };
}

/**
 * A small, valid synthetic PDF (one page per entry of `pages`, Helvetica text, correct cross-reference offsets).
 * Synthetic test data only; no external document is used. `right`: the lines of a second column, per page.
 */
export function syntheticPdf(pages: string[][], info: { title?: string; author?: string } = {}, opts: { rotate?: readonly (0 | 90 | 180 | 270)[]; images?: readonly SyntheticImage[]; right?: readonly string[][] } = {}): Uint8Array {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const objects: string[] = [];
  const pageIds: number[] = [];
  const n = pages.length;
  // 1 catalog, 2 pages, 3 font, 4 info, then per page: page object, content stream.
  for (let i = 0; i < n; i++) pageIds.push(5 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(' ')}] /Count ${n} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objects[4] = `<< ${info.title ? `/Title (${esc(info.title)}) ` : ''}${info.author ? `/Author (${esc(info.author)}) ` : ''}/Producer (ResearchBase synthetic test) >>`;
  const images = opts.images ?? [];
  images.forEach((im, k) => {
    objects[5 + n * 2 + k] = `<< ${im.dict} /Length ${im.data.length} >>\nstream\n${Buffer.from(im.data).toString('latin1')}\nendstream`;
  });
  pages.forEach((lines, i) => {
    const mine = images.map((im, k) => ({ im, id: 5 + n * 2 + k, name: `/Im${k}` })).filter((x) => x.im.page === i + 1);
    const draw = mine.map(({ im, name }) => `q ${im.box[2]} 0 0 ${im.box[3]} ${im.box[0]} ${im.box[1]} cm ${name} Do Q`);
    const xobjects = mine.length ? ` /XObject << ${mine.map(({ id, name }) => `${name} ${id} 0 R`).join(' ')} >>` : '';
    const stream = [...draw, 'BT', '/F1 12 Tf', '72 720 Td', '14 TL', ...lines.map((l) => `(${esc(l)}) Tj T*`), 'ET', ...(opts.right?.[i] ? ['BT', '/F1 12 Tf', '330 720 Td', '14 TL', ...opts.right[i].map((l) => `(${esc(l)}) Tj T*`), 'ET'] : [])].join('\n');
    objects[5 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]${opts.rotate?.[i] ? ` /Rotate ${opts.rotate[i]}` : ''} /Resources << /Font << /F1 3 0 R >>${xobjects} >> /Contents ${6 + i * 2} 0 R >>`;
    objects[6 + i * 2] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });
  let out = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = Buffer.byteLength(out, 'latin1');
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

/** What an extraction found, for a stand-in of the extractor. */
export const detected = (o: Partial<DetectedMetadata>): DetectedMetadata => ({
  title: null, titleSource: null, authors: [], authorsSource: null, doi: null, arxivId: null, year: null, venue: null, volume: null, number: null, pages: null, entryType: null, status: null, unsure: {}, ...o,
});
