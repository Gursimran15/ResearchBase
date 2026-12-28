/**
 * The one PDF.js version and option set used by the renderer and by the
 * extractor (ADR 0008: "one pinned PDF.js version and option set"; E1 compares
 * their text). Plain data, so both sides import it without importing PDF.js.
 */
export const PDFJS_VERSION = '6.5.438';

/** Options for `getDocument` that both sides pass unchanged. */
export const PDFJS_DOCUMENT_OPTIONS = {
  /** No XFA forms; PDF.js runs no document scripts through `getDocument`, and no scripting manager is installed. */
  enableXfa: false,
  /** Fonts come from the PDF or the bundled standard font data, never from the system. */
  useSystemFonts: false,
  /** Resources are read through the caller's loader, never fetched by the worker. */
  useWorkerFetch: false,
  /** Recover from damaged content streams where PDF.js can. */
  stopAtErrors: false,
  /** Image size cap in pixels; larger images are skipped. */
  maxImageSize: 64 * 1024 * 1024,
  /** Errors only. */
  verbosity: 0,
} as const;

/** Options for `getTextContent` / `streamTextContent` (rule rb-text-1). */
export const PDFJS_TEXT_OPTIONS = { includeMarkedContent: false, disableNormalization: false } as const;

/** Limits for extraction of one untrusted file (ADR 0008: time and memory limits). */
export const EXTRACT_LIMITS = {
  maxBytes: 512 * 1024 * 1024,
  maxPages: 5000,
  /** Text beyond this many characters is not extracted; the map records where it stopped. */
  maxTextChars: 30_000_000,
  /** Wall-clock limit inside the extractor; the core also stops the process after `killAfterMs`. */
  maxMs: 120_000,
  killAfterMs: 150_000,
  /** V8 old-space limit of the extractor (in MB). */
  heapMb: 1536,
} as const;
