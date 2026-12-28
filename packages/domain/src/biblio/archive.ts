import type { Id, Work } from '../types';
import { exportBib } from './bibtex';
import { exportCslJson, exportCsv, exportJson, exportMarkdown, exportRis, toBibRecord } from './interchange';
import { writtenFiles, type WrittenRecords } from './written';
import { numberedName, safeEntryName, sizeOf, uniqueEntryNames, utf8, type Held, type ZipEntry } from './zip';

/**
 * A portable archive of papers (REQ-EXP-05): their details in every format ResearchBase writes, and the PDFs this
 * computer holds, in a folder per paper. Another reference manager or a person reads it without ResearchBase; nothing
 * in it depends on this installation. What the person wrote and how they arranged it goes in only when asked for
 * (`written`, REQ-GEN-10): an archive is often made for someone else. The layout is documented in docs/PORTABLE_FORMAT.md.
 */
export interface ArchiveFile<T = never> {
  workId: Id;
  versionId: Id;
  fileName: string;
  bytes: Uint8Array | Held<T>;
  /** The digest ResearchBase holds for the version, written to the manifest so the copy can be checked. */
  sha256: string;
}

export interface ArchiveInput<T = never> {
  works: readonly Work[];
  files: readonly ArchiveFile<T>[];
  tagName: (id: string) => string | undefined;
  /** Papers whose files were wanted but are not on this computer (shared, not downloaded, or missing), by id. */
  missingFiles?: readonly Id[];
  /** The PDFs were left out on purpose: none is marked as missing. */
  withoutFiles?: boolean;
  written?: WrittenRecords;
  /** The papers' folder names where this is one of several archives: a paper has the same name in each. */
  folders?: ReadonlyMap<Id, string>;
  now: Date;
}

/** One folder name per paper: its citation key, else its first author and year, else its title; made unique. */
export function paperFolders(works: readonly Work[]): Map<Id, string> {
  const out = new Map<Id, string>();
  const used = new Set<string>();
  for (const w of works) {
    const first = w.authors[0];
    const author = first ? (first.corporate ? first.family : first.family || first.given) : '';
    // One segment, cut to its limit here: names that differ only beyond it are told apart by their number (review M22-07).
    const base = safeEntryName(safeEntryName(w.citationKey || [author, w.year ?? ''].filter(Boolean).join(' ') || w.title.slice(0, 60) || w.id).replace(/\//g, '_'));
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = numberedName(base, n, true);
    used.add(name.toLowerCase());
    out.set(w.id, name);
  }
  return out;
}

const TOP_LEVEL = ['README.txt', 'manifest.json', 'references.bib', 'references.ris', 'references.csl.json', 'references.csv', 'references.md', 'researchbase-works.json'] as const;

export function portableArchive<T = never>(input: ArchiveInput<T>): ZipEntry<T>[] {
  const { works, files, tagName, now } = input;
  const records = works.map((w) => toBibRecord(w, tagName));
  const bib = exportBib([...works], 'biblatex');
  const folders = input.folders ?? paperFolders(works);
  const kept = files.filter((f) => folders.has(f.workId));
  // Every entry's name is decided here, as the writer will write it, so the manifest names each file where it is:
  // two versions called "paper.pdf" of one paper become "paper.pdf" and "paper (2).pdf" in both (review M20-06).
  const texts = input.written ? writtenFiles(input.written, works, folders, now) : [];
  const names = uniqueEntryNames([...TOP_LEVEL, ...texts.map((t) => t.name), ...kept.map((f) => `papers/${folders.get(f.workId)}/${safeEntryName(safeEntryName(f.fileName).replace(/\//g, '_'))}`)]);
  const textEntries = texts.map((t, i) => ({ path: names[TOP_LEVEL.length + i]!, text: t.text }));
  const fileEntries = kept.map((f, i) => ({ ...f, path: names[TOP_LEVEL.length + texts.length + i]! }));
  const manifest = {
    format: 'researchbase-portable-archive',
    version: 1,
    createdAt: now.toISOString(),
    papers: works.map((w) => ({
      id: w.id,
      title: w.title,
      citationKey: w.citationKey || null,
      folder: `papers/${folders.get(w.id)}`,
      files: fileEntries.filter((f) => f.workId === w.id).map((f) => ({ versionId: f.versionId, path: f.path, size: sizeOf(f.bytes), sha256: f.sha256 })),
      fileNotIncluded: input.withoutFiles === true || (input.missingFiles ?? []).includes(w.id),
    })),
  };
  const missing = input.withoutFiles ? 0 : manifest.papers.filter((p) => p.fileNotIncluded).length;
  const readme = [
    'ResearchBase portable archive',
    '',
    `Created ${now.toISOString()} with ${works.length} paper${works.length === 1 ? '' : 's'} and ${fileEntries.length} file${fileEntries.length === 1 ? '' : 's'}.`,
    '',
    'references.bib         BibLaTeX',
    'references.ris         RIS (EndNote, Zotero, Mendeley and others)',
    'references.csl.json    CSL-JSON (Zotero, Pandoc, citation processors)',
    'references.csv         a spreadsheet',
    'references.md          a readable list',
    'researchbase-works.json  every detail ResearchBase keeps about each paper',
    'manifest.json          which file belongs to which paper, with its SHA-256 digest',
    ...(input.withoutFiles ? [] : ['papers/<paper>/        the PDFs this computer holds']),
    ...(input.written ? [
      'papers/<paper>/notes.md  what you wrote about the paper, with its quotations',
      ...(input.written.projects.length ? ['projects.md            projects, folders and the papers in them'] : []),
      ...(input.written.pages.length ? ['wiki/                  your pages, with links to each other'] : []),
      ...(input.written.ideas.length ? ['ideas/                 your research ideas'] : []),
      ...(input.written.problems.length ? ['open-problems.md       the open problems you noted'] : []),
      ...(input.written.groupPapers.length ? ['notes-on-papers-of-groups.md  your own words about papers shared in your groups'] : []),
      'researchbase-records.json  every record of these, with the places of the annotations',
    ] : []),
    '',
    ...(input.withoutFiles ? ['The PDFs were left out; the manifest lists no file.', ''] : []),
    input.written
      ? 'This archive holds private notes and reading progress. Papers in Trash and settings are in ResearchBase backups only.'
      : 'Notes, annotations and reading progress are not in this archive.',
    ...(missing ? ['', `${missing} paper${missing === 1 ? '' : 's'} had no file on this computer; the manifest marks them (fileNotIncluded).`] : []),
    ...(bib.warnings.length ? ['', 'Notes on the details:', ...bib.warnings.map((w) => `- ${w.message}`)] : []),
    '',
  ].join('\r\n');
  return [
    { name: 'README.txt', bytes: utf8(readme), modified: now },
    { name: 'manifest.json', bytes: utf8(JSON.stringify(manifest, null, 2)), modified: now },
    { name: 'references.bib', bytes: utf8(bib.text), modified: now },
    { name: 'references.ris', bytes: utf8(exportRis(records)), modified: now },
    { name: 'references.csl.json', bytes: utf8(exportCslJson(records)), modified: now },
    { name: 'references.csv', bytes: utf8(exportCsv(records)), modified: now },
    { name: 'references.md', bytes: utf8(exportMarkdown(records)), modified: now },
    { name: 'researchbase-works.json', bytes: utf8(exportJson(records)), modified: now },
    ...textEntries.map((t) => ({ name: t.path, bytes: utf8(t.text), modified: now })),
    ...fileEntries.map((f) => ({ name: f.path, bytes: f.bytes, modified: now })),
  ];
}
