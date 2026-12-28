/**
 * PDF.js in the renderer: the pinned version and the shared option set
 * (ADR 0008). The worker and PDF.js's resources are served from the
 * application's own origin; nothing is fetched from the network.
 */
import { getDocument, PDFWorker, version, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url';
import { PDFJS_DOCUMENT_OPTIONS, PDFJS_VERSION } from '@researchbase/domain/pdfjsOptions';

// `GlobalWorkerOptions.workerSrc` is deliberately not set: every document gets its own worker below, and a use of
// PDF.js without one fails instead of parsing on this thread.

const resourceBase = () => new URL('pdfjs/', document.baseURI).href;

export function pdfjsMatches(): boolean {
  return version === PDFJS_VERSION;
}

/**
 * Open PDF bytes for display. PDF.js takes the buffer over (it is transferred to the worker), so the caller must not
 * use `bytes` again; not copying them keeps one copy of the file in the window, not two (review M7-07).
 */
export function openPdf(bytes: Uint8Array): { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> } {
  const base = resourceBase();
  // A worker of our own for each document, handed to PDF.js as its port: PDF.js then never falls back to parsing on
  // this thread ("fake worker"), which it does silently when it cannot start a worker itself. A worker that fails
  // to start refuses the file instead (review M7-05).
  const worker = new Worker(workerUrl, { type: 'module', name: 'pdfjs' });
  // PDF.js's types allow no port, but its code takes a Worker (pdf.mjs, PDFWorker#initializeFromPort).
  const pdfWorker = new PDFWorker({ port: worker as never });
  let failed: (e: Error) => void = () => {};
  const workerFailed = new Promise<never>((_, reject) => { failed = reject; });
  // Only a failure to start is handled here, and kept out of the console as the refusal says it. Once the document is
  // open the listener goes: a later error of the worker reaches the console and the tests that watch it (review M8-07).
  const onError = (e: Event) => {
    e.preventDefault();
    failed(new Error('Its reader could not be started.'));
  };
  worker.addEventListener('error', onError);
  const task = getDocument({
    data: bytes,
    ...PDFJS_DOCUMENT_OPTIONS,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    // The window's policy grants no 'wasm-unsafe-eval' (D-53): PDF.js decodes JPEG 2000, JBIG2 and CCITT fax images
    // with its JavaScript decoders, imported from wasmUrl, instead of first trying WebAssembly and being refused
    // (review M7-06). CCITT Group 4 is shown by an Electron test (review M8-03); JPEG 2000 and JBIG2 are untested.
    useWasm: false,
    worker: pdfWorker,
  });
  task.promise.then(() => worker.removeEventListener('error', onError), () => undefined);
  let closed = false;
  const destroy = async () => {
    if (closed) return;
    closed = true;
    worker.removeEventListener('error', onError);
    await task.destroy().catch(() => undefined);
    pdfWorker.destroy();
    worker.terminate();
  };
  const promise = Promise.race([task.promise, workerFailed]).catch(async (e: unknown) => {
    await destroy();
    throw e;
  });
  return { promise, destroy };
}

/** Largest canvas in device pixels per page; above it the page is drawn at a lower resolution. */
export const MAX_CANVAS_PIXELS = 16_777_216;
