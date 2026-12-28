import { bodySize, MARK, unmarked, type Row } from './layout';
import { nameWords, plain } from './names';
import { pieces } from './people';

/** The title as printed on the first page, with the rows it takes, so that the authors can be looked for below it. */
export interface TitleFound { text: string; rows: Row[]; sure: boolean }

/** Mastheads, kinds of article and headings: large print that is no title (U-27). */
const NOT_TITLE = /^(?:(?:original |regular |invited |full |short |brief |long )?(?:research|review|data|methods?|technical|case|original|software|survey|perspective|opinion|commentary|editorial|letter|report|article|paper|communication|note|brief|protocol|study)s?(?: (?:article|paper|report|reports|note|letter|communication|study|series|protocol|articles|open access))*|open access|article info(?:rmation)?|abstract|introduction|contents?|table of contents|summary|keywords|highlights|graphical abstract|supplementary (?:material|information)|check for updates|crossmark|accepted manuscript|author manuscript|hhs public access|preprint|correspondence|article|paper|research|views|download|cite this.*|read online|metrics.*)$/i;
const MASTHEAD = /^(?:plos|frontiers|scientific reports|nature|elife|bmc|bmj|journal of|the journal|international journal|annals of|proceedings of|transactions|ieee|acm|elsevier|springer|wiley|mdpi|sciencedirect|contents lists|available online|peerj|joss|arxiv|www\.|https?:|doi|issn|isbn|vol(?:ume)?\.?\s*\d|nist |no\.\s*\d)/i;
const TEMPLATE = /^(?:untitled|title|template|document\d*|paper\s*\d*|manuscript|article|main|ms|microsoft word.*|slide \d+|.*\.(?:pdf|docx?|tex|dvi|ps|indd|eps|rtf|qxd|fm)|[\w.-]*\d{4,}[\w.-]*|.*\b(?:template|latex|author guidelines?|instructions (?:for|to) authors)\b.*|doi\s*:.*|10\.\d{4,}.*|.{0,3}|(?:joint )?proceedings of .*)$/i;

/** A title that the file gives itself, unless it names a file, a program or a template. */
export function usableTitle(t: unknown): string | null {
  if (typeof t !== 'string') return null;
  const s = t.replace(/<[^>]{1,20}>/g, '').replace(/\s+/g, ' ').trim();
  return s.length < 4 || s.length > 400 || TEMPLATE.test(s) || !/\p{L}{3}/u.test(s) ? null : s;
}

/** Raised and lowered figures that belong to a formula (δ13C, CO2) are kept; a footnote sign at the end is not. */
function raised(s: string, last: boolean): string {
  return s.replace(/(\S*?)(\s?)\uE000([\d+−–-]{1,4})\uE001(?=(.?))/gu, (m, before: string, gap: string, sign: string, next: string) =>
    (/^\p{L}$/u.test(next) || (!gap && (!last || next !== '' ? /\p{Lu}\p{Ll}?$/u.test(before) : /(?:CO|NO|SO|H|N|O|PM|CH|TiO|Te|Se)$/.test(before)))) ? before + gap + sign : m);
}

