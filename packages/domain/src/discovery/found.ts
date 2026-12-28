// Papers found outside the library (REQ-GRF-03, REQ-GRF-11): what each service answers, turned into the same records a
// bibliography file gives. Every value is untrusted text. What is found belongs to a search and is written nowhere.
import { arxivAtomToList, crossrefToRecord, parseIdentifier, personName, str, text, type Identifier } from '../biblio/identifiers';
import { checkRecord } from '../biblio/fileImport';
import type { BibRecord } from '../biblio/interchange';
import { normArxiv, normDoi, normTitle } from '../biblio/zoteroPlan';
import type { Author, EntryType, Id, PublicationStatus } from '../types';

export type Service = 'openalex' | 'crossref' | 'arxiv' | 'semanticscholar';
export const SERVICES: Record<Service, { name: string; host: string }> = {
  openalex: { name: 'OpenAlex', host: 'api.openalex.org' },
  crossref: { name: 'Crossref', host: 'api.crossref.org' },
  arxiv: { name: 'arXiv', host: 'export.arxiv.org' },
  semanticscholar: { name: 'Semantic Scholar', host: 'api.semanticscholar.org' },
};
export const SERVICE_IDS = Object.keys(SERVICES) as Service[];

export interface Copy {
  url: string;
  licence: string | null;
  /** `of`: what the service that names the file calls the paper by, as `keysOf` writes it; `version`: which one it says the file is. */
  pdf?: { url: string; by: Service; of: string[]; version?: CopyVersion };
}
export type CopyVersion = 'submitted' | 'accepted' | 'published';
const VERSIONS = new Map<string, CopyVersion>([['submittedVersion', 'submitted'], ['acceptedVersion', 'accepted'], ['publishedVersion', 'published']]);
/** An address the file can be fetched from: at the usual port, without a name and a password. */
const USUAL = /^https:\/\/[^/?#:@]+(?:[/?#]|$)/;
/** Licences under which anyone may keep a copy (REQ-LIB-07). “Free to read” alone, or a publisher’s own terms, is none. */
const OPEN_LICENCE = /^(cc-by(-nc)?(-(sa|nd))?|cc0|public-domain)$/;

export interface Found {
  /** Of this search only: what it was recognised by. */
  id: Id;
  record: BibRecord;
  citations: number | null;
  open: 'open' | 'closed' | 'unknown';
  /** Where a service says that a copy may be read freely, and under which licence; `pdf` only where that licence lets anyone keep one. */
  copy?: Copy;
  topics: string[];
  retracted: boolean;
  from: Service[];
  /** Where services disagree: whose value it is. */
  differs: { field: 'title' | 'year' | 'venue'; service: Service; value: string }[];
  /** An entry in another paper’s list of references, shorter than a service’s own record of it. */
  entry?: true;
  /** OpenAlex’s own identifiers: of the paper, its authors, where it appeared, and what it cites. */
  openalex?: { id: string; authors: { id: string; name: string }[]; venue: { id: string; name: string } | null; cites: string[] };
  /** Semantic Scholar’s own identifiers of the paper and its authors (ADR 0048). */
  s2?: { id: string; authors: { id: string; name: string }[] };
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const web = (v: unknown): string | null => { const s = str(v); return s.length <= 1_000 && /^https:\/\/[^\s"<>]+$/.test(s) ? s : null; };

/** What a paper is recognised by, the surest first. */
export function keysOf(r: Pick<BibRecord, 'doi' | 'arxiv' | 'title' | 'authors' | 'year'>): string[] {
  const [doi, arx, title] = [normDoi(r.doi), normArxiv(r.arxiv), normTitle(r.title)];
  return [...(doi ? [`doi:${doi}`] : []), ...(arx ? [`arxiv:${arx}`] : []), ...(title && r.year !== null ? [`title:${title}|${normTitle(r.authors[0]?.family ?? '')}|${r.year}`] : [])];
}

function found(service: Service, record: BibRecord, more: Partial<Found> = {}): Found {
  return { id: more.openalex ? `openalex:${more.openalex.id}` : (keysOf(record)[0] ?? `title:${normTitle(record.title)}`), record, citations: null, open: 'unknown', topics: [], retracted: false, from: [service], differs: [], ...more };
}

// ---------------------------------------------------------------- OpenAlex

/** Fields asked for; only those at the root can be. */
const OPENALEX_FIELDS = 'id,doi,ids,title,publication_year,type,cited_by_count,referenced_works,authorships,primary_location,best_oa_location,open_access,topics,abstract_inverted_index,is_retracted';
const OPENALEX_TYPE: Record<string, EntryType> = {
  article: 'article', review: 'article', letter: 'article', editorial: 'article', 'data-paper': 'article', 'software-paper': 'article',
  'conference-paper': 'inproceedings', 'conference-abstract': 'inproceedings', dissertation: 'phdthesis', report: 'techreport', book: 'book', 'book-chapter': 'incollection', dataset: 'dataset',
};
const NOT_PAPERS = new Set(['paratext', 'peer-review', 'erratum', 'supplementary-materials', 'study-registration']);
/** As OpenAlex writes its identifiers, with or without its address before them. */
const openAlexId = (v: unknown, kind: 'W' | 'A' | 'S'): string | null => new RegExp(`^(?:https://openalex\\.org/)?(${kind}\\d{1,15})$`).exec(str(v))?.[1] ?? null;
/** As many values as one filter takes. */
export const AT_ONCE = 100;
export const PAGE = 50;

/** So many answers to one title are compared with the paper. */
const FEW = 5;
/** What a search around a paper begins with: a public name of it. */
export type SeedIdentifier = Identifier | { kind: 'openalex'; value: string };

/** As long as the words of a search can be. */
export const WORDS = 300;
/** The words of a search as they go to every service: one line, without signs that a service would read as an order. */
export const plainWords = (s: string): string => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[*?~\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, WORDS);

const OPENALEX = 'https://api.openalex.org/works';
const listUrl = (filter: string, sort: string, page: number) => `${OPENALEX}?filter=${encodeURIComponent(filter)}&sort=${sort}&per_page=${PAGE}&page=${page}&select=${OPENALEX_FIELDS}`;
const from = (since?: string) => (since ? `,from_publication_date:${since}` : '');
export const openAlex = {
  /** One paper by its public identifier. */
  one: (id: SeedIdentifier) => `${OPENALEX}/${id.kind === 'openalex' ? '' : `${id.kind}:`}${encodeURIComponent(id.value)}?select=${OPENALEX_FIELDS}`,
  /** The few nearest to one title. */
  title: (title: string) => `${OPENALEX}?search=${encodeURIComponent(plainWords(title))}&per_page=${FEW}&page=1&select=${OPENALEX_FIELDS}`,
  these: (ids: readonly string[]) => listUrl(`ids.openalex:${ids.slice(0, AT_ONCE).join('|')}`, 'cited_by_count:desc', 1),
  citing: (ids: readonly string[], page: number, since?: string) => listUrl(`cites:${ids.slice(0, AT_ONCE).join('|')}${from(since)}`, 'cited_by_count:desc', page),
  by: (authors: readonly string[], page: number, since?: string) => listUrl(`authorships.author.id:${authors.slice(0, AT_ONCE).join('|')}${from(since)}`, 'publication_date:desc', page),
  /** What appeared at one place, the most cited first. */
  at: (venue: string, page: number, since: string) => listUrl(`primary_location.source.id:${venue}${from(since)}`, 'cited_by_count:desc', page),
  words: (words: string, page: number) => `${OPENALEX}?search=${encodeURIComponent(plainWords(words))}&per_page=${PAGE}&page=${page}&select=${OPENALEX_FIELDS}`,
};

/** The abstract, which OpenAlex gives as a list of words with their places. */
function abstractOf(v: unknown): string {
  const at: [number, string][] = [];
  for (const [word, places] of Object.entries(obj(v))) for (const p of list(places)) if (typeof p === 'number' && at.length < 5_000) at.push([p, word]);
  return text(at.sort((a, b) => a[0] - b[0]).map(([, w]) => w).join(' '), 20_000);
}

export function openAlexWork(v: unknown): Found | null {
  const w = obj(v);
  const id = openAlexId(w.id, 'W');
  const title = text(str(w.title), 1_000);
  const type = str(w.type);
  if (!id || !title || NOT_PAPERS.has(type)) return null;
  const given = list(w.authorships).slice(0, 500).map(obj);
  const authors = given.flatMap((a): Author[] => {
    const name = text(str(obj(a.author).display_name) || str(a.raw_author_name), 300);
    return !name ? [] : obj(a.author).type === 'organization' ? [{ given: '', family: name, corporate: true }] : [personName(name)];
  });
  const place = obj(obj(w.primary_location).source);
  const placeId = openAlexId(place.id, 'S');
  const free = obj(w.best_oa_location);
  const doi = parseIdentifier(str(w.doi));
  const ax = parseIdentifier(str(obj(w.ids).arxiv));
  const known = Object.hasOwn(OPENALEX_TYPE, type);
  const status: PublicationStatus = type === 'preprint' ? 'preprint' : (known && type !== 'dataset') || type.startsWith('book') ? 'published' : 'unknown';
  const url = web(free.landing_page_url) ?? web(obj(w.primary_location).landing_page_url);
  const record = checkRecord({
    entryType: known ? OPENALEX_TYPE[type]! : 'misc', title, authors, year: count(w.publication_year), venue: text(str(place.display_name), 500),
    abstract: abstractOf(w.abstract_inverted_index), citationKey: '', status, tags: [],
    ...(doi?.kind === 'doi' ? { doi: doi.value } : {}), ...(ax?.kind === 'arxiv' ? { arxiv: ax.value } : doi?.kind === 'arxiv' ? { arxiv: doi.value } : {}), ...(url ? { url } : {}),
  }, id, []);
  if (typeof record === 'string') return null;
  const oa = obj(w.open_access).is_oa;
  const licence = text(str(free.license), 60).toLowerCase() || null;
  const file = licence && OPEN_LICENCE.test(licence) ? web(free.pdf_url) : null;
  const of = keysOf({ ...record, title: '' });
  const version = VERSIONS.get(str(free.version));
  // Only where this service itself says by an identifier which paper it is (review M42-06).
  const pdf = file && USUAL.test(file) && of.length ? file : null;
  return found('openalex', record, {
    citations: count(w.cited_by_count), open: oa === true ? 'open' : oa === false ? 'closed' : 'unknown',
    ...(oa === true && (url ?? pdf) ? { copy: { url: (url ?? pdf)!, licence, ...(pdf ? { pdf: { url: pdf, by: 'openalex' as const, of, ...(version ? { version } : {}) } } : {}) } } : {}),
    topics: list(w.topics).slice(0, 3).map((t) => text(str(obj(t).display_name), 100)).filter(Boolean), retracted: w.is_retracted === true,
    openalex: {
      id, venue: placeId ? { id: placeId, name: text(str(place.display_name), 200) || placeId } : null, cites: list(w.referenced_works).slice(0, 2_000).flatMap((x) => openAlexId(x, 'W') ?? []),
      authors: given.flatMap((a) => { const x = openAlexId(obj(a.author).id, 'A'); return x ? [{ id: x, name: text(str(obj(a.author).display_name), 200) }] : []; }),
    },
  });
}

/** What one step of a search brought: the papers, how many the service has in all, and how many entries came, also those that are no papers. */
/** `parts`: entries that came but were left out as parts of papers (review R4-2-05). */
export interface Step { found: Found[]; total: number | null; came: number; parts?: number }

export function openAlexList(v: unknown): Step | null {
  const results = obj(v).results;
  return Array.isArray(results) ? { found: results.flatMap((x) => openAlexWork(x) ?? []), total: count(obj(obj(v).meta).count), came: results.length } : null;
}

// ---------------------------------------------------------------- Crossref and arXiv

export const crossref = {
  words: (words: string, page: number) =>
    `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(plainWords(words))}&rows=${PAGE}&offset=${(page - 1) * PAGE}&select=DOI,URL,title,author,issued,container-title,publisher,type,volume,page,abstract,is-referenced-by-count`,
  one: (doi: string) => `https://api.crossref.org/works/${encodeURIComponent(doi)}`,
  title: (title: string) =>
    `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(plainWords(title))}&rows=${FEW}&select=DOI,URL,title,subtitle,author,editor,issued,container-title,publisher,type,volume,issue,page,abstract`,
};

export function crossrefWork(v: unknown): Found | null {
  const doi = str(obj(v).DOI);
  if (!doi) return null;
  const { record } = crossrefToRecord({ message: v }, doi);
  return record?.title ? found('crossref', record, { citations: count(obj(v)['is-referenced-by-count']) }) : null;
}

/** Records Crossref keeps that are parts of a paper or data, not papers: a figure, a table, supplementary material (Run 4 W3). */
const NOT_A_PAPER_TYPE = new Set(['component', 'dataset', 'peer-review', 'grant']);
// "Supplement…" only before a word for a part, or alone (review R4-2-05): "Supplementary cementitious materials" is a paper.
const NOT_A_PAPER_TITLE = /^\s*(fig(ure|\.)?\s*S?\d|table\s*S?\d|supplement(al|ary)?(\s*S?\d+)?\s*([:.]\s*)?$|supplement\s+to\s*:|supplement(al|ary)?\s+(information|info|materials?|data|datasets?|files?|tables?|figures?|figs?(?=\.)|text|methods|videos?|movies?|appendix|appendices|notes?\s*(S?\d|$)|online\b|digital\b|content|results|references|documents?|code|software|S?\d)\b|data\s+supplement|additional\s+file\s*\d|appendix\s*[A-Z\d]?\s*$)/i;
/** Whether the words of a search ask for such records themselves. */
export const asksForParts = (words: string): boolean => /\b(figures?|tables?|datasets?|data\s+sets?|supplement\w*)\b/i.test(words);
export function notAPaper(item: unknown): boolean {
  const o = obj(item);
  return NOT_A_PAPER_TYPE.has(str(o.type)) || NOT_A_PAPER_TITLE.test(str(list(o.title)[0]));
}

/** `papersOnly`: figures, tables, supplements and data are left out (they still count as entries that came). */
export function crossrefList(v: unknown, papersOnly = false): Step | null {
  const m = obj(obj(v).message);
  if (!Array.isArray(m.items)) return null;
  const parts = papersOnly ? m.items.filter(notAPaper).length : 0;
  return { found: m.items.flatMap((x) => (papersOnly && notAPaper(x) ? [] : crossrefWork(x) ?? [])), total: count(m['total-results']), came: m.items.length, ...(parts ? { parts } : {}) };
}

/** The references a publisher gave to Crossref: those with a title; the others are counted. */
export function crossrefReferences(v: unknown): { found: Found[]; left: number } {
  const all = list(obj(obj(v).message).reference).slice(0, 2_000).map(obj);
  const out = all.flatMap((r): Found[] => {
    const doi = parseIdentifier(str(r.DOI));
    const title = text(str(r['article-title']) || str(r['volume-title']), 1_000);
    if (!title) return [];
    const year = /^\d{4}/.exec(str(r.year))?.[0];
    const name = text(str(r.author), 200);
    const record = checkRecord({
      entryType: 'misc', title, authors: name ? [personName(name)] : [], year: year ? Number(year) : null, venue: text(str(r['journal-title']), 500),
      abstract: '', citationKey: '', status: 'unknown', tags: [], ...(doi ? { [doi.kind]: doi.value } : {}),
    }, 'reference', []);
    return typeof record === 'string' ? [] : [found('crossref', record, { entry: true })];
  });
  return { found: out, left: all.length - out.length };
}

const arxivWords = (words: string) => plainWords(words).replace(/[^\p{L}\p{N}\s.-]/gu, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
export const arxiv = {
  /** Every word has to be there; in quotation marks none is read as an order. */
  words: (words: string, page: number) =>
    `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(arxivWords(words).map((w) => `all:"${w}"`).join(' AND '))}&start=${(page - 1) * PAGE}&max_results=${PAGE}&sortBy=relevance&sortOrder=descending`,
  /** The newest papers of a field: what they are called no model can have learnt. */
  newest: () => 'https://export.arxiv.org/api/query?search_query=cat%3Acs.DC&start=0&max_results=5&sortBy=submittedDate&sortOrder=descending',
};

export function arxivList(xml: string): Step | null {
  if (!xml.includes('<feed')) return null;
  const l = arxivAtomToList(xml, PAGE);
  if (l.problem) return null;
  return { found: l.records.map((r) => found('arxiv', r, { open: 'open', ...(r.arxiv ? { copy: { url: `https://arxiv.org/abs/${r.arxiv}`, licence: null } } : {}) })), total: l.total, came: l.records.length };
}

// ---------------------------------------------------------------- Semantic Scholar (ADR 0048)

const S2 = 'https://api.semanticscholar.org/graph/v1';
/** No abstract: Semantic Scholar has many of them from publishers under their own terms (ADR 0048). */
const S2_FIELDS = 'paperId,externalIds,title,year,venue,publicationVenue,citationCount,isOpenAccess,openAccessPdf,publicationTypes,authors';
/** A search by words gives at most so many, in pages within them. */
export const S2_MOST = 1_000;
const s2Paper = (v: unknown): string | null => /^[0-9a-f]{40}$/.exec(str(v))?.[0] ?? null;
const s2Author = (v: unknown): string | null => /^\d{1,12}$/.exec(str(v))?.[0] ?? null;
/** A DOI keeps its slashes in the path, as Semantic Scholar documents it; everything else is encoded. */
const s2Path = (v: string) => encodeURIComponent(v).replace(/%2F/gi, '/');
const s2Page = (page: number) => `offset=${(page - 1) * PAGE}&limit=${PAGE}`;
export const semanticScholar = {
  /** One paper by a DOI or an arXiv identifier; null for an identifier it does not take. */
  one: (id: SeedIdentifier): string | null => (id.kind === 'doi' ? `${S2}/paper/DOI:${s2Path(id.value)}?fields=${S2_FIELDS}` : id.kind === 'arxiv' ? `${S2}/paper/ARXIV:${s2Path(id.value)}?fields=${S2_FIELDS}` : null),
  citing: (paper: string, page: number, since?: string) => `${S2}/paper/${paper}/citations?fields=${S2_FIELDS}&${s2Page(page)}${since ? `&publicationDateOrYear=${since}:` : ''}`,
  references: (paper: string, page: number) => `${S2}/paper/${paper}/references?fields=${S2_FIELDS}&${s2Page(page)}`,
  by: (author: string, page: number) => `${S2}/author/${author}/papers?fields=${S2_FIELDS}&${s2Page(page)}`,
  words: (words: string, page: number) => `${S2}/paper/search?query=${encodeURIComponent(plainWords(words))}&fields=${S2_FIELDS}&${s2Page(page)}`,
};

const S2_TYPE: Record<string, EntryType> = { JournalArticle: 'article', Review: 'article', Conference: 'inproceedings', Book: 'book', BookSection: 'incollection', Dataset: 'dataset' };

export function s2Work(v: unknown): Found | null {
  const w = obj(v);
  const id = s2Paper(w.paperId);
  const title = text(str(w.title), 1_000);
  if (!id || !title) return null;
  const types = list(w.publicationTypes).map(str);
  const place = obj(w.publicationVenue);
  const venue = text(str(w.venue) || str(place.name), 500);
  const preprint = /^arxiv(\.org)?$/i.test(venue);
  const entryType: EntryType = str(place.type) === 'conference' ? 'inproceedings' : types.includes('JournalArticle') ? 'article' : (types.map((t) => S2_TYPE[t]).find(Boolean) ?? 'misc');
  const ids = obj(w.externalIds);
  const doi = parseIdentifier(str(ids.DOI));
  const ax = parseIdentifier(str(ids.ArXiv));
  const given = list(w.authors).slice(0, 500).map(obj);
  const authors = given.flatMap((a): Author[] => { const name = text(str(a.name), 300); return name ? [personName(name)] : []; });
  const record = checkRecord({
    entryType, title, authors, year: count(w.year), venue: preprint ? '' : venue, abstract: '', citationKey: '', tags: [],
    status: preprint ? 'preprint' : venue && types.length ? 'published' : 'unknown',
    ...(doi?.kind === 'doi' ? { doi: doi.value } : {}), ...(ax?.kind === 'arxiv' ? { arxiv: ax.value } : doi?.kind === 'arxiv' ? { arxiv: doi.value } : {}),
  }, id, []);
  if (typeof record === 'string') return null;
  const free = obj(w.openAccessPdf);
  const licence = text(str(free.license), 60).toLowerCase() || null;
  const url = web(free.url);
  const of = keysOf({ ...record, title: '' });
  const pdf = url && licence && OPEN_LICENCE.test(licence) && USUAL.test(url) && of.length ? url : null;
  const oa = w.isOpenAccess;
  return found('semanticscholar', record, {
    citations: count(w.citationCount), open: oa === true ? 'open' : oa === false ? 'closed' : 'unknown',
    ...(oa === true && url ? { copy: { url, licence, ...(pdf ? { pdf: { url: pdf, by: 'semanticscholar' as const, of } } : {}) } } : {}),
    s2: { id, authors: given.flatMap((a) => { const x = s2Author(a.authorId); return x ? [{ id: x, name: text(str(a.name), 200) }] : []; }) },
  });
}

/** A page of papers: of a search, of an author, or of what cites a paper or what it cites (`within` names the wrapper of each). */
export function s2List(v: unknown, within?: 'citingPaper' | 'citedPaper'): Step | null {
  const data = obj(v).data;
  if (!Array.isArray(data)) return null;
  const papers = within ? data.map((x) => obj(x)[within]) : data;
  return { found: papers.flatMap((x) => s2Work(x) ?? []), total: count(obj(v).total), came: data.length };
}

// ---------------------------------------------------------------- the same paper from several places

/** What a search has found: the same paper once, with what each service adds and where they disagree. */
export class Pool {
  private readonly all = new Map<Id, Found>();
  private readonly by = new Map<string, Id>();

  get size(): number { return this.all.size; }
  get(id: Id): Found | undefined { return this.all.get(id); }
  values(): Found[] { return [...this.all.values()]; }

  /** Adds a paper, or joins it to the one that is there already; the answer is its identifier in this search. */
  add(f: Found): Id {
    const keys = [f.id, ...keysOf(f.record)];
    const was = keys.flatMap((k) => this.all.get(this.by.get(k) ?? '') ?? []).find((x) => !apart(x, f));
    const now = was ? joined(was, f) : f;
    this.all.set(now.id, now);
    for (const k of [...keys, ...keysOf(now.record)]) if (!this.by.has(k)) this.by.set(k, now.id);
    return now.id;
  }
}

/** Two with the same title are still two papers where OpenAlex or a DOI says so. */
const apart = (a: Found, b: Found): boolean =>
  a.openalex && b.openalex ? a.openalex.id !== b.openalex.id : a.s2 && b.s2 ? a.s2.id !== b.s2.id : !!a.record.doi && !!b.record.doi && normDoi(a.record.doi) !== normDoi(b.record.doi);

function joined(a: Found, b: Found): Found {
  // A service’s own record goes before an entry in a list of references, also where the entry came first.
  if (a.entry && !b.entry) return { ...joined(b, a), id: a.id };
  const says = b.entry && !a.entry ? [] : (['title', 'year', 'venue'] as const).flatMap((field) => {
    const [x, y] = [a.record[field], b.record[field]];
    return x && y && normTitle(String(x)) !== normTitle(String(y)) ? [{ field, service: b.from[0]!, value: String(y) }] : [];
  }).filter((d) => !a.differs.some((x) => x.field === d.field && x.service === d.service) && !a.from.includes(d.service));
  const record: BibRecord = { ...b.record, ...a.record };
  for (const k of ['title', 'year', 'venue', 'abstract', 'doi', 'arxiv', 'url', 'volume', 'pages'] as const) if (!record[k] && b.record[k]) Object.assign(record, { [k]: b.record[k] });
  if (!record.authors.length) record.authors = b.record.authors;
  if (record.status === 'unknown') record.status = b.record.status;
  const [copy, own, s2] = [(b.copy?.pdf && !a.copy?.pdf ? b.copy : a.copy) ?? b.copy, a.openalex ?? b.openalex, a.s2 ?? b.s2];
  return {
    id: a.id, record, citations: a.citations ?? b.citations, open: a.open === 'unknown' ? b.open : a.open, ...(copy ? { copy } : {}), topics: a.topics.length ? a.topics : b.topics,
    retracted: a.retracted || b.retracted, from: [...new Set([...a.from, ...b.from])], differs: [...a.differs, ...says], ...(own ? { openalex: own } : {}), ...(s2 ? { s2 } : {}), ...(a.entry && b.entry ? { entry: true as const } : {}),
  };
}
