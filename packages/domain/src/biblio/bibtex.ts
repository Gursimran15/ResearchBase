import type { Author, Work } from '../types';
import { knownType, namesOf } from './fields';

/**
 * BibTeX / BibLaTeX and TeX export (REQ-EXP-01/02/04/06, review P1-7).
 *
 * Key policy: a stored key is never changed by export. Keys do not depend on
 * selection order. A collision inside one export is resolved deterministically
 * (by the works' stable ids) and reported, never silently. A work with no key
 * gets a proposed key the caller must persist before it is used again.
 */

export type Dialect = 'bibtex' | 'biblatex';

export interface ExportWarning {
  workId: string;
  key: string;
  message: string;
}

export interface BibExport {
  text: string;
  keys: Record<string, string>; // workId -> key used
  warnings: ExportWarning[];
  /** Keys generated for works that had none; persist them. */
  proposedKeys: Record<string, string>;
}

const ACCENTS: Record<string, string> = {
  'á': "\\'a", 'à': '\\`a', 'ä': '\\"a', 'â': '\\^a', 'ã': '\\~a', 'å': '\\aa',
  'é': "\\'e", 'è': '\\`e', 'ë': '\\"e', 'ê': '\\^e',
  'í': "\\'i", 'ì': '\\`i', 'ï': '\\"i', 'î': '\\^i',
  'ó': "\\'o", 'ò': '\\`o', 'ö': '\\"o', 'ô': '\\^o', 'õ': '\\~o', 'ø': '\\o',
  'ú': "\\'u", 'ù': '\\`u', 'ü': '\\"u', 'û': '\\^u',
  'ç': '\\c{c}', 'ñ': '\\~n', 'ß': '\\ss', 'ł': '\\l', 'š': '\\v{s}', 'č': '\\v{c}', 'ž': '\\v{z}', 'ř': '\\v{r}', 'ğ': '\\u{g}',
  'Á': "\\'A", 'É': "\\'E", 'Ö': '\\"O', 'Ü': '\\"U', 'Ä': '\\"A', 'Ø': '\\O', 'Š': '\\v{S}', 'Č': '\\v{C}', 'Ł': '\\L', 'Ç': '\\c{C}',
};

/** Escape TeX specials. Classic BibTeX also gets ASCII accent commands. */
export function escapeTex(s: string, dialect: Dialect): string {
  const composed = s.normalize('NFC');
  let out = '';
  for (const ch of composed) {
    switch (ch) {
      case '\\': out += '\\textbackslash{}'; break;
      case '&': out += '\\&'; break;
      case '%': out += '\\%'; break;
      case '$': out += '\\$'; break;
      case '#': out += '\\#'; break;
      case '_': out += '\\_'; break;
      case '{': out += '\\{'; break;
      case '}': out += '\\}'; break;
      case '~': out += '\\textasciitilde{}'; break;
      case '^': out += '\\textasciicircum{}'; break;
      default: {
        const acc = dialect === 'bibtex' ? ACCENTS[ch] : undefined;
        out += acc ? `{${acc}}` : ch;
      }
    }
  }
  return out;
}

/** Protect words whose capitalization must survive bibliography styles (acronyms, CamelCase). */
export function protectTitle(escaped: string): string {
  return escaped.replace(/(^|[\s(\-/:])([A-Za-z]*[A-Z][A-Za-z]*[A-Z][A-Za-z0-9]*|[A-Z][0-9]+[A-Za-z0-9]*)(?=$|[\s),.:;\-/?])/g, '$1{$2}');
}

export function formatAuthor(a: Author, dialect: Dialect): string {
  if (a.corporate) return `{${escapeTex(a.family, dialect)}}`;
  return a.given ? `${escapeTex(a.family, dialect)}, ${escapeTex(a.given, dialect)}` : escapeTex(a.family, dialect);
}

const STOP = new Set(['a', 'an', 'the', 'on', 'of', 'for', 'in', 'to', 'and', 'with', 'towards', 'toward', 'via', 'at', 'by']);

function asciiFold(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/ø/gi, 'o').replace(/ł/gi, 'l');
}