/** Rows joined as one text: a hyphen at the end of a line stays, since nobody can tell which are part of the word. */
export function joinRows(rows: readonly Row[]): string {
  let out = '';
  for (const [i, r] of rows.entries()) {
    const t = unmarked(raised(r.segments.map((s) => s.text).join(' '), i === rows.length - 1));
    out += !out ? t : /[-‐–—/]$/.test(out) && !/\s[-–—]$/.test(out) ? t : ` ${t}`;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** The large print of the upper part of the page, as blocks of rows that belong together. */
function blocks(rows: readonly Row[], top: number, bottom: number): { rows: Row[]; size: number }[] {
  const out: { rows: Row[]; size: number }[] = [];
  const upper = rows.filter((r) => r.y > bottom + (top - bottom) * 0.35);
  for (const r of upper) {
    // Not only the row before: a narrow column beside the title stands between its lines.
    const b = out.findLast((x) => {
      const last = x.rows.at(-1)!;
      return Math.abs(r.size - x.size) <= x.size * 0.06 && last.y - r.y < x.size * 2.4 && last.y - r.y > x.size * 0.3 && r.x0 < last.x1 && r.x1 > last.x0;
    });
    if (b) b.rows.push(r);
    else out.push({ rows: [r], size: r.size });
  }
  return out;
}

export function titleOnPage(rows: readonly Row[], view: readonly number[]): TitleFound | null {
  const [top, bottom] = [view[3] ?? 792, view[1] ?? 0];
  const body = bodySize(rows);
  const some = blocks(rows, top, bottom)
    .map((b) => ({ ...b, text: joinRows(b.rows) }))
    .filter((b) => {
      const words = b.text.split(' ').filter((w) => /\p{L}{2}/u.test(w)).length;
      return b.size > body * 1.08 && b.text.length >= 6 && b.text.length <= 400 && words >= 1 && !NOT_TITLE.test(b.text) && !(MASTHEAD.test(b.text) && words < 9 && b.rows.length === 1);
    })
    .map((b) => ({ ...b, words: b.text.split(' ').length }));
  if (!some.length) return null;
  // The largest wins; a single word or two in larger print above a longer line is a masthead.
  const best = [...some].sort((a, b) => weight(b) - weight(a) || b.rows[0]!.y - a.rows[0]!.y)[0]!;
  // "On the Divergences in de Sitter Space:" and the rest of it in smaller print; or capitals with large first letters.
  for (let i = rows.indexOf(best.rows.at(-1)!) + 1; i > 0 && i < rows.length && best.rows.length < 8; i++) {
    const [last, next] = [best.rows.at(-1)!, rows[i]!];
    const capitals = [...best.rows, next].every((r) => r.segments.length === 1 && /\p{Lu}{3}/u.test(r.text) && !/\p{Ll}/u.test(unmarked(r.text)));
    // A line that ends in "in" or "of" is not the last, however far the next one stands (a manuscript with wide lines).
    const open = /\s(?:in|of|the|an?|and|for|with|on|to|by|from|between|under)\s*$/i.test(last.text) && next.size > last.size * 0.95 && last.y - next.y < last.size * 3.2;
    if (open && next.segments.length === 1) { best.rows = [...best.rows, next]; best.text = joinRows(best.rows); continue; }
    if (!(/:\s*$/.test(last.text) || (capitals && next.size > last.size * 0.75)) || next.size < body * 1.08 || last.y - next.y > last.size * 2.1 || next.size >= last.size) break;
    if (next.segments.length !== 1 || NOT_TITLE.test(next.text)) break;
    best.rows = [...best.rows, next];
    best.text = joinRows(best.rows);
  }
  // A sign of open access before the first line, read as its first word.
  if (best.rows.length > 1 && /^open\s+\S/i.test(best.text) && (/^OPEN\s+\S*\p{Ll}/u.test(best.text) || best.rows.slice(1).every((r) => r.x0 > best.rows[0]!.x0 + r.size))) best.text = best.text.replace(/^open\s+/i, '');
  const rival = some.find((b) => b !== best && b.size > best.size * 0.97 && b.words > 3);
  return { text: best.text, rows: best.rows, sure: best.words >= 3 && best.size > body * 1.2 && !rival };
}
const weight = (b: { size: number; words: number }) => b.size * (b.words >= 4 ? 1 : b.words === 3 ? 0.85 : b.words === 2 ? 0.7 : 0.55);

/**
 * Blocks that could be a title though they are no larger than the text: set in the middle, in capitals or not. Whether one
 * is, only the names below it can tell.
 */
export function plainTitles(rows: readonly Row[], view: readonly number[]): Row[][] {
  const [x0, x1, top, bottom] = [view[0] ?? 0, view[2] ?? 612, view[3] ?? 792, view[1] ?? 0];
  const body = bodySize(rows);
  return blocks(rows, top, bottom).slice(0, 6)
    .filter((b) => {
      const t = joinRows(b.rows);
      return b.size > body * 0.95 && b.rows.length <= 5 && t.split(' ').length >= 3 && t.length <= 300 && !/[.:;,]$/.test(t) && !NOT_TITLE.test(t) && !MASTHEAD.test(t)
        && b.rows.every((r) => r.segments.length === 1 && Math.abs((r.x0 + r.x1) / 2 - (x0 + x1) / 2) < (x1 - x0) * 0.06);
    })
    .map((b) => b.rows);
}

/**
 * The first rows of a page in print of one size, as a word processor leaves a manuscript: a title only where a row with
 * several names, each with its mark, follows it.
 */
export function unmarkedTitle(rows: readonly Row[]): Row[] | null {
  for (let n = 1; n <= 3 && n < rows.length - 1; n++) {
    const some = rows.slice(0, n);
    const t = joinRows(some);
    const names = pieces(rows[n]!.text).filter((p) => nameWords(p));
    if (names.length >= 2 && rows[n]!.text.includes(MARK) && t.split(' ').length >= 4 && t.length <= 300 && !/[.;,]$/.test(t) && !NOT_TITLE.test(t) && !MASTHEAD.test(t) && !some.some((r) => r.segments.length > 1)) return some;
  }
  return null;
}

/** Whether the page prints this title but for a few words: one that its print lost, or names set beside it. */
export function nearlyPrinted(named: string, printed: string): boolean {
  const [want, got] = [plain(named).split(' '), plain(printed).split(' ')];
  let at = 0;
  let found = 0;
  for (const w of want) { const i = got.indexOf(w, at); if (i >= 0) { found++; at = i + 1; } }
  return want.length >= 6 && found >= want.length * 0.8;
}

/** The rows in which this text stands, wherever on the page and in whatever size. */
export function rowsHolding(rows: readonly Row[], text: string): Row[] | null {
  const want = plain(text).replace(/ /g, '');
  // A short one can stand anywhere by chance: it counts where it is a whole line.
  if (want.length < 8) {
    const row = want.length < 4 ? undefined : rows.find((r) => plain(unmarked(r.text)).replace(/ /g, '') === want);
    return row ? [row] : null;
  }
  for (let i = 0; i < rows.length; i++) {
    let got = '';
    for (let j = i; j < Math.min(rows.length, i + 9); j++) {
      got += plain(unmarked(rows[j]!.segments.map((s) => s.text).join(' '))).replace(/ /g, '');
      const at = got.indexOf(want);
      if (at >= 0) {
        if (at < plain(unmarked(rows[i]!.text)).replace(/ /g, '').length) return rows.slice(i, j + 1);
        break;
      }
      if (got.length > want.length * 2 + 200) break;
    }
  }
  return null;
}
