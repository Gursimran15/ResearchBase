import type { Author, EntryType, PublicationStatus, Work } from '../types';
import type { BibRecord } from './interchange';

/**
 * Mapping of Zotero's Web API v3 JSON (served read-only by the Zotero desktop application at
 * `http://localhost:23119/api/`, ZOTERO.md) to ResearchBase records. Pure functions: the adapter that fetches the
 * JSON lives in the core, behind the gateway. Zotero is never written to, and its database file is never opened.
 *
 * Publication status: Zotero has no status field. The item type is the source's own statement: `preprint` is a
 * preprint and `manuscript` unpublished; a dated journal article, conference paper, book or book section is
 * published; anything else is unknown. Nothing else is inferred.
 */

/** The parts of a Zotero item's `data` this mapping reads (Web API v3). */
export interface ZoteroItemData {
  key: string;
  version?: number;
  itemType: string;
  title?: string;
  creators?: ({ creatorType: string; firstName?: string; lastName?: string; name?: string })[];
  date?: string;
  publicationTitle?: string;
  proceedingsTitle?: string;
  conferenceName?: string;
  bookTitle?: string;
  university?: string;
  institution?: string;
  repository?: string;
  volume?: string;
  issue?: string;
  /** Of a report; `seriesNumber` of a book. */
  reportNumber?: string;
  seriesNumber?: string;
  publisher?: string;
  series?: string;
  seriesTitle?: string;
  thesisType?: string;
  pages?: string;
  DOI?: string;
  url?: string;
  abstractNote?: string;
  extra?: string;
  /** Zotero 8 and later: the native citation key field. */
  citationKey?: string;
  tags?: { tag: string; type?: number }[];
  collections?: string[];
  parentItem?: string;
  /** Notes: HTML. */
  note?: string;
  /** Attachments. */
  contentType?: string;
  linkMode?: string;
  filename?: string;
  /** Of a linked file, as Zotero keeps it; may be relative to a folder only Zotero knows. */
  path?: string;
  /** An attachment's file as Zotero names it: null without an address; a size only where the file is there. */
  file?: { url: string | null; size: number | null };
  /** The key of the attachment Zotero itself would open first. */
  best?: string;
  annotationType?: string;
  annotationText?: string;
  annotationComment?: string;
  annotationColor?: string;
  annotationPosition?: string;
  annotationAuthorName?: string;
  deleted?: boolean | number;
}

export interface ZoteroCollectionData {
  key: string;
  version?: number;
  name: string;
  parentCollection: string | false;
  count?: number;
}

export interface ZoteroItemRecord extends BibRecord {
  keySource: Work['keySource'] | null;
  /** Keys found in more than one place that disagree; shown to the user, never resolved silently. */
  keyConflict: { native: string; extra: string } | null;
  zoteroKey: string;
  zoteroVersion: number | null;
  collections: string[];
  /** Those of `tags` that Zotero set by itself, from a catalogue or a web page. */
  ownTags: string[];
}

const ENTRY: Record<string, EntryType> = { journalArticle: 'article', magazineArticle: 'article', newspaperArticle: 'article', conferencePaper: 'inproceedings', report: 'techreport', thesis: 'phdthesis', book: 'book', bookSection: 'incollection', encyclopediaArticle: 'incollection', dictionaryEntry: 'incollection', dataset: 'dataset' };
const PUBLISHED_TYPES = new Set(['journalArticle', 'conferencePaper', 'book', 'bookSection']);
/** Item types that are not papers of their own: notes, attachments and annotations belong to a parent item. */
export const CHILD_TYPES = new Set(['note', 'attachment', 'annotation']);

/** Better BibTeX and earlier Zotero versions kept the key as a `Citation Key: …` line in Extra. */
export function keyFromExtra(extra: string | undefined): string | null {
  return extraLine(extra, /^[ \t]*Citation Key:[ \t]*(\S+)[ \t]*$/i);
}

/**
 * The first line of Extra that matches a one-line rule. Lines are tested one at a time with rules that cannot cross
 * a line break, so the cost stays linear on any input (review M10-04).
 */
function extraLine(extra: string | undefined, rule: RegExp): string | null {
  if (!extra) return null;
  for (const line of extra.split(/\r\n|\r|\n/)) {
    const m = rule.exec(line);
    if (m) return m[1]!;
  }
  return null;
}