/** Proposed key for a work without one: family name, year (left out when unknown), first significant title word. */
export function proposeKey(work: Pick<Work, 'authors' | 'editors' | 'year' | 'title'>): string {
  const first = namesOf(work)[0];
  const familyRaw = first ? (first.corporate ? first.family.split(/\s+/)[0] ?? 'anon' : first.family.split(/\s+/).pop() ?? 'anon') : 'anon';
  const family = asciiFold(familyRaw).toLowerCase().replace(/[^a-z0-9]/g, '') || 'anon';
  const word =
    asciiFold(work.title)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .find((w) => w.length > 2 && !STOP.has(w)) ?? '';
  return `${family}${work.year ?? ''}${word}`;
}

const SAFE_KEY = /^[A-Za-z0-9_:\-.+/]+$/;

export function isSafeKey(key: string): boolean {
  return SAFE_KEY.test(key) && !key.includes('%') && key.length <= 120;
}

const REQUIRED: Record<Work['entryType'], (keyof Work)[]> = {
  article: ['authors', 'title', 'venue', 'year'],
  inproceedings: ['authors', 'title', 'venue', 'year'],
  incollection: ['authors', 'title', 'venue', 'publisher', 'year'],
  book: ['authors', 'title', 'publisher', 'year'],
  misc: ['authors', 'title', 'year'],
  techreport: ['authors', 'title', 'venue', 'year'],
  phdthesis: ['authors', 'title', 'venue', 'year'],
  mastersthesis: ['authors', 'title', 'venue', 'year'],
  dataset: ['authors', 'title', 'publisher', 'year'],
};

const VENUE_FIELD: Record<Work['entryType'], string> = {
  article: 'journal',
  inproceedings: 'booktitle',
  incollection: 'booktitle',
  book: 'publisher',
  misc: 'howpublished',
  techreport: 'institution',
  phdthesis: 'school',
  mastersthesis: 'school',
  dataset: 'publisher',
};

function statusFields(w: Work, dialect: Dialect): [string, string][] {
  switch (w.status) {
    case 'published':
      return [];
    case 'accepted':
      return dialect === 'biblatex' ? [['pubstate', 'forthcoming']] : [['note', 'To appear']];
    case 'preprint':
      return dialect === 'biblatex' ? [['pubstate', 'prepublished']] : [['note', 'Preprint']];
    case 'under-review':
      return dialect === 'biblatex' ? [['pubstate', 'submitted']] : [['note', 'Under review']];
    case 'unpublished':
      return [['note', 'Unpublished manuscript']];
    case 'unknown':
      return [];
  }
}

