// PDF.js ships no type declarations for its worker module; the extractor only hands the module object to PDF.js.
declare module 'pdfjs-dist/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
