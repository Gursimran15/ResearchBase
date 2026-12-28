import type { PageText, PageTextMap } from '../pdftext';
import type { Id } from '../types';

/**
 * The reading pieces of a PDF (READ-PTWO-01): its sections, figures and tables, or its pages where no sections are
 * found. They decide what AI may be asked and shown in Pass 2, so two things hold for every text map:
 *
 * - The pieces divide the text: each character belongs to exactly one piece. Nothing can fall between two pieces and
 *   be shown before anything was marked as read.
 * - A piece's identifier names its version and its exact place. A new version, a new reading of the file or a better
 *   rule gives other pieces, which start as unread; a state never passes to a different text.
 *
 * Headings are recognised by their numbers in sequence, by well-known names and by their size. Where fewer than three
 * are found, pages are used: a wrong division would be worse than a coarse one.
 */
export interface Span {
  page: number;
  start: number;
  end: number;
}

export interface ReadingPiece {
  id: Id;
  kind: 'section' | 'figure' | 'page';
  /** "3.2", "IV", "Figure 2"; empty where there is none. */
  number: string;
  title: string;
  /** The page it begins on. */
  page: number;
  /** In reading order; a section is cut where a figure's caption stands in it. */
  spans: Span[];
}

interface Line extends Span {
  text: string;
  size: number;
  x: number;
  y: number;
}

interface Heading {
  line: number;
  number: string;
  title: string;
  level: 1 | 2 | 3;
}

const NAMED = /^(abstract|introduction|background|related work|preliminaries|methods?|methodology|materials and methods|results|evaluation|experiments|discussion|limitations|conclusions?|conclusions? and future work|references|bibliography|acknowledge?ments?|appendix|appendices)$/i;
const NUMBERED = /^(\d{1,2}(?:\.\d{1,2}){0,2})\.?\s+(\p{Lu}.{1,90})$/u;
const ROMAN = /^([IVX]{1,5})\.\s+(\p{Lu}.{1,90})$/u;
const CAPTION = /^((?:Figure|Fig\.|Table)\s+\d{1,3})\s*[.:|]\s*(.*)$/;
const MIN_HEADINGS = 3;
const MAX_CAPTION_LINES = 12;

export function readingPieces(map: PageTextMap, versionId: Id): ReadingPiece[] {
  const lines = map.pages.flatMap(linesOf);
  const body = bodySize(lines);
  const headings = findHeadings(lines, body);
  if (!headings) return map.pages.filter((p) => p.text.length > 0).map((p) => piece(versionId, 'page', '', `Page ${p.page}`, [{ page: p.page, start: 0, end: p.text.length }]));

  const captions = findCaptions(lines, body, new Set(headings.map((h) => h.line)));
  const starts = new Map(headings.filter((h) => h.level < 3).map((h) => [h.line, h]));
  const out: ReadingPiece[] = [];
  let open: { number: string; title: string; spans: Span[]; own: number } = { number: '', title: 'Title and beginning', spans: [], own: 0 };
  const figures: ReadingPiece[] = [];
  const close = () => {
    if (open.spans.length) out.push(piece(versionId, 'section', open.number, open.title, joined(open.spans)));
    out.push(...figures.splice(0));
  };
  for (let i = 0; i < lines.length; i++) {
    const caption = captions.get(i);
    if (caption) {
      figures.push(piece(versionId, 'figure', caption.number, caption.title, joined(lines.slice(i, caption.to).map(span))));
      i = caption.to - 1;
      continue;
    }
    const h = starts.get(i);
    if (h) {
      // "3 Method" directly above "3.1 Data" is the heading of both, not a piece with nothing to read.
      const bare = h.level === 2 && open.number !== '' && h.number.startsWith(`${open.number}.`) && open.own === 0 && figures.length === 0;
      if (bare) open = { ...open, number: h.number, title: `${open.title}: ${h.title}` };
      else {
        close();
        open = { number: h.number, title: h.title, spans: [], own: 0 };
      }
      open.spans.push(span(lines[i]!));
      continue;
    }
    open.spans.push(span(lines[i]!));
    if (lines[i]!.text.trim()) open.own++;
  }
  close();
  return out;
}

/** The piece a place of the text belongs to; null only for a page or offset the text does not have. */
export function pieceAt(pieces: readonly ReadingPiece[], page: number, offset: number): ReadingPiece | null {
  return pieces.find((p) => p.spans.some((s) => s.page === page && offset >= s.start && offset < s.end)) ?? null;
}

/** Every piece a passage touches. */
export function piecesOf(pieces: readonly ReadingPiece[], at: Span): ReadingPiece[] {
  return pieces.filter((p) => p.spans.some((s) => s.page === at.page && at.start < s.end && at.end > s.start));
}

/** Every piece with words on a page: what a picture of a part of it may show (a figure has no text of its own). */
export function piecesOnPage(map: PageTextMap, pieces: readonly ReadingPiece[], page: number): ReadingPiece[] {
  const text = map.pages.find((p) => p.page === page)?.text ?? '';
  return pieces.filter((p) => p.spans.some((s) => s.page === page && text.slice(s.start, s.end).trim() !== ''));
}

export function pieceName(p: Pick<ReadingPiece, 'kind' | 'number' | 'title'>): string {
  return p.kind === 'figure' ? p.number : p.number ? `§${p.number} ${p.title}` : p.title;
}

