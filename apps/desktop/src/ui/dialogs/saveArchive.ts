import type { CoreClient, CoreSnapshot } from '@researchbase/domain/client';
import { paperFolders, portableArchive, type ArchiveFile } from '@researchbase/domain/biblio/archive';
import type { WrittenRecords } from '@researchbase/domain/biblio/written';
import { crc32Async, zipStored, ZipLimitError } from '@researchbase/domain/biblio/zip';
import type { Id, Work, WorkVersion } from '@researchbase/domain/types';
import { saveBytes, withKeys } from './common';

/** The largest archive: its files are held in memory, though not in the window's, until the save dialog takes them. */
export const ARCHIVE_MAX_MB = 2000;

/** The files of these papers that are on this computer. */
export function filesHere(snap: CoreSnapshot, works: readonly Work[]): { workId: Id; version: WorkVersion }[] {
  const views = new Map(snap.works.map((w) => [w.work.id, w]));
  return works.flatMap((w) => (views.get(w.id)?.versions ?? []).filter((v) => v.fileAvailable && v.downloaded !== false).map((v) => ({ workId: w.id, version: v.version })));
}
export const megabytes = (files: readonly { version: WorkVersion }[]) => files.reduce((n, f) => n + f.version.sizeMb, 0);

type FileHere = { workId: Id; version: WorkVersion };
/** The files in their order, in as few groups as hold at most `max` MB each. */
export function inParts(files: readonly FileHere[], max = ARCHIVE_MAX_MB): FileHere[][] {
  const out: FileHere[][] = [];
  let mb = Infinity;
  for (const f of files) {
    if (mb + f.version.sizeMb > max) {
      out.push([]);
      mb = 0;
    }
    out.at(-1)!.push(f);
    mb += f.version.sizeMb;
  }
  return out;
}

/**
 * The whole library. Where its PDFs are more than one archive holds, everything else comes in the first one and the
 * PDFs in as many as they need, one after the other (review M31-01). A paper has the same folder name in each.
 */
export async function saveLibrary(core: CoreClient, o: Omit<Parameters<typeof saveArchive>[1], 'tooLarge' | 'folders' | 'fileName'>): Promise<void> {
  if (o.files === null || megabytes(o.files) <= ARCHIVE_MAX_MB) {
    await saveArchive(core, { ...o, fileName: 'researchbase-library.zip' });
    return;
  }
  const parts = inParts(o.files);
  const folders = paperFolders(o.works);
  const archives = [
    { ...o, files: null, fileName: 'researchbase-library.zip', folders },
    ...parts.map((files, i) => {
      const ids = new Set(files.map((f) => f.workId));
      return { ...o, works: o.works.filter((w) => ids.has(w.id)), files, written: undefined, fileName: `researchbase-library-pdfs-${i + 1}-of-${parts.length}.zip`, folders };
    }),
  ];
  for (const [i, a] of archives.entries()) {
    // Nothing more is asked for after one that was not saved; what went wrong stays to be read.
    const saved = await saveArchive(core, { ...a, say: (text) => o.say(`Archive ${i + 1} of ${archives.length}. ${text}`) });
    if (saved === null) return;
    if (!(await saved.ended)) {
      o.say(`Stopped: ${a.fileName} was not saved. ${i} of ${archives.length} archives were saved.`);
      return;
    }
  }
  o.say(`All ${archives.length} archives were saved. Together they hold everything.`);
}

const turn = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Builds a portable archive and hands it to the save dialog. `files`: null leaves the PDFs out on purpose.
 * `say` tells how far it is, and at the end what came of it. Null when nothing was handed over.
 */
export async function saveArchive(core: CoreClient, o: {
  works: readonly Work[]; files: readonly { workId: Id; version: WorkVersion }[] | null; tags: CoreSnapshot['tags']; fileName: string;
  written?: (() => Promise<WrittenRecords>) | undefined; say: (text: string) => void;
  /** What to do when the files are too many for one archive. */
  tooLarge?: string;
  folders?: ReadonlyMap<Id, string>;
}): Promise<{ ended: Promise<boolean> } | null> {
  const wanted = o.files ?? [];
  const mb = megabytes(wanted);
  if (mb > ARCHIVE_MAX_MB) {
    o.say(`These files take ${Math.round(mb)} MB; an archive holds at most ${ARCHIVE_MAX_MB} MB. ${o.tooLarge ?? ''}`);
    return null;
  }
  try {
    const files: ArchiveFile<Blob>[] = [];
    const have = new Set(wanted.map((f) => f.workId));
    const missing = new Set(o.works.filter((w) => !have.has(w.id)).map((w) => w.id));
    for (const [i, f] of wanted.entries()) {
      o.say(`Reading file ${i + 1} of ${wanted.length}…`);
      try {
        const { bytes } = await core.readVersion(f.version.id);
        // As a Blob it leaves the window's memory: one file at a time is in it, not the library (review M31-01).
        const crc = await crc32Async(bytes, turn);
        files.push({ workId: f.workId, versionId: f.version.id, fileName: f.version.fileName, bytes: { size: bytes.length, crc, part: new Blob([bytes as unknown as BlobPart]) }, sha256: f.version.fileHash });
      } catch {
        // A file that cannot be read now (moved to Trash meanwhile, or missing) is marked in the manifest.
        missing.add(f.workId);
      }
    }
    if (o.written) o.say('Reading your notes…');
    const written = await o.written?.();
    const names = new Map(o.tags.map((t) => [t.id, t.name]));
    o.say('Writing the archive…');
    // The sentence is shown before the window is busy with it.
    await turn();
    // Only now, when an archive is made: one refused above changes nothing.
    const works = await withKeys(core, core.getSnapshot(), o.works);
    const entries = portableArchive({ works, files, tagName: (id) => names.get(id), missingFiles: [...missing], withoutFiles: o.files === null, ...(written ? { written } : {}), ...(o.folders ? { folders: o.folders } : {}), now: new Date() });
    const ended = saveBytes(o.fileName, zipStored(entries), 'application/zip');
    o.say(`${o.fileName} (${o.works.length} paper${o.works.length === 1 ? '' : 's'}, ${files.length} file${files.length === 1 ? '' : 's'}) was handed to the save dialog.`);
    return { ended };
  } catch (e) {
    o.say(e instanceof ZipLimitError ? e.message : 'The archive could not be made.');
    return null;
  }
}
