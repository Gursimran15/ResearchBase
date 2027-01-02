import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { WorkView } from '@researchbase/domain/client';
import type { Id } from '@researchbase/domain/types';
import type { PaperPart } from '@researchbase/domain/wiki/portable';
import type { RemoteCore } from '../../remote/remoteCore';
import { regionPicture } from '../reader/pdf/regionPicture';

type Source = Pick<RemoteCore, 'readVersion' | 'groupOpenVersion'>;

/** Pictures drawn before, the latest last. A page that shows ten parts draws them once, not at every change of its text. */
const drawn = new Map<string, string>();
const KEPT = 24;
/** One file is open at a time, and for a while after the last part, because a page often shows several of one paper. */
let open: { versionId: Id; proxy: PDFDocumentProxy; close: () => Promise<void>; internalOnly: boolean } | null = null;
let closing: ReturnType<typeof setTimeout> | undefined;
const IDLE_MS = 5_000;
let last: Promise<unknown> = Promise.resolve();

async function proxyOf(source: Source, wv: WorkView, versionId: Id): Promise<{ proxy: PDFDocumentProxy; internalOnly: boolean }> {
  if (open?.versionId === versionId) return open;
  await open?.close();
  open = null;
  const file = await (wv.group ? source.groupOpenVersion(wv.group.workspaceId, wv.group.workId, versionId) : source.readVersion(versionId));
  const { openPdf } = await import('../reader/pdf/pdfjs');
  const task = openPdf(file.bytes);
  const proxy = await task.promise;
  open = { versionId, proxy, close: task.destroy, internalOnly: 'internalOnly' in file && file.internalOnly === true };
  return open;
}

/**
 * The picture of a marked part, drawn from the paper's own file, one after the other. A group's file is asked for each
 * time the window is new, so it is shown only while the group lets it be read; its pictures are not kept.
 * `internalOnly`: drawn from a group's file shared for internal reading alone; such a picture is not printed (R7-2-01).
 */
export function drawPart(source: Source, wv: WorkView, versionId: Id, part: PaperPart & { rect: NonNullable<PaperPart['rect']> }, wanted: () => boolean): Promise<{ url: string; internalOnly: boolean } | null> {
  const key = [versionId, part.page, ...Object.values(part.rect)].join(' ');
  const before = drawn.get(key);
  if (before) return Promise.resolve({ url: before, internalOnly: false });
  const run = last.then(async () => {
    if (!wanted()) return null;
    clearTimeout(closing);
    try {
      const { proxy, internalOnly } = await proxyOf(source, wv, versionId);
      if (part.page > proxy.numPages) throw new Error(`This version has no page ${part.page}.`);
      const url = `data:image/png;base64,${await regionPicture(proxy, part.page, part.rect)}`;
      if (!wv.group) {
        drawn.set(key, url);
        if (drawn.size > KEPT) drawn.delete(drawn.keys().next().value!);
      }
      return { url, internalOnly };
    } finally {
      closing = setTimeout(() => { const o = open; open = null; void o?.close(); }, IDLE_MS);
    }
  });
  last = run.catch(() => undefined);
  return run;
}
