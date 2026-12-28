/// <reference path="./pdfjs-worker.d.ts" />
/**
 * PDF text extraction for the extractor process (ADR 0008): PDF.js with the
 * shared option set, run on bytes only. No database, no credentials, no
 * gateway; the only files it reads are PDF.js's own resources (CMaps, standard
 * font data, WebAssembly decoders) from one read-only folder.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getDocument, InvalidPDFException, PasswordException, version as pdfjsVersion } from 'pdfjs-dist';
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs';
import { detectMetadata, type DetectedMetadata, type Embedded } from '@researchbase/domain/pdfmeta';
import { EXTRACT_LIMITS, PDFJS_DOCUMENT_OPTIONS, PDFJS_TEXT_OPTIONS, PDFJS_VERSION } from '@researchbase/domain/pdfjsOptions';
import { buildPageText, PAGE_TEXT_SCHEMA, TEXT_RULE, type PageText, type PageTextMap, type PdfTextItem } from '@researchbase/domain/pdftext';

// PDF.js runs its worker code on this thread (its "fake worker"); the process is the isolation boundary.
(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

export type ExtractFailure = 'password' | 'invalid' | 'too-large' | 'failed';

export type ExtractResult =
  | { ok: true; map: PageTextMap; metadata: DetectedMetadata; /** What the file says about itself. */ embedded?: Embedded; ms: number }
  | { ok: false; code: ExtractFailure; message: string };

const SAFE_NAME = /^[A-Za-z0-9_.-]{1,120}$/;

/** Reads PDF.js resources from local folders; refuses any name that could leave them. */
class LocalResourceFactory {
  private readonly dirs: Record<string, string | null>;
  constructor(opts: { cMapUrl: string | null; standardFontDataUrl: string | null; wasmUrl: string | null }) {
    this.dirs = { cMapUrl: opts.cMapUrl, standardFontDataUrl: opts.standardFontDataUrl, wasmUrl: opts.wasmUrl };
  }
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const dir = this.dirs[kind];
    if (!dir) throw new Error(`no ${kind} folder`);
    if (!SAFE_NAME.test(filename) || filename.startsWith('.')) throw new Error(`refused resource name ${JSON.stringify(filename)}`);
    return new Uint8Array(await readFile(path.join(dir, filename)));
  }
}

export interface ResourceDirs {
  /** Folder holding PDF.js's `cmaps/`, `standard_fonts/` and `wasm/`. */
  root: string;
}

/** The folder of the installed pdfjs-dist package, for tests and development. */
export function pdfjsPackageDir(): string {
  return path.dirname(path.dirname(new URL(import.meta.resolve('pdfjs-dist')).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
}

export async function extractPdf(bytes: Uint8Array, res: ResourceDirs, limits: Partial<Record<keyof typeof EXTRACT_LIMITS, number>> = {}): Promise<ExtractResult> {
  const lim = { ...EXTRACT_LIMITS, ...limits };
  const started = Date.now();
  if (pdfjsVersion !== PDFJS_VERSION) return { ok: false, code: 'failed', message: `PDF.js ${pdfjsVersion} is installed; ${PDFJS_VERSION} is required.` };
  if (bytes.byteLength > lim.maxBytes) return { ok: false, code: 'too-large', message: `The file is larger than ${Math.round(lim.maxBytes / 2 ** 20)} MB.` };
  const dir = (sub: string) => `${path.join(res.root, sub)}${path.sep === '\\' ? '\\' : '/'}`.replace(/\\/g, '/');
  let task: ReturnType<typeof getDocument>;
  try {
    task = getDocument({
      // PDF.js takes ownership of the buffer and refuses Node's Buffer subclass: give it a plain copy.
      data: new Uint8Array(bytes),
      ...PDFJS_DOCUMENT_OPTIONS,
      cMapUrl: dir('cmaps'),
      cMapPacked: true,
      standardFontDataUrl: dir('standard_fonts'),
      wasmUrl: dir('wasm'),
      BinaryDataFactory: LocalResourceFactory,
      disableFontFace: true,
      isOffscreenCanvasSupported: false,
    } as Parameters<typeof getDocument>[0]);
  } catch (e) {
    return { ok: false, code: 'failed', message: `The PDF reader could not open the file: ${e instanceof Error ? e.message.slice(0, 200) : 'unknown error'}.` };
  }
  try {
    const doc = await task.promise;
    const pageCount = doc.numPages;
    const pages: PageText[] = [];
    let chars = 0;
    let truncated: PageTextMap['truncated'];
    for (let n = 1; n <= pageCount; n++) {
      if (n > lim.maxPages) {
        truncated = { reason: `more than ${lim.maxPages} pages`, afterPage: n - 1 };
        break;
      }
      if (Date.now() - started > lim.maxMs) {
        truncated = { reason: `extraction took longer than ${Math.round(lim.maxMs / 1000)} s`, afterPage: n - 1 };
        break;
      }
      const page = await doc.getPage(n);
      const content = await page.getTextContent(PDFJS_TEXT_OPTIONS);
      const items = content.items.filter((i): i is typeof i & PdfTextItem => 'str' in i);
      const p = buildPageText(n, [...page.view], page.rotate, items);
      page.cleanup();
      chars += p.text.length;
      if (chars > lim.maxTextChars) {
        truncated = { reason: `more than ${lim.maxTextChars} characters of text`, afterPage: n - 1 };
        break;
      }
      pages.push(p);
    }
    const map: PageTextMap = { schema: PAGE_TEXT_SCHEMA, rule: TEXT_RULE, extractor: { library: 'pdfjs-dist', version: pdfjsVersion }, pageCount, pages, ...(truncated ? { truncated } : {}) };
    const meta = await doc.getMetadata().catch(() => null);
    // The information dictionary, and the newer XMP beside it, whose names PDF.js gives in small letters ("dc:title").
    const embedded: Embedded = { ...((meta?.info ?? {}) as Record<string, unknown>), xmp: Object.fromEntries((meta?.metadata as Iterable<[string, string | string[]]> | null) ?? []) };
    return { ok: true, map, metadata: detectMetadata(embedded, map), embedded, ms: Date.now() - started };
  } catch (e) {
    if (e instanceof PasswordException) return { ok: false, code: 'password', message: 'The PDF is password-protected. Remove the password in another program and import it again.' };
    if (e instanceof InvalidPDFException) return { ok: false, code: 'invalid', message: 'The file is not a readable PDF.' };
    return { ok: false, code: 'failed', message: 'The PDF could not be read.' };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
