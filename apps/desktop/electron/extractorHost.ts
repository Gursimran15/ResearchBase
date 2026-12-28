/**
 * The extractor process (ADR 0008): a utilityProcess started by main with
 * code generation from strings disallowed and a heap limit. It receives one
 * port; each request names a PDF in the core's hash-addressed file store, which
 * it reads, checks against the hash and answers with the page text map. It has
 * no database, credentials or gateway; the core, not the interface, names the
 * files.
 */
import path from 'node:path';
import { extractPdf } from '@researchbase/core/pdf/extract';
import type { ExtractorReply, ExtractorRequest } from '@researchbase/core/pdf/extractor';
import { readStoredFile, UNREADABLE } from '@researchbase/core/pdf/storedFile';

const resources = { root: path.join(__dirname, 'pdfjs') };

interface Port {
  on(ev: 'message', fn: (e: { data: unknown }) => void): void;
  postMessage(m: unknown): void;
  start(): void;
}

process.parentPort.on('message', (e: { data: unknown; ports: Port[] }) => {
  if ((e.data as { type?: string })?.type !== 'port' || !e.ports[0]) return;
  const port = e.ports[0];
  let busy = false;
  port.on('message', (m) => {
    const req = m.data as ExtractorRequest;
    if (req?.type !== 'extract' || typeof req.id !== 'number' || typeof req.file?.path !== 'string' || typeof req.file?.hash !== 'string' || busy) return;
    busy = true;
    const bytes = readStoredFile(req.file);
    void (bytes ? extractPdf(bytes, resources) : Promise.resolve(UNREADABLE))
      .catch(() => ({ ok: false as const, code: 'failed' as const, message: 'The PDF could not be read.' }))
      .then((result) => {
        busy = false;
        port.postMessage({ type: 'result', id: req.id, result } satisfies ExtractorReply);
      });
  });
  port.start();
});