export function arxivOf(d: Pick<ZoteroItemData, 'extra' | 'url' | 'DOI' | 'repository'>): string | null {
  const fromExtra = extraLine(d.extra, /^[ \t]*arXiv:[ \t]*(\S+)[ \t]*$/i);
  if (fromExtra) return fromExtra.replace(/v\d+$/, '');
  const fromUrl = d.url ? /arxiv\.org\/(?:abs|pdf)\/([^\s?#]+?)(?:v\d+)?(?:\.pdf)?$/i.exec(d.url) : null;
  if (fromUrl) return fromUrl[1]!;
  const fromDoi = d.DOI ? /^10\.48550\/arXiv\.(.+)$/i.exec(d.DOI.trim()) : null;
  return fromDoi ? fromDoi[1]! : null;
}

function author(c: NonNullable<ZoteroItemData['creators']>[number]): Author {
  if (c.name !== undefined) return { given: '', family: c.name.trim(), corporate: true };
  const given = (c.firstName ?? '').trim();
  const family = (c.lastName ?? '').trim();
  // A creator entered with only a first name keeps it as the name shown, rather than an empty family name (M10-03).
  return family ? { given, family } : { given: '', family: given };
}

function year(date: string | undefined): number | null {
  const m = date ? /\b(\d{4})\b/.exec(date) : null;
  const y = m ? Number(m[1]) : NaN;
  return y >= 1000 && y <= 2200 ? y : null;
}

function status(d: ZoteroItemData, y: number | null): PublicationStatus {
  if (d.itemType === 'preprint') return 'preprint';
  if (d.itemType === 'manuscript') return 'unpublished';
  return PUBLISHED_TYPES.has(d.itemType) && y !== null ? 'published' : 'unknown';
}

/** A Zotero item as a ResearchBase record; null for notes, attachments and annotations. */
export function zoteroItemToRecord(d: ZoteroItemData): ZoteroItemRecord | null {
  if (CHILD_TYPES.has(d.itemType)) return null;
  const y = year(d.date);
  const native = d.citationKey?.trim() || null;
  const extra = keyFromExtra(d.extra);
  // The native field wins (ZOTERO.md); a different key in Extra is reported, not dropped.
  const key = native ?? extra ?? '';
  const type = (Object.hasOwn(ENTRY, d.itemType) ? ENTRY[d.itemType] : undefined) ?? 'misc';
  const by = (...roles: string[]) => (d.creators ?? []).filter((c) => roles.includes(c.creatorType)).map(author);
  const editors = by('editor');
  // The editors of a book stand as its editors; of any other item without an author they are all there is.
  const alone = type !== 'book' && !by('author').length;
  const r: ZoteroItemRecord = {
    entryType: type === 'phdthesis' && /\bmaster|\bm\.?\s?(sc|a|phil)\b/i.test(d.thesisType ?? '') ? 'mastersthesis' : type,
    title: (d.title ?? '').trim(),
    authors: [...by('author', 'inventor', 'presenter'), ...(alone ? editors : [])],
    year: y,
    venue: (d.publicationTitle || d.proceedingsTitle || d.conferenceName || d.bookTitle || d.university || d.institution || d.repository || '').trim(),
    abstract: (d.abstractNote ?? '').trim(),
    citationKey: key,
    status: status(d, y),
    tags: [...new Set((d.tags ?? []).map((t) => t.tag.trim()).filter(Boolean))],
    keySource: native ? 'zotero-native' : extra ? 'extra-field' : null,
    keyConflict: native && extra && native !== extra ? { native, extra } : null,
    zoteroKey: d.key,
    zoteroVersion: typeof d.version === 'number' ? d.version : null,
    collections: [...(d.collections ?? [])],
    ownTags: (d.tags ?? []).filter((t) => t.type === 1).map((t) => t.tag.trim()).filter(Boolean),
  };
  const more = { volume: d.volume, number: d.issue?.trim() || d.reportNumber?.trim() || d.seriesNumber, pages: d.pages, publisher: d.publisher, series: d.series?.trim() || d.seriesTitle };
  for (const [k, v] of Object.entries(more)) if (v?.trim()) r[k as keyof typeof more] = v.trim();
  if (editors.length && !alone) r.editors = editors;
  const doi = d.DOI?.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
  if (doi) r.doi = doi;
  const ax = arxivOf(d);
  if (ax) r.arxiv = ax;
  if (d.url?.trim() && !/arxiv\.org\//i.test(d.url)) r.url = d.url.trim();
  return r;
}

export interface ZoteroTreeNode {
  key: string;
  name: string;
  children: ZoteroTreeNode[];
  /** Items directly in it, where Zotero says so. */
  count?: number;
}

/**
 * The collection hierarchy for the picker (REQ-ZOT-02, REQ-ZOT-03). A collection whose parent is missing becomes a
 * root and is reported; a cycle in the parents (a damaged library) is broken and reported, never followed.
 */
export function zoteroTree(collections: readonly ZoteroCollectionData[]): { roots: ZoteroTreeNode[]; warnings: string[] } {
  const warnings: string[] = [];
  const byKey = new Map<string, ZoteroCollectionData>();
  for (const c of collections) {
    if (byKey.has(c.key)) warnings.push(`Collection ${c.key} appears twice; the first is used.`);
    else byKey.set(c.key, c);
  }
  const parentOf = (c: ZoteroCollectionData): string | null => {
    const p = c.parentCollection;
    if (!p) return null;
    if (!byKey.has(p)) {
      warnings.push(`The parent of "${c.name}" is missing; it is shown at the top level.`);
      return null;
    }
    // Walk up: a collection that reaches itself is in a cycle.
    const seen = new Set([c.key]);
    for (let k: string | false = p; k; k = byKey.get(k)?.parentCollection ?? false) {
      if (seen.has(k)) {
        warnings.push(`The folders around "${c.name}" form a cycle; "${c.name}" is shown at the top level.`);
        return null;
      }
      seen.add(k);
    }
    return p;
  };
  const nodes = new Map<string, ZoteroTreeNode>();
  for (const c of byKey.values()) nodes.set(c.key, { key: c.key, name: c.name, children: [], ...(c.count !== undefined ? { count: c.count } : {}) });
  const roots: ZoteroTreeNode[] = [];
  for (const c of byKey.values()) {
    const p = parentOf(c);
    (p ? nodes.get(p)!.children : roots).push(nodes.get(c.key)!);
  }
  const sort = (xs: ZoteroTreeNode[]) => {
    xs.sort((a, b) => a.name.localeCompare(b.name) || (a.key < b.key ? -1 : 1));
    for (const x of xs) sort(x.children);
  };
  sort(roots);
  return { roots, warnings };
}

/** The keys of a collection and every collection below it, for "with all subfolders". */
export function withDescendants(roots: readonly ZoteroTreeNode[], key: string): Set<string> {
  const out = new Set<string>();
  const find = (xs: readonly ZoteroTreeNode[]): ZoteroTreeNode | null => {
    for (const x of xs) {
      if (x.key === key) return x;
      const f = find(x.children);
      if (f) return f;
    }
    return null;
  };
  const add = (n: ZoteroTreeNode) => { out.add(n.key); n.children.forEach(add); };
  const start = find(roots);
  if (start) add(start);
  return out;
}

/** The most of a note's HTML that is read; the adapter already bounds a note at this size. */
export const NOTE_HTML_MAX = 1_000_000;
const NOTE_BLOCKS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote']);
const ENTITIES: Record<string, string> = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

/** The index just past the closing tag of a skipped `script` or `style` element, or the end of the text. */
function pastClosing(s: string, from: number, name: string): number {
  let at = from;
  for (;;) {
    const open = s.indexOf('</', at);
    if (open < 0) return s.length;
    if (s.slice(open + 2, open + 2 + name.length).toLowerCase() === name) {
      const gt = s.indexOf('>', open);
      return gt < 0 ? s.length : gt + 1;
    }
    at = open + 2;
  }
}

/**
 * Plain text of a Zotero note (HTML), for a private note in ResearchBase; markup is dropped, never rendered. One pass
 * from left to right (review M10-04): every search starts where the last one ended, so crafted input such as a long
 * run of `<` or unclosed `<script>` tags costs linear time. Script and style content is dropped; an unclosed one drops
 * the rest of the note. Line breaks stand for `<br>` and the ends of blocks.
 */
export function noteText(html: string): string {
  const s = html.length > NOTE_HTML_MAX ? html.slice(0, NOTE_HTML_MAX) : html;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, lt);
    const gt = s.indexOf('>', lt + 1);
    if (gt < 0) {
      // No tag can close: the rest is text, as it was written.
      out += s.slice(lt);
      break;
    }
    const tag = /^(\/?)([A-Za-z][A-Za-z0-9]*)/.exec(s.slice(lt + 1, Math.min(gt, lt + 40)));
    const closing = tag?.[1] === '/';
    const name = tag?.[2]?.toLowerCase() ?? '';
    i = gt + 1;
    if (!closing && (name === 'script' || name === 'style')) i = pastClosing(s, i, name);
    else if (name === 'br' || (closing && NOTE_BLOCKS.has(name))) out += '\n';
  }
  return out
    .replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,4});/gi, (whole, ref: string) => {
      if (ref[0] === '#') {
        const n = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
        // NUL, other control characters except tab and line breaks, surrogates and values beyond Unicode are not
        // text: they become the replacement character, as an HTML parser does (review M11-13).
        const invalid = n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) || (n < 0x20 && n !== 9 && n !== 10 && n !== 13) || (n >= 0x7f && n <= 0x9f);
        return invalid ? '\ufffd' : String.fromCodePoint(n);
      }
      return ENTITIES[ref.toLowerCase()] ?? (ref === '39' ? "'" : whole);
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
