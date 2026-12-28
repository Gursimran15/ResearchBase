import { extractPdf, type ExtractResult } from './extract';
import type { Extractor } from './extractor';
import { readStoredFile, UNREADABLE, type StoredFile } from './storedFile';

/** Runs extraction on this thread: for tests and command-line tools only, never in the application's core. */
export class InProcessExtractor implements Extractor {
  calls = 0;
  constructor(private readonly resourcesRoot: string) {}
  async extract(file: StoredFile): Promise<ExtractResult> {
    this.calls++;
    const bytes = readStoredFile(file);
    return bytes ? extractPdf(bytes, { root: this.resourcesRoot }) : UNREADABLE;
  }
  close(): void {}
}
