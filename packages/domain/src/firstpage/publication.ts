import type { EntryType, PublicationStatus } from '../types';
import { arxivYear } from './identifiers';
import { bodySize, unmarked, type Row } from './layout';
import { placeholderReason, templateLine, templateYears, usableVolume } from './placeholders';

/** Where and when a paper appeared, from its head, foot, licence and citation lines (U-04). */
export interface Publication {
  year: number | null;
  venue: string | null;
  entryType: EntryType | null;
  volume: string | null;
  number: string | null;
  pages: string | null;
  /** What the page suggests. It opens nothing: templates print a venue on submissions too (D-99). */
  status: PublicationStatus | null;
  /** A venue that the file names and no page shows: it is offered, not filled in (REQ-LIB-10). */
  unshownVenue?: string;
  /** Values a template printed before its authors filled them in: never taken, shown with the reason (Run 4 W1). */
  placeholders?: { field: string; value: string; reason: string }[];
}

const YEAR = /\b(19[5-9]\d|20[0-4]\d)\b/g;
const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';

/** Journals that a DOI names by itself. */
const BY_DOI: [RegExp, string][] = [
  [/^10\.5194\/isprs-archives-/, 'The International Archives of the Photogrammetry, Remote Sensing and Spatial Information Sciences'], [/^10\.5194\/isprs-annals-/, 'ISPRS Annals of the Photogrammetry, Remote Sensing and Spatial Information Sciences'],
  [/^10\.1371\/journal\.pone\./, 'PLOS ONE'], [/^10\.1371\/journal\.pbio\./, 'PLOS Biology'], [/^10\.1371\/journal\.pcbi\./, 'PLOS Computational Biology'], [/^10\.1371\/journal\.pgen\./, 'PLOS Genetics'],
  [/^10\.1371\/journal\.pmed\./, 'PLOS Medicine'], [/^10\.1371\/journal\.pntd\./, 'PLOS Neglected Tropical Diseases'], [/^10\.1371\/journal\.ppat\./, 'PLOS Pathogens'],
  [/^10\.1038\/(?:s41598-|srep\d)/, 'Scientific Reports'], [/^10\.1038\/(?:s41467-|ncomms\d)/, 'Nature Communications'], [/^10\.7554\/elife\./, 'eLife'], [/^10\.7717\/peerj\.\d/, 'PeerJ'], [/^10\.7717\/peerj-cs\./, 'PeerJ Computer Science'],
  [/^10\.21105\/joss\./, 'Journal of Open Source Software'], [/^10\.1136\/bmjopen-/, 'BMJ Open'],
];

/** Conferences by the short names their papers print, with the words for a full name. */
const CONFERENCES: [RegExp, string][] = [
  [/neural information processing systems|\bNeurIPS\b|\bNIPS\s+(?:19|20)\d\d/i, 'Advances in Neural Information Processing Systems'],
  [/international conference on machine learning/i, 'International Conference on Machine Learning'],
  [/international conference on learning representations|conference paper at ICLR/i, 'International Conference on Learning Representations'],
  [/international conference on artificial intelligence and statistics/i, 'International Conference on Artificial Intelligence and Statistics'],
];

const COPYRIGHT = new RegExp(`(?:©|\\(c\\)|c\\s*⃝|copyright|\\bc©)\\s*(?:the\\s+author\\(?s?\\)?[\\s,]*)?[^\\n]{0,60}?\\b((?:19|20)\\d\\d)\\b`, 'i');
const PUBLISHED = new RegExp(`(?:published(?:\\s+online)?|available online|first published|publication date|date of publication)\\s*:?\\s*(?:on\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?(?:${MONTH}\\s*)?(?:\\d{1,2}(?:st|nd|rd|th)?,?\\s+)?((?:19|20)\\d\\d)\\b`, 'i');
const DAY = new RegExp(`^(?:(?:dated?|version|draft|this version|current version|first version|revised)\\s*:?\\s*(?:of\\s+)?)?(?:\\p{L}+day,?\\s+)?(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?${MONTH}\\s*(?:\\d{1,2}(?:st|nd|rd|th)?)?,?\\s+((?:19|20)\\d\\d)\\W*$`, 'iu');
const CITE = /(?:^|\n)\s*(?:citation|cite this (?:article|paper)(?: as)?|how to cite(?: this article)?|to cite this article|please cite this article as|cite as|recommended citation)\s*:?\s*/i;