/** `taken`: every key of the library (`takenKeys`), so that a proposal means no paper outside this export (U-37). */
export function exportBib(works: Work[], dialect: Dialect = 'bibtex', taken: ReadonlySet<string> = new Set()): BibExport {
  // Stable order independent of how the user selected: sort by key, then id.
  const sorted = [...works].sort((a, b) => (a.citationKey || '~').localeCompare(b.citationKey || '~') || a.id.localeCompare(b.id));
  const warnings: ExportWarning[] = [];
  const proposedKeys: Record<string, string> = {};
  const keys: Record<string, string> = {};
  const used = new Map<string, string>(); // key(lower) -> workId

  // First pass: works that already have keys claim them in id order.
  const byId = [...sorted].sort((a, b) => a.id.localeCompare(b.id));
  for (const w of byId) {
    if (!w.citationKey) continue;
    if (!isSafeKey(w.citationKey)) {
      warnings.push({ workId: w.id, key: w.citationKey, message: `Key “${w.citationKey}” contains characters BibTeX cannot use. Edit it before exporting.` });
    }
    const lower = w.citationKey.toLowerCase();
    if (used.has(lower)) {
      let n = 0;
      let candidate = '';
      do {
        candidate = `${w.citationKey}${String.fromCharCode(97 + n)}`;
        n++;
      } while (used.has(candidate.toLowerCase()));
      warnings.push({ workId: w.id, key: candidate, message: `Key “${w.citationKey}” is also used by another paper in this export. Exported as “${candidate}”; resolve it in the paper’s details to make it permanent.` });
      keys[w.id] = candidate;
      used.set(candidate.toLowerCase(), w.id);
    } else {
      keys[w.id] = w.citationKey;
      used.set(lower, w.id);
    }
  }
  for (const w of byId) {
    if (w.citationKey) continue;
    // An earlier key of its own is free for it: what was cited by that key stays cited by it.
    const own = new Set((w.keyAliases ?? []).map(keyMark));
    const candidate = freeKey(proposeKey(w), { has: (k) => used.has(k) || (taken.has(k) && !own.has(k)) });
    keys[w.id] = candidate;
    proposedKeys[w.id] = candidate;
    used.set(candidate.toLowerCase(), w.id);
    warnings.push({ workId: w.id, key: candidate, message: isProvisionalKey(candidate, namesOf(w)) ? `The authors are not known, so “${candidate}” is provisional. Add the authors before you cite this paper.` : `No citation key was stored. “${candidate}” is kept once you save or copy this export.` });
  }

  const entries = sorted.map((w) => {
    const key = keys[w.id]!;
    if (w.metadataReview) warnings.push({ workId: w.id, key, message: `The details of “${w.title.slice(0, 60)}” have not been checked (${w.metadataReview === 'file-name' ? 'title from the file name' : 'read from the PDF'}). Check them in the paper’s details.` });
    const type = knownType(w.entryType);
    // A book and a dataset appear at their publisher; older records have it as the place.
    const atPublisher = VENUE_FIELD[type] === 'publisher';
    const publisher = w.publisher || (atPublisher ? w.venue : '');
    for (const f of REQUIRED[type]) {
      const v = f === 'publisher' ? publisher : f === 'authors' && type === 'book' ? namesOf(w) : w[f];
      if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || v === 0) {
        warnings.push({ workId: w.id, key, message: `Missing ${f === 'venue' ? VENUE_FIELD[type] : f === 'authors' ? 'author' : String(f)}.` });
      }
    }
    const fields: [string, string][] = [
      ['author', w.authors.map((a) => formatAuthor(a, dialect)).join(' and ')],
      ['editor', (w.editors ?? []).map((a) => formatAuthor(a, dialect)).join(' and ')],
      ['title', protectTitle(escapeTex(w.title, dialect))],
    ];
    if (w.venue && !atPublisher) fields.push([VENUE_FIELD[type], escapeTex(w.venue, dialect)]);
    // Classic BibTeX has no datasets: there it is another thing with the place where it is kept.
    if (publisher) fields.push([type === 'dataset' && dialect === 'bibtex' ? 'howpublished' : 'publisher', escapeTex(publisher, dialect)]);
    if (w.series) fields.push(['series', escapeTex(w.series, dialect)]);
    if (w.year) fields.push(['year', String(w.year)]);
    if (w.volume) fields.push(['volume', escapeTex(w.volume, dialect)]);
    if (w.number) fields.push(['number', escapeTex(w.number, dialect)]);
    if (w.pages) fields.push(['pages', w.pages.replace(/[-–]+/g, '--')]);
    if (w.doi) fields.push(['doi', escapeTex(w.doi, dialect)]);
    if (w.arxiv) {
      fields.push(['eprint', w.arxiv]);
      fields.push([dialect === 'biblatex' ? 'eprinttype' : 'archiveprefix', 'arXiv']);
    }
    if (w.url && !w.doi) fields.push(['url', w.url]);
    fields.push(...statusFields(w, dialect));
    const earlier = (w.keyAliases ?? []).filter((k) => isSafeKey(k) && k !== key && !used.has(k.toLowerCase()));
    if (dialect === 'biblatex' && earlier.length) fields.push(['ids', earlier.join(',')]);
    else if (earlier.length) warnings.push({ workId: w.id, key, message: `Its key was ${earlier.map((k) => `“${k}”`).join(' and ')} before. BibTeX does not know earlier keys: a document that cites ${earlier.length > 1 ? 'them' : 'it'} must cite “${key}” now, or use biblatex.` });
    const body = fields.filter(([, v]) => v !== '').map(([k, v]) => `  ${k} = {${v}}`).join(',\n');
    return `@${type === 'dataset' && dialect === 'bibtex' ? 'misc' : type}{${key},\n${body}\n}`;
  });

  return { text: entries.join('\n\n') + (entries.length ? '\n' : ''), keys, warnings, proposedKeys };
}

