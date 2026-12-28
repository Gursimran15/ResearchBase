import type { PageText } from '../pdftext';
import type { Row } from './layout';
import { unmarked } from './layout';
import { isPlaceholder } from './placeholders';

/** A DOI or arXiv identifier that is the paper's own, and not one of a dataset, a reference or another paper it names (U-10). */

const DOI = /\b(10\.\d{4,9}\/[^\s"<>{}|\\^`]+)/gi;
/** Archives of data, software and registered plans: what they name is seldom the paper itself. */
const DATA_PREFIX = /^10\.(?:5281|17605|5061|6084|17632|7910|6019|2210|11588|48321|18112|3886|5255|15468|1594|24433|17863|7488|15129|6073|5524|48324|5517|17616)\//i;
const DATA_WORDS = /\b(?:data(?:set|base)?s?|deposited|supplement\w*|repository|zenodo|dryad|figshare|osf|code|software|archived?|protocol|pre-?print|peer review|referee|reviewer\w*|corrigend\w*|erratum|correction to|interactive comment|discussion started|companion)\b/i;
/** A sentence that leads to a DOI on the next line. A title above it does not: "A Data Set of Edge Caches" is a paper. */
const LEADS_ON = /(?:[:,(]|\b(?:at|in|under|from|with|as|is|are|via|see|available|deposited|archived|accessible|hosted|found|identifier|url|accession)\b)\s*$/i;
const OWN_WORDS = /\b(?:digital object identifier|cite (?:this|as)|citation|how to cite|https?:\/\/(?:dx\.)?doi\.org\/|doi\s*:?)\s*$/i;

/** Without the closing punctuation of the sentence and an unbalanced closing bracket. */
export function trimDoi(raw: string): string | null {
  // A typesetter's hyphens, and the address of the journal printed right behind.
  let doi = raw.replace(/[\u2010-\u2013\u2212]/g, '-').replace(/(?<=\w)(?:https?:\/\/|www\.).*$/i, '');
  // The next word of the page, joined by the full stop: "10.1234/ab.013.Author manuscript".
  doi = doi.replace(/(?<=\d)\.(?:Author|Research|Received|Accepted|Copyright|Abstract|Introduction|Published|Supplement\w*|This|The|For|See|Available|Correspondence)$/, '');
  for (;;) {
    const before = doi;
    doi = doi.replace(/[.,;:'’”]+$/, '');
    if (doi.endsWith(')') && (doi.match(/\(/g)?.length ?? 0) < (doi.match(/\)/g)?.length ?? 0)) doi = doi.slice(0, -1);
    if (doi.endsWith(']') && !doi.includes('[')) doi = doi.slice(0, -1);
    if (doi === before) break;
  }
  // A part of a paper has a DOI of its own beside the paper's: an abstract of eLife, a figure or table of PLOS.
  doi = doi.replace(/^(10\.7554\/elife\.\d{5})\.\d{3}$/i, '$1').replace(/^(10\.1371\/journal\.p[a-z]{3}\.\d{7})\.[gtse]\d{3}$/i, '$1');
  // One that ends in a hyphen is cut off; a template's mask (10.1145/XXXXXXX.XXXXXXX) is none (Run 4 W1).
  return doi.length > 7 && !doi.endsWith('-') && !isPlaceholder('doi', doi) ? doi.toLowerCase() : null;
}

/** A DOI that a line break cut in two is put together where the first half cannot be its end. */
const joined = (text: string) => text.replace(/(10\.\d{4,9}\/[^\s"<>]*)\n(?=([^\s"<>]+))/gi, (m, a: string, next: string) =>
  (/[/._(-]$/.test(a) && /[\da-z]/i.test(next) && !/^(?:https?|doi|www)/i.test(next) ? a : m)).replace(/(10\.\d{4,9})\s*\n?\s*\/\s*\n?(?=[^\s])/gi, '$1/')
  // "https:// doi. org/ 10. 7554/ eLife. 101163": a typesetter's gaps after each sign.
  .replace(/(?:https?:\/\/ ?)?\bdoi\. org\/ (10\. \d{4,9}\/ ?(?:[\w-]+\. )*[\w()-]+)/gi, (_m, d: string) => `https://doi.org/${d.replace(/ /g, '')}`);

const embeddedKeys = ['prism:doi', 'pdfx:doi', 'crossmark:doi', 'dc:identifier', 'prism:url', 'pdfx:wps-articledoi', 'doi', 'DOI', 'WPS-ARTICLEDOI', 'Subject', 'Title', 'dc:description', 'dc:title', 'Keywords'];
export function embeddedDoi(info: Record<string, unknown> & { xmp?: Record<string, string | string[]> }): string | null {
  for (const from of [info.xmp ?? {}, info, (info.Custom ?? {}) as Record<string, unknown>]) for (const k of embeddedKeys) {
    const v = (from as Record<string, unknown>)[k];
    const m = typeof v === 'string' ? new RegExp(DOI.source, 'i').exec(v) : null;
    const doi = m && trimDoi(m[1]!);
    if (doi && !DATA_PREFIX.test(doi)) return doi;
  }
  return null;
}

/** Whether the pages show this very DOI, also where a line break or a typesetter's gaps cut it. */
export function showsDoi(first: readonly string[], doi: string): boolean {
  const text = joined(first.join('\n'));
  const whole = [...text.matchAll(DOI)].map((m) => trimDoi(m[1]!));
  if (whole.includes(doi)) return true;
  // The beginning of a longer one is another paper's.
  return !whole.some((d) => d?.startsWith(doi)) && text.replace(/[\u2010-\u2013\u2212]/g, '-').replace(/\s+/g, '').toLowerCase().includes(doi);
}

/**
 * The paper's own DOI by where it stands: in the head or foot of a page, in the line that says how to cite the paper, or on
 * a line of its own. One within a sentence belongs to something else, and so does one beside words of data.
 */
export function ownDoi(first: readonly string[], rows: readonly Row[], page: PageText | undefined): string | null {
  const scores = new Map<string, number[]>();
  const [top, bottom] = [page?.view[3] ?? 792, page?.view[1] ?? 0];
  const height = top - bottom;
  for (const [n, raw] of first.entries()) {
    const text = joined(raw);
    for (const m of text.matchAll(DOI)) {
      let doi = trimDoi(m[1]!);
      if (!doi) continue;
      // The number of the page, printed beside it, is no part of it.
      if (n === 0 && /\d$/.test(doi)) {
        const apart = rows.flatMap((r) => r.segments.flatMap((s) => [...unmarked(s.text).matchAll(DOI)].map((x) => trimDoi(x[1]!)))).find((x) => x && x.length < doi!.length && doi!.startsWith(x) && /^\d{1,5}$/.test(doi!.slice(x.length)));
        if (apart) doi = apart;
      }
      const line = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
      const before = text.slice(Math.max(0, m.index - 160), m.index).replace(/\s+/g, ' ');
      const rest = text.slice(m.index + m[1]!.length).split('\n')[0]!;
      let score = 1;
      if (OWN_WORDS.test(line) || /^\s*$/.test(line)) score += 1;
      if (/(?:cite (?:this|as)|citation|how to cite)/i.test(before) || /(?:^|\n)\s*(?:citation|cite (?:this|as)|how to cite)\b(?:(?!\n\s*\n|\bdoi\b)[\s\S]){0,700}(?:doi\s*:?|https?:\S*)\s*$/i.test(text.slice(Math.max(0, m.index - 720), m.index))) score += 3;
      if (line.replace(/https?:\S*$|doi\s*:?\s*$/i, '').trim().length < 60 && rest.trim().length < 60) score += 1;
      const row = n === 0 ? rows.find((r) => unmarked(r.text).replace(/ /g, '').toLowerCase().includes(doi.slice(0, 14))) : undefined;
      if (row && (row.y > bottom + height * 0.8 || row.y < bottom + height * 0.16)) score += 2;
      // The page after a cover is as good as the first.
      if (n > 0 && first[0]!.length > 800) score -= 1;
      const alone = !line.replace(/https?:\S*$|doi\s*:?\s*$/i, '').trim();
      if (DATA_WORDS.test(before.slice(-110)) && !/digital object identifier\s*$/i.test(before) && !/cite/i.test(before.slice(-110)) && (!alone || LEADS_ON.test(before.replace(/(?:https?:\S*|doi\s*:?)\s*$/i, '')))) score -= 3;
      // Within a sentence, unless that sentence is about this paper.
      if (/\p{Ll}{2,} \p{Ll}{1,} \p{Ll}{2,}/u.test(line) && !/\b(?:this|available|published|online|copyright|licen[cs]\w*|cite|citation|article|version)\b/i.test(before)) score -= 2;
      if (DATA_PREFIX.test(doi)) score -= 4;
      scores.set(doi, [...(scores.get(doi) ?? []), score]);
    }
  }
  // Printed twice says a little more, printed thirty times no more than that.
  const found = [...scores].map(([doi, all]): [string, number] => [doi, Math.max(...all) + (all.length > 1 ? 0.5 : 0)]);
  const [best, next] = found.sort((a, b) => b[1] - a[1]);
  if (!best || best[1] < 2.5) return null;
  // Two that stand alike: nobody can say from the page which is the paper's.
  return next && next[1] >= best[1] && !best[0].startsWith(next[0]) && !next[0].startsWith(best[0]) ? null : best[0];
}

const NEW = String.raw`\d{4}\.\d{4,5}`;
const OLD = String.raw`(?:astro-ph|cond-mat|gr-qc|hep-(?:ex|lat|ph|th)|math-ph|nlin|nucl-(?:ex|th)|physics|quant-ph|math|cs|q-bio|q-fin|stat|adap-org|alg-geom|chao-dyn|cmp-lg|comp-gas|dg-ga|funct-an|patt-sol|q-alg|solv-int|supr-con|acc-phys|ao-sci|atom-ph|bayes-an|chem-ph|mtrl-th|plasm-ph)(?:\.[A-Z]{2})?\/\d{7}`;
const ARXIV = new RegExp(String.raw`\barXiv:\s?(${NEW}|${OLD})(v\d+)?\b`, 'i');
/** The stamp arXiv prints at the margin: identifier, subject and day. */
const STAMP = new RegExp(String.raw`arXiv:\s?(${NEW}|${OLD})(?:v\d+)?\s*\[[\w.-]+\]\s*\d{1,2}\s+([A-Z][a-z]{2})\s+(\d{4})`, 'i');

export function detectArxivId(text: string): string | null {
  return ARXIV.exec(text)?.[1] ?? null;
}

/** The stamp, or a line of the first page that holds the identifier and little else. One in a sentence is another paper's. */
export function ownArxiv(page: string): { id: string; year: number | null } | null {
  const stamp = STAMP.exec(page.replace(/\n/g, ' '));
  if (stamp) return { id: stamp[1]!, year: Number(stamp[3]) };
  for (const line of page.split('\n')) {
    const m = ARXIV.exec(line);
    if (m && line.replace(m[0], '').replace(/https?:\S*|preprint|\[[\w.-]+\]/gi, '').trim().length < 24) return { id: m[1]!, year: null };
  }
  return null;
}

/** The year in which a paper with this identifier was first sent to arXiv. */
export function arxivYear(id: string): number | null {
  const yy = /^(\d{2})\d{2}\./.exec(id)?.[1] ?? /\/(\d{2})\d{5}$/.exec(id)?.[1];
  return yy ? (Number(yy) > 90 ? 1900 : 2000) + Number(yy) : null;
}