/** "Sensors 2020, 20, 1", "BMC Bioinformatics 2009, 10:421", "Atmos. Chem. Phys., 20, 1–20, 2020", "J. Mach. Learn. Res. 15 (2014) 1929-1958". */
const NAME = String.raw`(?<!\p{L})(?<venue>(?:The |the )?\p{Ll}?\p{Lu}[\p{L}.&'’\-]*(?:[ ,:]{1,2}(?:of|and|in|on|for|the|&|de|der|und|et|\p{Lu}[\p{L}.&'’\-]*)){0,11}?)`;
const Y = String.raw`(?<year>(?:19|20)\d\d)`;
const VOLUME = String.raw`(?:vol(?:ume)?\.? ?)?(?<volume>\d{1,4})(?: ?\((?<number>\d+(?:[-–]\d+)?)\))?`;
const PAGES = String.raw`(?<pages>[A-Za-z]{0,6}\d+(?:[-–][A-Za-z]{0,3}\d+)?)`;
const CITED = [
  String.raw`${NAME}[,.]? ?(?:\(${Y}\)[,;:]?|${Y.replace('<year>', '<year2>')}[,;:]) ?${VOLUME} ?[,:;] ?(?:pp?\.? ?)?${PAGES}`,
  String.raw`${NAME}[,.]? ${VOLUME}[,:;]? \(${Y}\)[,:]? ?(?:pp?\.? ?)?${PAGES}?`,
  String.raw`${NAME}, ${VOLUME}, (?<pages>[A-Za-z]?\d+(?:[-–]\d+)?), ${Y}\b`,
  String.raw`${NAME}[,.]? ${VOLUME} ?: ?${PAGES}\W{1,3}(?:.{0,40}?\b)?${Y}\b`,
  String.raw`${NAME}(?: ?[|,])? ?(?:Vol(?:ume)?|VOL)\.? ?(?<volume>\d{1,4}),? (?:(?:No|NO|Issue|Number)\.? ?(?<number>\d+(?:[-–]\d+)?),? )?(?:pp?\.? ?)?${PAGES}.{0,140}?\b${Y}\b`,
  String.raw`${NAME}, ${Y}, (?<pages>\d+[-–]\d+)\b`,
  // "J. Cell. Mol. Med. Vol 20, No 9, 2016 pp. 1632-1639", "Human Molecular Genetics, 2022, Vol. 31, 13, 2262–2278"
  String.raw`${NAME},? (?:Vol(?:ume)?|VOL)\.? ?(?<volume>\d{1,4}),? (?:No|NO|Issue)\.? ?(?<number>\d+(?:[-–]\d+)?),? (?:\p{L}+ )?${Y},? (?:pp?\.? ?)?${PAGES}`,
  String.raw`${NAME}, ${Y}, Vol(?:ume)?\.? ?(?<volume>\d{1,4}), (?:No\.? ?|Issue ?)?(?<number>\d+(?:[-–]\d+)?), ${PAGES}`,
  // "© 2019 The Authors. Mind, Brain, and Education published by …"
  String.raw`© ?${Y} [^.]{3,80}\. ${NAME} published by\b`,
].map((x) => new RegExp(x, 'u'));
/** Manuscripts in PubMed Central: "Published in final edited form as: Health Technol (Berl). 2026 January ; 16(1): 1–9." */
const MANUSCRIPT = new RegExp(String.raw`final edited form as:? (?<venue>[^.;:]{3,90})\. ${Y}[^;:]{0,20}; ?${VOLUME} ?:? ?${PAGES}?`, 'iu');
/** The volume where the journal's name stands apart: "Scientific Reports | (2022) 12:18691". */
const NUMBERS = new RegExp(String.raw`(?:^|[|\s])\(${Y}\) ${VOLUME} ?: ?${PAGES}\b`, 'u');
const NO_VENUE = /\b(?:university|department|figure|table|section|creative commons|attribution|received|accepted|published|downloaded|copyright|correspondence|january|february|march|april|may|june|july|august|september|october|november|december|issn|doi|volume|vol|page|license)\b/i;

