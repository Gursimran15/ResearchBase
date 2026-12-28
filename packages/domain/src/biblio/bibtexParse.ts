import type { Author, EntryType, PublicationStatus } from '../types';
import type { BibRecord } from './interchange';

/**
 * BibTeX and BibLaTeX import (REQ-LIB-02, TC-LIB-03). Written for ResearchBase after the maintained parser was
 * compared first, as D-27 requires ([evidence/P1_BIBTEX_PARSER_EVALUATION.md]): its output mixes generated HTML with
 * the input's own text, unescaped, so it cannot be turned into plain text reliably.
 *
 * - Plain text out: TeX accents, special letters and symbols become Unicode; formatting commands keep their text;
 *   braces go. Case is never changed. An unknown command is kept as text, with a warning.
 * - Nothing is guessed: a missing year stays missing, and the status is read only from what ResearchBase's own
 *   export writes (`pubstate`, or its `note` phrases) or from `@unpublished`; otherwise it is "unknown".
 * - A broken entry is not imported; the error names its key (or its line) and the parser resumes at the next entry.
 *   An abbreviation that is not defined reads as empty, with a warning, as in BibTeX.
 * - Input is bounded: an expanded value, all expansions in the file together, the nesting of commands and the work
 *   per name are limited (reviews M5-03, M6-02), so the text kept and converted is at most the file plus 16 MB.
 * - Keys are kept exactly as written, even when BibTeX could not use them (a warning says so).
 */

export interface BibtexError {
  /** The entry's key when it was read, else null. */
  key: string | null;
  /** Line of the entry's `@`, counted from 1. */
  line: number;
  message: string;
}

export interface BibtexParseResult {
  records: BibRecord[];
  /** Entries imported with a remark (type mapped, unknown TeX kept, key unusable in BibTeX). */
  warnings: string[];
  /** Entries not imported. */
  errors: BibtexError[];
}

/** The largest input read: a bibliography file, not a document. */
export const MAX_BIBTEX_CHARS = 50 * 2 ** 20;
/** The longest value after `@string` abbreviations are expanded; `#` can otherwise double a value per line. */
export const MAX_VALUE_CHARS = 2 ** 20;
/**
 * All `@string` expansions in one file together (review M6-02): a short abbreviation used in many fields and entries
 * could otherwise make a small file hold gigabytes. Real files use a few hundred kilobytes of journal names.
 */
export const MAX_EXPANDED_CHARS = 16 * 2 ** 20;
/** Commands nested deeper than this are not interpreted; their text is kept with braces and backslashes removed. */
export const MAX_TEX_DEPTH = 64;

/** A lookup in a table keyed by file text: only the table's own entries, never Object.prototype's (review M5-01). */
const own = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

class EntryError extends Error {}

/** One `@type{key, field = value, …}` as written, values still TeX. */
interface RawEntry {
  type: string;
  key: string;
  fields: Map<string, string>;
  line: number;
  /** Fields written twice; the first value is kept, as BibTeX does. */
  repeated: string[];
  /** Abbreviations used but not defined; each was read as an empty string, as BibTeX does. */
  undefinedMacros: string[];
}