export function textOfPiece(map: PageTextMap, p: Pick<ReadingPiece, 'spans'>): string {
  const pages = new Map(map.pages.map((x) => [x.page, x.text]));
  return p.spans.map((s) => (pages.get(s.page) ?? '').slice(s.start, s.end)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The beginning of some spans, with at most so many characters. */
export function beginning(spans: readonly Span[], room: number): Span[] {
  const out: Span[] = [];
  for (const s of spans) {
    if (room <= 0) break;
    out.push({ ...s, end: Math.min(s.end, s.start + room) });
    room -= s.end - s.start;
  }
  return out;
}

const span = (l: Line): Span => ({ page: l.page, start: l.start, end: l.end });

function piece(versionId: Id, kind: ReadingPiece['kind'], number: string, title: string, spans: Span[]): ReadingPiece {
  const first = spans[0]!;
  const last = spans.at(-1)!;
  return { id: `${versionId}:${first.page}.${first.start}-${last.page}.${last.end}`, kind, number, title: title.replace(/\s+/g, ' ').trim(), page: first.page, spans };
}

function joined(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && last.page === s.page && last.end === s.start) last.end = s.end;
    else out.push({ ...s });
  }
  return out;
}

/** The lines of a page; each takes its line break with it, so that together they are the page's whole text. */
function linesOf(p: PageText): Line[] {
  const out: Line[] = [];
  let run = 0;
  for (let start = 0; start < p.text.length; ) {
    const nl = p.text.indexOf('\n', start);
    const end = nl < 0 ? p.text.length : nl + 1;
    while (run < p.runs.length && p.runs[run]!.e <= start) run++;
    let size = 0;
    let first: PageText['runs'][number] | undefined;
    for (let i = run; i < p.runs.length && p.runs[i]!.s < end; i++) {
      const r = p.runs[i]!;
      if (!p.text.slice(r.s, r.e).trim()) continue;
      first ??= r;
      size = Math.max(size, Math.hypot(r.t[2] ?? 0, r.t[3] ?? 0));
    }
    out.push({ page: p.page, start, end, text: p.text.slice(start, end).replace(/\s+/g, ' ').trim(), size, x: first?.t[4] ?? 0, y: first?.t[5] ?? 0 });
    start = end;
  }
  return out;
}

/** The size most characters have. */
function bodySize(lines: readonly Line[]): number {
  const n = new Map<number, number>();
  for (const l of lines) if (l.size > 0) n.set(Math.round(l.size * 10) / 10, (n.get(Math.round(l.size * 10) / 10) ?? 0) + l.text.length);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

function findHeadings(lines: readonly Line[], body: number): Heading[] | null {
  // First only lines set larger than the text; many styles set headings in the size of the text, so then any.
  for (const least of [body * 1.05, body * 0.98]) {
    const found = inSequence(lines, least);
    if (found.filter((h) => h.level === 1).length >= MIN_HEADINGS) return found;
  }
  return null;
}

/** Lines that are headings by name, or by a number that follows the one before: 1, 2, 2.1, 2.2, 3. */
function inSequence(lines: readonly Line[], least: number): Heading[] {
  const out: Heading[] = [];
  let at = [0, 0, 0];
  let roman = false;
  let ended = false;
  lines.forEach((l, i) => {
    if (l.size < least || l.text.length > 100) return;
    if (NAMED.test(l.text)) {
      out.push({ line: i, number: '', title: l.text, level: 1 });
      ended ||= /^(references|bibliography)$/i.test(l.text);
      return;
    }
    // Entries of the reference list are numbered too.
    if (ended || /[.,;:]$/.test(l.text) || /\.{4}|\d+(\s+\d+){3}/.test(l.text)) return;
    const num = NUMBERED.exec(l.text);
    const rom = num ? null : ROMAN.exec(l.text);
    if (!num && !rom) return;
    const parts = num ? num[1]!.split('.').map(Number) : [fromRoman(rom![1]!)];
    if (!!rom !== roman && at[0] !== 0) return;
    const next = parts.length === 1 ? parts[0] === at[0]! + 1
      : parts.length === 2 ? parts[0] === at[0] && parts[1] === at[1]! + 1
      : parts[0] === at[0] && parts[1] === at[1] && parts[2] === at[2]! + 1;
    if (!next) return;
    roman = !!rom;
    at = [parts[0]!, parts[1] ?? 0, parts[2] ?? 0];
    out.push({ line: i, number: (num ?? rom)![1]!, title: (num ?? rom)![2]!, level: parts.length as 1 | 2 | 3 });
  });
  return out;
}

function fromRoman(s: string): number {
  const v: Record<string, number> = { I: 1, V: 5, X: 10 };
  return [...s].reduce((sum, c, i) => sum + (v[c]! < (v[s[i + 1] ?? ''] ?? 0) ? -v[c]! : v[c]!), 0);
}

/** Captions of figures and tables: from "Figure 2:" while the lines go on directly below in the same size. */
function findCaptions(lines: readonly Line[], body: number, headings: ReadonlySet<number>): Map<number, { number: string; title: string; to: number }> {
  const out = new Map<number, { number: string; title: string; to: number }>();
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const first = lines[i]!;
    const m = CAPTION.exec(first.text);
    if (!m) continue;
    const number = m[1]!.replace(/^Fig\./, 'Figure').replace(/\s+/g, ' ');
    // "Figure 2: …" again is a sentence about it, not its caption.
    if (seen.has(number)) continue;
    seen.add(number);
    let to = i + 1;
    while (to < lines.length && to - i < MAX_CAPTION_LINES) {
      const l = lines[to]!;
      const above = lines[to - 1]!;
      if (headings.has(to) || !l.text || l.page !== first.page || CAPTION.test(l.text) || Math.abs(l.size - first.size) > first.size * 0.03) break;
      // In the size of the text nothing but the end of a sentence shows where the caption ends.
      if (first.size >= body * 0.97 && /[.!?]$/.test(above.text)) break;
      if (above.y - l.y > first.size * 1.8 || above.y < l.y) break;
      to++;
    }
    out.set(i, { number, title: m[2]!.slice(0, 200), to });
    i = to - 1;
  }
  return out;
}