const HELD = String.raw`(?:(?:joint |companion )?proceedings of (?:the )?|findings of (?:the )?)|(?:\d{1,2} ?(?:st|nd|rd|th)|(?:twent|thirt|fort|fift)\S{1,4}-\S+) (?:[\p{Lu}(][^ ]* (?:(?:on|of|the|and|in|for) )*){0,9}(?:conference|symposium|workshop|meeting|colloquium)\b`;
const PROCEEDINGS = new RegExp(`((?:${HELD})[^\\n]{0,220})`, 'iu');
/** At the beginning of a line of the first page, perhaps over several lines: the note at its foot. */
const NOTE = new RegExp(`(?:^|\\n)[ *†‡]{0,3}(?:[^\\n]{4,160}\\(Eds?\\.\\)[:,]? )?((?:${HELD})[\\s\\S]{6,260})`, 'iu');

const name = (raw: string) => raw.replace(/\s+/g, ' ').replace(/^(?:in|in:)\s+/i, '').replace(/[\s,.;:(]+$/, '').trim();

/** Cuts the sentence of a proceedings' foot where its name ends. */
function conference(raw: string): string {
  const s = name(raw)
    .replace(/,?\s*(?:pages?|pp\.?|article no|vol(?:ume)?\.?|pmlr|jmlr)\b.*$/i, '')
    .replace(new RegExp(`[,.]?\\s*(?:${MONTH})\\s+\\d.*$`, 'i'), '')
    .replace(new RegExp(`[,.]?\\s*\\d{1,2}\\s*(?:[-–]\\s*\\d{1,2})?\\s+(?:${MONTH})\\b.*$`, 'i'), '')
    .replace(/(\((?:[^)]*)\)).*$/, '$1')
    // The place and the year: "…, Lille, France, 2015".
    .replace(/\.?\s*(?:copyright|©|\(c\)).*$/i, '')
    .replace(/(?:[,.] \p{Lu}[\p{L}.' -]*){1,3},? (?:19|20)\d\d\b.*$/u, '')
    .replace(/,? (?:19|20)\d\d\b[.,].*$/, '');
  return name(s);
}

export function publicationOf(input: { first: readonly string[]; rows: readonly Row[]; info: Record<string, unknown> & { xmp?: Record<string, string | string[]> }; doi: string | null; arxiv: { id: string; year: number | null } | null }): Publication {
  const { info, doi, arxiv } = input;
  const placeholders: NonNullable<Publication['placeholders']> = [];
  const seen = (field: string, value: string) => { const reason = placeholderReason(field as never, value); if (reason && !placeholders.some((p) => p.value === value)) placeholders.push({ field, value, reason }); return reason !== null; };
  // A line of a template's samples ("Conference acronym 'XX, June 03–05, 2018, Woodstock, NY") says nothing of the paper.
  // Listed under what the sample stands for, so that the window names it rightly (review R4-1b-06).
  const sample = (t: string) => {
    if (!templateLine(t)) return false;
    const why = placeholderReason('any', t) ?? '';
    seen(/\bdoi\b|doi\.org/i.test(t) ? 'doi' : /\bISBN\b/i.test(t) ? 'isbn' : /\bdate\b/.test(why) && !/\bWoodstock\b|\bacronym\b/i.test(t) ? 'year' : 'venue', t.trim().slice(0, 160));
    return true;
  };
  const first = input.first.map((t) => t.split('\n').filter((l) => !sample(l)).join('\n'));
  const rows = input.rows.filter((r) => !templateLine(unmarked(r.text)));
  const fake = templateYears(input.first.join('\n'));
  const front = first.join('\n');
  const flat = front.replace(/[\u00A0\t ]+/g, ' ');
  const line = flat.replace(/\n/g, ' ');
  const xmp = info.xmp ?? {};
  const out: Publication = { year: null, venue: null, entryType: null, volume: null, number: null, pages: null, status: null };
  const years = new Map<number, number>();
  const vote = (y: string | number | undefined | null, n: number) => { const k = Number(y); if (k >= 1950 && k <= 2049 && !fake.has(k)) years.set(k, (years.get(k) ?? 0) + n); };
  const inCitation = new Set<number>();
  const text = (v: unknown) => (typeof v === 'string' ? v : '');

  // What the publisher put into the file.
  const letters = (s: string) => s.normalize('NFKD').toLowerCase().replace(/&amp;|&|\band\b/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
  const printed = letters(front);
  const shows = (n: string | number) => new RegExp(`(?<![\\d.])${String(n).replace(/[^\w]/g, '.')}(?!\\d)`).test(flat);
  const named = text(xmp['prism:publicationname']).replace(/&amp;/g, '&').trim();
  const journal = named && seen('venue', named) ? '' : named;
  if (journal.length > 2 && journal.length < 200) { if (printed.includes(letters(journal))) out.venue = journal; else out.unshownVenue = journal; }
  const cover = /\b(?:19|20)\d\d\b/.exec(text(xmp['prism:coverdate']) || text(xmp['prism:coverdisplaydate']))?.[0];
  if (cover && shows(cover)) vote(cover, 3);
  const xmpVolume = text(xmp['prism:volume']);
  if (xmpVolume && seen('volume', xmpVolume)) { /* a mask: never a volume */ }
  else if (usableVolume(xmpVolume) && shows(xmpVolume)) out.volume = xmpVolume;
  // A workshop, a symposium or a conference is published in proceedings, whatever else the file says (Run 4 W1.5).
  const gathering = /proceedings|conference|workshop|symposium|meeting|colloquium|congress/i;
  const aggregation = text(xmp['prism:aggregationtype']);
  // A journal named "Proceedings of …" says it is a journal in its XMP (review R4-1-12).
  if (journal && gathering.test(journal) && aggregation !== 'journal') out.entryType = 'inproceedings';
  else if (aggregation === 'journal' || (journal && aggregation !== 'book') || Object.keys(xmp).some((k) => /journaldoi$|^prism:issn$/.test(k))) out.entryType = 'article';

  // How the page says it wants to be cited, its head and its foot.
  const cite = CITE.exec(flat);
  const citation = cite ? flat.slice(cite.index + cite[0].length, cite.index + 700).split(/\n\s*\n/)[0]!.replace(/-\n/g, '-').replace(/\n/g, ' ') : '';
  const ys = rows.map((r) => r.y);
  const [high, low] = [Math.max(...ys, 0), Math.min(...ys, 0)];
  const body = bodySize(rows);
  const atEdge = (r: Row) => r.y > high - (high - low) * 0.14 || r.y < low + (high - low) * 0.12;
  const edges = rows.filter(atEdge).map((r) => unmarked(r.text));
  const heads = first.slice(1).flatMap((t) => { const l = t.split('\n').map((x) => x.trim()).filter(Boolean); return [...l.slice(0, 3), ...l.slice(-3)]; });
  // What the file says of its subject counts where the pages show the same words.
  const said = text(info.Subject);
  const subject = said.length > 3 && printed.includes(letters(said)) ? said : '';
  const tries: [string, number][] = [[citation, 3], [subject, 3], ...edges.map((t): [string, number] => [t, 2]), ...heads.map((t): [string, number] => [t, 1.5])];
  for (const [t, w] of tries) {
    if (!t) continue;
    const s = t.replace(/\s+/g, ' ');
    const take = (g: Record<string, string | undefined>) => {
      vote(g.year ?? g.year2, w);
      inCitation.add(Number(g.year ?? g.year2));
      if (!out.volume && g.volume) { out.volume = g.volume; out.number = g.number ?? null; }
      if (!out.pages && g.pages) out.pages = g.pages.replace('–', '-');
      out.entryType ??= 'article';
    };
    let cited = false;
    for (const re of CITED) {
      const g = re.exec(s)?.groups;
      const v = g && name(g.venue!);
      if (!g || !v || v.length < 3 || NO_VENUE.test(v)) continue;
      out.venue ??= v;
      take(g);
      cited = true;
      break;
    }
    const bare = cited ? null : NUMBERS.exec(s)?.groups;
    if (bare) take(bare);
  }
  const manuscript = MANUSCRIPT.exec(line.replace(/ +/g, ' '))?.groups;
  if (manuscript && !out.venue) {
    [out.venue, out.entryType] = [name(manuscript.venue!), 'article'];
    vote(manuscript.year, 4);
    out.volume ??= manuscript.volume ?? null;
  }
  const archived = out.venue ? null : /(?:^|\n)([^\n.]{3,80})\. Author manuscript; available in PMC/.exec(flat)?.[1];
  if (archived) [out.venue, out.entryType] = [name(archived), 'article'];
  for (const m of citation.slice(0, 300).matchAll(/\((19\d\d|20\d\d)[a-z]?\)/g)) { vote(m[1], 3); break; }

  // The ACM Reference Format: "… 2026. Title. In The 25th ACM Workshop on … (HotNets '26), November 17–18, 2026, …".
  const acm = /ACM Reference Format:?\s*([\s\S]{0,900})/i.exec(front)?.[1]?.replace(/(\p{L})-\n(?=\p{Ll})/gu, '$1').replace(/\s+/g, ' ');
  const acmIn = acm ? new RegExp(`\\. In ((?:the )?(?:${HELD}|\\d{1,2} ?(?:st|nd|rd|th) )[^]{6,260})`, 'iu').exec(acm)?.[1] : undefined;
  // Its year stands after the authors: "Ana Ruiz, Jan Berg, and Mei Zhou. 2026. Title." (Run 4 W1).
  // An initial's full stop ("Ana B. Ruiz") is not the end of the authors (review R4-1-12).
  const acmYear = acm ? /^(?:[^.]|(?<=(?:^|[\s-])\p{Lu})\.){2,400}?\. ((?:19|20)\d\d)[a-z]?\. /u.exec(acm)?.[1] : undefined;
  if (acmYear) { vote(acmYear, 3); inCitation.add(Number(acmYear)); }
  if (acmIn && (!out.venue || out.entryType === 'article') && !journal) {
    const v = conference(acmIn.replace(/\. ACM,.*$/, ''));
    if (v.length > 14 && !seen('venue', v)) { [out.venue, out.entryType] = [v, 'inproceedings']; out.volume = usableVolume(out.volume, 'inproceedings'); }
  }
  // Proceedings.
  const known = CONFERENCES.find(([re]) => edges.concat(heads, subject).some((t) => re.test(t)) || re.test(line.slice(-1200)));
  const note = NOTE.exec(flat.slice(0, (first[0] ?? '').length))?.[1]?.replace(/(\p{L})-\n(?=\p{Ll})/gu, '$1').replace(/\n/g, ' ').replace(/(\d) (st|nd|rd|th)\b/g, '$1$2');
  const proceedings = note ?? [...edges, ...heads].map((t) => PROCEEDINGS.exec(t)?.[1]).find(Boolean) ?? PROCEEDINGS.exec(subject)?.[1];
  if (!out.venue && (known || proceedings)) {
    const full = proceedings ? conference(proceedings) : '';
    out.venue = full.length > 14 ? full : known ? known[1] : null;
    out.entryType = 'inproceedings';
    const near = proceedings ?? edges.join(' ');
    vote([...near.matchAll(YEAR)][0]?.[1], 2);
  }
  // "LREC-COLING 2024, pages 4299–4310"
  const short = out.venue || out.entryType ? null : edges.map((t) => /^(\p{Lu}[\p{L}]*\p{Lu}(?:[-/ ]\p{Lu}{2,})*) ((?:19|20)\d\d), pages? (\d+(?:[-–]\d+)?)\W*$/u.exec(t)).find(Boolean);
  if (short) {
    [out.venue, out.entryType, out.pages] = [`${short[1]} ${short[2]}`, 'inproceedings', short[3]!.replace('–', '-')];
    vote(short[2], 2);
  }
  if (doi) {
    const j = BY_DOI.find(([re]) => re.test(doi));
    if (j) { out.venue = j[1]; out.entryType = 'article'; }
  }

  vote(COPYRIGHT.exec(flat)?.[1], 2);
  vote(PUBLISHED.exec(line)?.[1], 2.5);
  // A line of its own that is a day or a month: the date of the manuscript.
  // A report has a cover, and its date on the page after it.
  const dated = [...rows.map((r) => unmarked(r.text)), ...(rows.length < 25 ? (first[1] ?? '').split('\n').map((x) => x.trim()) : [])];
  const day = dated.map((x) => DAY.exec(x)).find(Boolean);
  vote(day?.[1], 2);
  for (const r of rows) if (atEdge(r) && r.size < body * 0.97) for (const m of unmarked(r.text).matchAll(YEAR)) vote(m[1], 0.5);
  if (arxiv && !out.venue) { vote(arxivYear(arxiv.id), 3); if (arxiv.year) vote(arxiv.year, 0.5); }
  // Of two years that stand alike, the one the paper is cited with.
  const [best, next] = [...years].map(([y, n]): [number, number] => [y, n + (inCitation.has(y) ? 0.1 : 0)]).sort((a, b) => b[1] - a[1]);
  if (best && best[1] >= 1.5 && !(next && next[1] === best[1])) out.year = best[0];
  // The file names a year that no page shows, and the pages another: nobody can say which is right.
  if (cover && !shows(cover) && out.year !== Number(cover)) out.year = null;

  if (/\b(?:ph\.?\s?d\.?|doctoral|master'?s?)\s+(?:thesis|dissertation)\b|\bsubmitted in partial fulfil/i.test(line.slice(0, 3000))) { out.entryType = 'phdthesis'; out.venue = null; }
  else if (/\btechnical report\b|\bNIST (?:Special Publication|Technical Note|IR|Internal Report|Interagency)/i.test(line.slice(0, 1500)) && !out.venue) out.entryType = 'techreport';
  if (!out.entryType && /\bCEUR Workshop Proceedings\b|\bCEUR-WS\.org\b/i.test(line)) out.entryType = 'inproceedings';
  if (!out.entryType && arxiv) out.entryType = 'misc';

  // A draft is told by its frame: the head and foot of the first pages and the lines between the title and the abstract,
  // never by a sentence of the text ("… was submitted to the court"). A real DOI with a venue outweighs the phrase (Run 4 W1.3).
  const top: string[] = [];
  for (const r of input.rows) { const t = unmarked(r.text); if (/^(?:\d\.?\s*)?(?:abstract|a b s t r a c t|introduction|i\.\s+introduction|key ?words|index terms|ccs concepts)\b/i.test(t) || top.length > 30) break; top.push(t); }
  const frame = [...input.rows.filter(atEdge).map((r) => unmarked(r.text)), ...heads, ...top].join('\n');
  const draft = /\bunder (?:double[- ]blind )?review\b|\bsubmitted to\b|manuscript submitted|do not distribute|anonymous (?:authors?|submission)|\bsubmission (?:id|number|no\.?)\b|\bpaper (?:#|id\b)/i.test(frame);
  if (draft && !(doi && out.venue)) {
    out.status = 'under-review';
    // The template names a venue that has not taken the paper.
    if (!doi) { out.venue = null; if (out.entryType !== 'phdthesis') out.entryType = 'misc'; }
  } else if (doi && out.venue) out.status = 'published';
  else if (/published as a conference paper/i.test(line)) out.status = 'accepted';
  else if (arxiv || /\bpreprint\b/i.test(line.slice(0, 3000))) out.status = 'preprint';
  if (out.volume) { const v = usableVolume(out.volume, out.entryType); if (!v) seen('volume', out.volume); out.volume = v; }
  if (out.number && !usableVolume(out.number)) { seen('number', out.number); out.number = null; }
  if (out.venue && seen('venue', out.venue)) out.venue = null;
  if (out.venue) delete out.unshownVenue;
  if (placeholders.length) out.placeholders = placeholders;
  return out;
}