/** Splits the file into raw entries, @string macros expanded. */
function scan(text: string): { entries: RawEntry[]; errors: BibtexError[]; warnings: string[] } {
  const entries: RawEntry[] = [];
  const errors: BibtexError[] = [];
  const warnings: string[] = [];
  /** Abbreviations the value being read uses without a definition. */
  let undefinedMacros: string[] = [];
  /** Abbreviations whose definition could not be read, by the line of their @string: using one is an error. */
  const brokenMacros = new Map<string, number>();
  let stringName: string | null = null;
  const macros = new Map<string, string>(MONTHS.map((m, i) => [m, String(i + 1)]));
  let i = 0;
  const n = text.length;
  // Line numbers are counted incrementally, never from the start again.
  let lineCount = 1;
  let lineUpTo = 0;
  /** Characters produced by abbreviations so far in this file. */
  let expanded = 0;
  const line = (pos: number) => { for (; lineUpTo < pos; lineUpTo++) if (text.charCodeAt(lineUpTo) === 10) lineCount++; return lineCount; };

  const ws = () => { while (i < n && /\s/.test(text[i]!)) i++; };
  const ident = () => {
    const s = i;
    while (i < n && /[^\s"#%'(),={}@]/.test(text[i]!)) i++;
    return text.slice(s, i);
  };
  /** True at the start of a line that begins an entry: where a broken value is cut off. */
  const entryStart = (pos: number) => {
    let k = pos;
    while (k > 0 && (text[k - 1] === ' ' || text[k - 1] === '\t')) k--;
    if (k > 0 && text[k - 1] !== '\n') return false;
    return /^@[A-Za-z]+\s*[{(]/.test(text.slice(pos, pos + 40));
  };
  /** A braced value from `{`, kept with its inner braces. */
  const braced = (): string => {
    const s = ++i;
    let depth = 1;
    while (i < n) {
      const c = text[i]!;
      if (c === '\\') { i += 2; continue; }
      if (c === '{') depth++;
      else if (c === '}' && --depth === 0) { i++; return text.slice(s, i - 1); }
      else if (c === '@' && entryStart(i)) throw new EntryError('a brace is not closed before the next entry');
      i++;
    }
    throw new EntryError('a brace is not closed before the end of the file');
  };
  const quoted = (): string => {
    const s = ++i;
    let depth = 0;
    while (i < n) {
      const c = text[i]!;
      if (c === '\\') { i += 2; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '"' && depth === 0) { i++; return text.slice(s, i - 1); }
      else if (c === '@' && entryStart(i)) throw new EntryError('a quote is not closed before the next entry');
      i++;
    }
    throw new EntryError('a quote is not closed before the end of the file');
  };
  /** value ( # value )* */
  const value = (): string => {
    let out = '';
    for (;;) {
      ws();
      const c = text[i];
      if (c === '{') out += braced();
      else if (c === '"') out += quoted();
      else {
        const word = ident();
        if (!word) throw new EntryError(`a value is missing near “${text.slice(i, i + 20)}”`);
        if (/^\d+$/.test(word)) out += word;
        else {
          const m = macros.get(word.toLowerCase());
          const broken = brokenMacros.get(word.toLowerCase());
          if (m === undefined && broken !== undefined) throw new EntryError(`the abbreviation “${word}” could not be read (its @string is on line ${broken})`);
          // BibTeX warns and reads an undefined abbreviation as empty; style files define many journal names.
          if (m === undefined) undefinedMacros.push(word);
          else {
            expanded += m.length;
            if (expanded > MAX_EXPANDED_CHARS) throw new EntryError(`its abbreviations expand the file past ${MAX_EXPANDED_CHARS / 2 ** 20} MB of text; it was not imported, nor any later entry using an abbreviation`);
            out += m;
          }
        }
      }
      if (out.length > MAX_VALUE_CHARS) throw new EntryError(`a value is longer than ${MAX_VALUE_CHARS / 2 ** 20} MB (abbreviations expanded)`);
      ws();
      if (text[i] !== '#') return out;
      i++;
    }
  };
  /** Skips past the next entry start, for recovery. */
  const resync = (from: number) => {
    i = from;
    while (i < n) {
      const at = text.indexOf('@', i);
      if (at < 0) { i = n; return; }
      if (entryStart(at)) { i = at; return; }
      i = at + 1;
    }
  };

  while (i < n) {
    const at = text.indexOf('@', i);
    if (at < 0) break;
    i = at + 1;
    const startLine = line(at);
    const type = ident().toLowerCase();
    ws();
    const open = text[i];
    if (!type || (open !== '{' && open !== '(')) continue; // an "@" in the text between entries
    const close = open === '{' ? '}' : ')';
    if (type === 'comment') {
      // @comment{…}: skipped whole; an unbalanced one is skipped to the next entry.
      try { if (open === '{') braced(); else resync(i); } catch { resync(at + 1); }
      continue;
    }
    i++;
    let key: string | null = null;
    undefinedMacros = [];
    stringName = null;
    try {
      if (type === 'preamble') { value(); ws(); if (text[i] !== close) throw new EntryError('the preamble is not closed'); i++; continue; }
      if (type === 'string') {
        ws();
        const name = ident();
        stringName = name || null;
        ws();
        if (!name || text[i] !== '=') throw new EntryError('an @string needs a name and a value');
        i++;
        const v = value();
        ws();
        if (text[i] !== close) throw new EntryError('the @string is not closed');
        i++;
        macros.set(name.toLowerCase(), v);
        if (undefinedMacros.length) warnings.push(`The @string “${name}” on line ${startLine} uses ${[...new Set(undefinedMacros)].map((m) => `“${m}”`).join(', ')}, which ${undefinedMacros.length > 1 ? 'are' : 'is'} not defined; ${undefinedMacros.length > 1 ? 'they were' : 'it was'} read as empty.`);
        continue;
      }
      ws();
      const ks = i;
      while (i < n && text[i] !== ',' && text[i] !== close && !/\s/.test(text[i]!)) i++;
      key = text.slice(ks, i);
      ws();
      const fields = new Map<string, string>();
      const repeated: string[] = [];
      if (text[i] === ',') {
        i++;
        for (;;) {
          ws();
          if (text[i] === close) break;
          if (i >= n) throw new EntryError('the entry is not closed before the end of the file');
          if (text[i] === '@' && entryStart(i)) throw new EntryError('the entry is not closed before the next entry');
          const name = ident().toLowerCase();
          ws();
          if (!name || text[i] !== '=') throw new EntryError(`a field is malformed near “${text.slice(i, i + 20).replace(/\s+/g, ' ')}”`);
          i++;
          const v = value();
          if (fields.has(name)) repeated.push(name);
          else fields.set(name, v);
          ws();
          if (text[i] === ',') { i++; continue; }
          if (text[i] === close) break;
          if (text[i] === '@' && entryStart(i)) throw new EntryError(`the entry is not closed before the next entry (a brace in “${name}” may close too late)`);
          throw new EntryError(`a comma is missing after the field “${name}”`);
        }
      } else if (text[i] !== close) {
        throw new EntryError('the key is not followed by a comma');
      }
      i++;
      if (!key) throw new EntryError('the entry has no key');
      entries.push({ type, key, fields, line: startLine, repeated, undefinedMacros: [...new Set(undefinedMacros)] });
    } catch (e) {
      if (!(e instanceof EntryError)) throw e;
      if (type === 'string' && stringName) { macros.delete(stringName.toLowerCase()); brokenMacros.set(stringName.toLowerCase(), startLine); }
      errors.push({ key: key || null, line: startLine, message: type === 'string' && stringName ? `the @string “${stringName}”: ${e.message}` : e.message });
      resync(Math.max(i, at + 1));
    }
  }
  return { entries, errors, warnings };
}

// ------------------------------------------------------------------ TeX to text

const ACCENT: Record<string, string> = {
  "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', '=': '\u0304', '.': '\u0307',
  u: '\u0306', v: '\u030C', H: '\u030B', c: '\u0327', k: '\u0328', r: '\u030A', d: '\u0323', b: '\u0331', t: '\u0361',
};
const LETTER: Record<string, string> = {
  i: 'ı', j: 'ȷ', o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', ss: 'ß', SS: 'SS', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å',
  dh: 'ð', DH: 'Ð', th: 'þ', TH: 'Þ', ng: 'ŋ', NG: 'Ŋ', dj: 'đ', DJ: 'Đ',
};
const SYMBOL: Record<string, string> = {
  '&': '&', '%': '%', $: '$', '#': '#', _: '_', '{': '{', '}': '}', ',': ' ', ';': ' ', ':': ' ', ' ': ' ', '!': '', '-': '', '@': '', '/': '', '\\': ' ',
  textbackslash: '\\', textasciitilde: '~', textasciicircum: '^', textless: '<', textgreater: '>', textbar: '|', textunderscore: '_',
  textendash: '–', textemdash: '—', textquoteleft: '‘', textquoteright: '’', textquotedblleft: '“', textquotedblright: '”',
  ldots: '…', dots: '…', textellipsis: '…', textregistered: '®', texttrademark: '™', copyright: '©', textcopyright: '©', S: '§', P: '¶',
  pounds: '£', textsterling: '£', euro: '€', texteuro: '€', textdegree: '°', guillemotleft: '«', guillemotright: '»', textperiodcentered: '·',
  textbullet: '•', dag: '†', ddag: '‡', textdagger: '†', LaTeX: 'LaTeX', TeX: 'TeX', BibTeX: 'BibTeX', quad: ' ', qquad: ' ', enspace: ' ', thinspace: ' ', relax: '', par: ' ', newline: ' ', linebreak: ' ', noindent: '', protect: '',
  // Mathematics, inside or outside $…$.
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', varpi: 'ϖ', rho: 'ρ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', sim: '∼', simeq: '≃', equiv: '≡', propto: '∝',
  infty: '∞', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', leftrightarrow: '↔', mapsto: '↦', ell: 'ℓ', partial: '∂', nabla: '∇',
  sum: '∑', prod: '∏', int: '∫', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩', emptyset: '∅', forall: '∀', exists: '∃', neg: '¬', wedge: '∧', vee: '∨',
  sqrt: '√', log: 'log', exp: 'exp', min: 'min', max: 'max', sin: 'sin', cos: 'cos', lim: 'lim', ast: '∗', star: '⋆', circ: '∘', langle: '⟨', rangle: '⟩', lvert: '|', rvert: '|', mid: '|',
};
/** Commands whose argument is the text: formatting, boxes, case protection. */
const KEEP_ARGUMENT = new Set([
  'emph', 'textit', 'textbf', 'textsc', 'textrm', 'textsf', 'texttt', 'textup', 'textsl', 'textnormal', 'textmd', 'mbox', 'hbox', 'text', 'textsuperscript', 'textsubscript',
  'mathrm', 'mathit', 'mathbf', 'mathsf', 'mathtt', 'mathcal', 'mathbb', 'mathfrak', 'boldsymbol', 'operatorname', 'ensuremath', 'NoCaseChange', 'nocase', 'uppercase', 'lowercase', 'MakeUppercase', 'MakeLowercase', 'enquote', 'foreignlanguage', 'url', 'path', 'doi',
]);
/** Font switches that apply to the rest of their group: dropped. */
const SWITCH = new Set(['em', 'it', 'bf', 'sc', 'rm', 'sf', 'tt', 'sl', 'up', 'itshape', 'bfseries', 'scshape', 'rmfamily', 'sffamily', 'ttfamily', 'upshape', 'slshape', 'normalfont', 'small', 'footnotesize', 'large', 'Large', 'tiny', 'scriptsize', 'normalsize', 'huge', 'Huge', 'displaystyle', 'textstyle']);
const SUPERSCRIPT: Record<string, string> = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', n: 'ⁿ', i: 'ⁱ' };
const SUBSCRIPT: Record<string, string> = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋' };

/**
 * Plain text of a TeX field value. `unknown` collects the names of commands kept as text. `verbatim` keeps every
 * character but the outer braces (URLs and DOIs, where `%`, `_` and `~` are literal).
 */
export function texToText(tex: string, unknown?: Set<string>, depth = 0): string {
  // Deeper than this, nothing is interpreted: recursion per nested argument would otherwise exhaust the stack.
  if (depth > MAX_TEX_DEPTH) return tex.replace(/\\[A-Za-z]+\*?|\\.|[{}$]/g, ' ').normalize('NFC').replace(/\s+/g, ' ').trim();
  const inner = (s: string) => texToText(s, unknown, depth + 1);
  let i = 0;
  const n = tex.length;
  /** The next group or single character, as raw TeX, for accent and argument handling. */
  const argument = (): string => {
    while (i < n && (tex[i] === ' ' || tex[i] === '\n' || tex[i] === '\t')) i++;
    if (tex[i] === '{') {
      const s = ++i;
      let depth = 1;
      while (i < n) {
        const c = tex[i]!;
        if (c === '\\') { i += 2; continue; }
        if (c === '{') depth++;
        else if (c === '}' && --depth === 0) { i++; return tex.slice(s, i - 1); }
        i++;
      }
      return tex.slice(s);
    }
    if (tex[i] === '\\') {
      const s = i++;
      if (/[A-Za-z]/.test(tex[i] ?? '')) while (i < n && /[A-Za-z]/.test(tex[i]!)) i++;
      else i++;
      return tex.slice(s, i);
    }
    const cp = tex.codePointAt(i);
    if (cp === undefined) return '';
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    return ch;
  };
  const script = (map: Record<string, string>, mark: string): string => {
    const arg = argument();
    const text = inner(arg);
    return [...text].every((c) => own(map, c)) ? [...text].map((c) => own(map, c)).join('') : `${mark}${text.length > 1 ? `(${text})` : text}`;
  };
  let out = '';
  while (i < n) {
    const c = tex[i]!;
    if (c === '\\') {
      i++;
      let name: string;
      if (/[A-Za-z]/.test(tex[i] ?? '')) {
        const s = i;
        while (i < n && /[A-Za-z]/.test(tex[i]!)) i++;
        name = tex.slice(s, i);
        // A starred command (\section*): the star belongs to it. A symbol keeps a following star: $\alpha*\beta$.
        if (tex[i] === '*' && !Object.hasOwn(SYMBOL, name)) i++;
        // A control word swallows the spaces after it.
        while (i < n && tex[i] === ' ') i++;
      } else {
        name = tex[i] ?? '';
        i++;
      }
      const accent = name.length === 1 ? own(ACCENT, name) : undefined;
      const letter = own(LETTER, name);
      const symbol = own(SYMBOL, name);
      if (accent !== undefined) {
        const base = inner(argument());
        let first = [...base][0] ?? ' ';
        const rest = base.slice(first.length);
        // \'\i is the TeX spelling of í: the accent goes on a dotted i (or j), as Unicode composes it (review M5-02).
        if (first === 'ı') first = 'i';
        else if (first === 'ȷ') first = 'j';
        out += first + accent + rest;
      } else if (letter !== undefined) {
        out += letter;
      } else if (symbol !== undefined) {
        out += symbol;
      } else if (KEEP_ARGUMENT.has(name)) {
        const arg = argument();
        out += name === 'url' || name === 'path' || name === 'doi' ? arg : inner(arg);
      } else if (name === 'href') {
        argument();
        out += inner(argument());
      } else if (name === 'frac') {
        const a = inner(argument());
        const b = inner(argument());
        out += `${a}/${b}`;
      } else if (SWITCH.has(name)) {
        // dropped
      } else if (name) {
        unknown?.add(`\\${name}`);
        // Kept readable: a space separates the name from a group or a word that follows.
        out += `\\${name}${/^[A-Za-z]+$/.test(name) && /^[{A-Za-z]/.test(tex[i] ?? '') ? ' ' : ''}`;
      }
      continue;
    }
    if (c === '{' || c === '}') { i++; continue; }
    if (c === '$') { i++; continue; } // mathematics is read like the rest
    if (c === '^') { i++; out += script(SUPERSCRIPT, '^'); continue; }
    if (c === '_' ) { i++; out += script(SUBSCRIPT, '_'); continue; }
    if (c === '~') { out += ' '; i++; continue; }
    if (c === '-' && tex.startsWith('---', i)) { out += '—'; i += 3; continue; }
    if (c === '-' && tex.startsWith('--', i)) { out += '–'; i += 2; continue; }
    if (c === '`' && tex.startsWith('``', i)) { out += '“'; i += 2; continue; }
    if (c === "'" && tex.startsWith("''", i)) { out += '”'; i += 2; continue; }
    if (c === '`') { out += '‘'; i++; continue; }
    out += c;
    i++;
  }
  return out.normalize('NFC').replace(/\s+/g, ' ').trim();
}

// ------------------------------------------------------------------ names

/** Splits at a separator that stands at brace depth 0. */
function splitTop(s: string, sep: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let k = 0; k < s.length; k++) {
    const c = s[k]!;
    if (c === '\\') { k++; continue; }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (depth === 0) {
      sep.lastIndex = k;
      const m = sep.exec(s);
      if (m && m.index === k) { parts.push(s.slice(start, k)); start = k + m[0].length; k = start - 1; }
      // A separator that starts with white space and fails at the start of a run fails inside it too: skip the run,
      // so a long run of spaces costs linear time, not quadratic (review M5-03).
      else if (/\s/.test(c)) while (k + 1 < s.length && /\s/.test(s[k + 1]!)) k++;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

/** True when s is one brace group: its first brace closes at its last character. */
function wholeGroup(s: string): boolean {
  if (s[0] !== '{' || s[s.length - 1] !== '}') return false;
  let depth = 0;
  for (let k = 0; k < s.length; k++) {
    const c = s[k]!;
    if (c === '\\') { k++; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return k === s.length - 1;
  }
  return false;
}

/** First character's case at brace depth 0; a word starting with a group counts as upper case (BibTeX's rule, simplified). */
const startsLower = (word: string) => /^[a-z]/.test(word) || /^\\[a-z]+\s*\{?[a-z]/.test(word) && !/^\{/.test(word);

/**
 * Names in BibTeX's three forms: "First von Last", "von Last, First" and "von Last, Jr, First". The "von" part joins
 * the family name and "Jr" follows it, so that the name is written back the same way. A name entirely in braces is
 * corporate. "and others" is dropped (with a warning by the caller).
 */
export function parseNames(field: string, unknown?: Set<string>): { authors: Author[]; others: boolean } {
  const out: Author[] = [];
  let others = false;
  for (const raw of splitTop(field.trim(), /\s+and\s+/iy)) {
    const name = raw.trim();
    if (!name) continue;
    if (name.toLowerCase() === 'others') { others = true; continue; }
    if (wholeGroup(name)) {
      out.push({ given: '', family: texToText(name, unknown), corporate: true });
      continue;
    }
    const parts = splitTop(name, /,/y).map((p) => p.trim());
    const text = (s: string) => texToText(s, unknown);
    if (parts.length >= 2) {
      const family = text(parts[0]!);
      const jr = parts.length >= 3 ? text(parts[1]!) : '';
      const given = text(parts.slice(parts.length >= 3 ? 2 : 1).join(' '));
      out.push({ given, family: jr ? `${family} ${jr}` : family });
      continue;
    }
    const words = splitTop(name, /\s+/y).filter(Boolean);
    if (words.length === 1) { out.push({ given: '', family: text(words[0]!) }); continue; }
    // The von part starts at the first lower-case word before the last word; it and the rest are the family name.
    const last = words.length - 1;
    let vs = -1;
    for (let k = 0; k < last && vs < 0; k++) if (startsLower(words[k]!)) vs = k;
    if (vs < 0) out.push({ given: text(words.slice(0, last).join(' ')), family: text(words[last]!) });
    else out.push({ given: text(words.slice(0, vs).join(' ')), family: text(words.slice(vs).join(' ')) });
  }
  return { authors: out, others };
}

// ------------------------------------------------------------------ records

const TYPE: Record<string, EntryType> = {
  article: 'article', inproceedings: 'inproceedings', conference: 'inproceedings', phdthesis: 'phdthesis', thesis: 'phdthesis', mastersthesis: 'mastersthesis', techreport: 'techreport', report: 'techreport',
  book: 'book', mvbook: 'book', collection: 'book', proceedings: 'book', incollection: 'incollection', inbook: 'incollection', dataset: 'dataset',
  misc: 'misc', online: 'misc', unpublished: 'misc', electronic: 'misc', www: 'misc',
};
const STATUS_NOTE: [RegExp, PublicationStatus][] = [[/^to appear\.?$/i, 'accepted'], [/^preprint\.?$/i, 'preprint'], [/^under review\.?$/i, 'under-review'], [/^unpublished manuscript\.?$/i, 'unpublished']];
const PUBSTATE: Record<string, PublicationStatus> = { forthcoming: 'accepted', inpress: 'accepted', prepublished: 'preprint', submitted: 'under-review' };
const SAFE_KEY = /^[A-Za-z0-9_:\-.+/]+$/;

function toRecord(e: RawEntry, warnings: string[]): BibRecord {
  const unknown = new Set<string>();
  const f = (name: string) => e.fields.get(name);
  const t = (name: string) => { const v = f(name); return v === undefined ? '' : texToText(v, unknown); };
  // DOIs, URLs and identifiers: written as is, but files (and ResearchBase's own export) often escape TeX's specials.
  const verbatim = (name: string) => (f(name) ?? '').replace(/\\textasciitilde(\{\})?/g, '~').replace(/\\([_%&#$~^])/g, '$1').replace(/[{}]/g, '').trim();
  const type = own(TYPE, e.type) ?? 'misc';
  const label = `“${e.key}”`;
  if (!own(TYPE, e.type)) warnings.push(`Entry ${label} is a @${e.type}; it was imported as a miscellaneous entry.`);
  // Editors stand apart, but where a paper that is no book names nobody else, they are all there is.
  const alone = !f('author') && !!f('editor') && type !== 'book';
  const { authors, others } = parseNames(f('author') ?? (alone ? f('editor') : '') ?? '', unknown);
  const edited = alone || !f('editor') ? { authors: [], others: false } : parseNames(f('editor')!, unknown);
  if (others || edited.others) warnings.push(`Entry ${label} lists further authors as “others”; only the named authors were imported.`);
  if (alone) warnings.push(`Entry ${label} has editors but no authors; the editors were imported as its authors.`);
  const yearText = t('year') || t('date');
  const year = /\b(\d{4})\b/.exec(yearText)?.[1];
  const venueField = ({ article: ['journal', 'journaltitle'], inproceedings: ['booktitle'], techreport: ['institution'], phdthesis: ['school', 'institution'], mastersthesis: ['school', 'institution'], incollection: ['booktitle'], book: [], dataset: [], misc: ['howpublished', 'journal', 'journaltitle', 'booktitle', 'publisher'] } as const)[type];
  const venue = (venueField as readonly string[]).map(t).find(Boolean) ?? '';
  const publisher = t('publisher') || (type === 'dataset' ? t('howpublished') || t('organization') : type === 'book' ? t('organization') : '');
  let doi = verbatim('doi').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');
  const prefix = (verbatim('archiveprefix') || verbatim('eprinttype')).toLowerCase();
  let arxiv = prefix === 'arxiv' ? verbatim('eprint') : '';
  const fromDoi = /^10\.48550\/arxiv\.(.+)$/i.exec(doi);
  if (!arxiv && fromDoi) arxiv = fromDoi[1]!;
  const note = t('note');
  const pubstate = verbatim('pubstate').toLowerCase();
  const status: PublicationStatus = e.type === 'unpublished' ? 'unpublished' : own(PUBSTATE, pubstate) ?? STATUS_NOTE.find(([re]) => re.test(note))?.[1] ?? 'unknown';
  const tags = t('keywords').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (!SAFE_KEY.test(e.key) || e.key.length > 120) warnings.push(`Entry ${label}: the key has characters BibTeX cannot use; it was kept as written.`);
  if (e.repeated.length) warnings.push(`Entry ${label} gives ${[...new Set(e.repeated)].map((r) => `“${r}”`).join(', ')} twice; the first value was kept.`);
  if (f('crossref')) warnings.push(`Entry ${label} refers to “${verbatim('crossref')}”; fields it would inherit were not filled in.`);
  const record: BibRecord = {
    entryType: type, title: t('title'), authors, year: year ? Number(year) : null, venue, abstract: t('abstract'), citationKey: e.key, status, tags,
  };
  const volume = t('volume');
  const pages = t('pages');
  const url = verbatim('url');
  const number = t('number') || t('issue');
  const series = t('series');
  if (volume) record.volume = volume;
  if (number) record.number = number;
  if (pages) record.pages = pages;
  // A miscellaneous entry may have only its publisher as its place, which is then said once.
  if (publisher && publisher !== venue) record.publisher = publisher;
  if (series) record.series = series;
  if (edited.authors.length) record.editors = edited.authors;
  if (doi) record.doi = doi;
  if (arxiv) record.arxiv = arxiv;
  if (url) record.url = url;
  if (!record.title) warnings.push(`Entry ${label} has no title.`);
  if (unknown.size) warnings.push(`Entry ${label}: TeX commands kept as text: ${[...unknown].sort().join(', ')}.`);
  if (e.undefinedMacros.length) warnings.push(`Entry ${label} uses ${e.undefinedMacros.map((m) => `“${m}”`).join(', ')}, which ${e.undefinedMacros.length > 1 ? 'are' : 'is'} not defined in the file; ${e.undefinedMacros.length > 1 ? 'they were' : 'it was'} left out. Add the @string definitions, or correct the details after importing.`);
  return record;
}

export function parseBibtex(text: string): BibtexParseResult {
  if (text.length > MAX_BIBTEX_CHARS) return { records: [], warnings: [], errors: [{ key: null, line: 1, message: `The file is larger than ${MAX_BIBTEX_CHARS / 2 ** 20} MB; it was not read.` }] };
  const { entries, errors, warnings } = scan(text.replace(/^\uFEFF/, ''));
  const seen = new Map<string, number>();
  const records: BibRecord[] = [];
  for (const e of entries) {
    const firstLine = seen.get(e.key);
    if (firstLine !== undefined) { errors.push({ key: e.key, line: e.line, message: `the key is also used by the entry on line ${firstLine}; only the first was imported` }); continue; }
    seen.set(e.key, e.line);
    // An unexpected failure in one entry is that entry's error, never the file's (review M5-01).
    const before = warnings.length;
    try {
      records.push(toRecord(e, warnings));
    } catch (err) {
      warnings.length = before;
      errors.push({ key: e.key, line: e.line, message: `it could not be converted (${err instanceof Error ? err.message.slice(0, 200) : 'unknown error'})` });
    }
  }
  return { records, warnings, errors };
}