export type TexForm = 'combined' | 'separate' | 'document';

export function exportTex(works: Work[], form: TexForm, dialect: Dialect = 'bibtex', taken: ReadonlySet<string> = new Set()): { tex: string; bib: BibExport } {
  const bib = exportBib(works, dialect, taken);
  // Citation order follows the order the caller gives (reading order), keys are stable.
  const keys = works.map((w) => bib.keys[w.id]!);
  let tex: string;
  switch (form) {
    case 'combined':
      tex = `\\cite{${keys.join(',')}}`;
      break;
    case 'separate':
      tex = keys.map((k) => `\\cite{${k}}`).join('\n');
      break;
    case 'document':
      tex = [
        '% Generated by ResearchBase. Compile with: pdflatex, bibtex, pdflatex, pdflatex',
        '\\documentclass{article}',
        dialect === 'biblatex' ? '\\usepackage[backend=biber]{biblatex}\n\\addbibresource{references.bib}' : '',
        '\\begin{document}',
        `Related work: \\cite{${keys.join(',')}}.`,
        dialect === 'biblatex' ? '\\printbibliography' : '\\bibliographystyle{plain}\n\\bibliography{references}',
        '\\end{document}',
      ]
        .filter(Boolean)
        .join('\n');
      break;
  }
  return { tex, bib };
}

/** A key made while the authors were not known. It is kept like any other, and a better one is offered (U-31). */
export const isProvisionalKey = (key: string, authors: readonly Author[] = []): boolean =>
  /^anon(?![a-z]*\d{4}[a-z]*$)|^anon\d{4}/i.test(key) && !/^anon/i.test(authors[0]?.family.split(/\s+/).at(-1) ?? '');

/** What a key is compared by: BibTeX does not tell `Smith2020` from `smith2020`. */
export const keyMark = (key: string): string => key.trim().toLowerCase();

/** Every key that means a paper, with its earlier ones: none of them may be given to another paper (U-37). */
export function takenKeys(works: readonly Pick<Work, 'id' | 'citationKey' | 'keyAliases'>[], except?: string): Set<string> {
  return new Set(works.filter((w) => w.id !== except).flatMap((w) => [w.citationKey, ...w.keyAliases]).filter(Boolean).map(keyMark));
}

/** `base`, or `base` with the first letters that make it free: a … z, aa … zz, then a number. */
export function freeKey(base: string, taken: Pick<ReadonlySet<string>, 'has'>): string {
  if (!taken.has(keyMark(base))) return base;
  const letter = (i: number) => String.fromCharCode(97 + i);
  for (let i = 0; i < 26 + 26 * 26; i++) {
    const key = base + (i < 26 ? letter(i) : letter(Math.floor(i / 26) - 1) + letter(i % 26));
    if (!taken.has(keyMark(key))) return key;
  }
  for (let n = 1; ; n++) if (!taken.has(keyMark(`${base}-${n}`))) return `${base}-${n}`;
}

/** A better key for a paper whose details changed since its key was made, or null where the key fits or is the person's own. */
export function betterKey(w: Pick<Work, 'id' | 'citationKey' | 'keyAliases' | 'keySource' | 'authors' | 'editors' | 'year' | 'title'>, taken: ReadonlySet<string>): string | null {
  if (!w.citationKey || w.keySource !== 'researchbase' || !namesOf(w).length) return null;
  const base = proposeKey(w);
  // `base` with letters after it is the same proposal, made free.
  if (keyMark(w.citationKey) === keyMark(base) || new RegExp(`^${base}[a-z]{1,2}$`, 'i').test(w.citationKey)) return null;
  return freeKey(base, taken);
}
