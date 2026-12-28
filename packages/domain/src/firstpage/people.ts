import { MARK, UNMARK, unmarked, type Row, type Segment } from './layout';
import { nameWords, namesNobody, plain, splitName, type Name } from './names';

/**
 * The authors as printed between the title and the abstract (U-02). Names are told from institutions by how they are
 * written, by where they stand, and by the marks between them. What does not fit the pattern of the page is left out, and
 * the whole list is dropped where too much of it is unclear: no author is better than a wrong one.
 */
export interface AuthorsFound { names: Name[]; sure: boolean }

const END = /^(?:\d{0,2}\.?\s*)?(?:abstract|a\s?b\s?s\s?t\s?r\s?a\s?c\s?t|summary|résumé|zusammenfassung|introduction|1\.?\s+introduction|i\.\s+introduction|key ?words(?: and phrases)?|index terms|background|article info(?:rmation)?|a\s?r\s?t\s?i\s?c\s?l\s?e\s+i\s?n\s?f\s?o|highlights|contents|received|accepted|published|correspondence|author summary|significance|ccs concepts|synopsis|objectives?|purpose|edited by|editor|reviewed by|citation|how to cite|copyright|©|academic editor|open access|doi)\b[\s:.—–-]*/i;
const SEPARATOR = /\s*(?:,\s*and\s+|,\s*&\s*|;|,|\s+(?:and|AND)\s+|\s+und\s+|\s+et\s+|&|·|•|∙|⋅|\||\s[-–—]\s)\s*/;
const SIGNS = /[∗*†‡§¶‖#⋆★◦♠♣♥♦△▽◇⊕∥✉\d]+(?:\s*,\s*[∗*†‡§¶‖#⋆★◦♠♣♥♦△▽◇⊕∥✉\da-z]{1,2}(?![\p{L}]))*/gu;

/** After a word that stands alone and carries a mark of its own: a person with one name. */
const ALONE = '\uE002';
const ONE = new RegExp(`(^|[,;${UNMARK}]|\\band)(\\s*)(\\p{Lu}\\p{Ll}{2,})\\s?(?=${MARK})`, 'gu');

const DEGREES = /,\s*(?:Ph\.?\s?D|M\.?D|D\.?Phil|M\.?Phil|Dr\.?PH|Sc\.?D|D\.?Sc|M\.?Sc|B\.?Sc|MMed|MMedSc|BASc|MHSc|MEd|BEd|MPH|MBBS|MBChB|MBA|MHS|MS|BS|MA|BA|BM|DO|DDS|DMD|PharmD|EdD|PsyD|RN|BSN|MSN|[BMD]?PT|OT|FRCPC?|MRCP|FRCS|FACS|FACC|CCC-SLP)\b\.?(?=\s*(?:[,;&|]|and\b|$|[^\p{L}\s]|\uE000))/gu;

/** A position at the end of one person's part, where strokes divide the people. */
const ROLE = /(?:,\s*|\s+)(?:(?:Associate|Assistant|Full|Adjunct|Research|Executive|Patient|Postdoctoral|Doctoral|Clinical|Senior|Principal|Scientific|Programme?|Project)\s+)*(?:Professor|Coordinator|Fellow|Director|Partner|Candidate|Chair|Lecturer|Scientist|Manager|Nurse|Investigator|Officer)(?!\p{L})(?=\s*(?:[|;\uE000]|$|[\d*†]))/giu;

/** The pieces of a line that could each be one person. A mark ends a name; so does a comma, unless only marks follow. */
export function pieces(text: string): string[] {
  const s = text
    .replace(/[\u2010\u2011]/g, '-')
    // "Sch ütze": TeX sets the accent as a sign of its own, with a gap before it.
    .replace(/(\p{L}) (?=[^\x00-\x7F\P{Ll}]\p{Ll})/gu, '$1')
    // "Anne- Marie": a typesetter's gap.
    .replace(/(\p{Lu}\p{Ll}+)- (?=\p{Lu}\p{Ll})/gu, '$1-')
    // A dash between two halves of a family name, where other signs divide the people.
    .replace(/(\p{Ll}) [-–—] (?=\p{Lu}\p{Ll})/gu, (m, l: string, _at: number, all: string) => (/[,;|·•]/.test(all) ? `${l}-` : m))
    .replace(ONE, `$1$2$3${ALONE}`)
    .replace(/^\s*(?:by|authors?\s*:|von)\s+/i, '')
    // What somebody is, behind the name: "Laura Tripp MSc, Research Coordinator", "Ana Ruiz, PhD candidate".
    .replace(/[,\s]*\b(?:Ph\.?D|MD|RN|MSc|BSc)[-‐\s](?:student|candidate)\b/gi, '')
    .replace(ROLE, '')
    // Titles and degrees after a name.
    .replace(DEGREES, '')
    // Accents that an old font prints as signs before the letter: "Reinst€adler", "Beltr~ao".
    .replace(/(?<=\p{L})([€~^])([aeiounAEIOUN])/gu, (_m, sign: string, v: string) => `${v}${{ '€': '\u0308', '~': '\u0303', '^': '\u0302' }[sign]!}`.normalize('NFC'))
    .replace(new RegExp(`${MARK}[^${UNMARK}]*${UNMARK}`, 'g'), ' ; ')
    .replace(/\S+@\S+/g, ' ; ')
    // The sign of ORCID, read as letters.
    .replace(/(\p{Ll})\s?(?:ID|iD)(?!\p{L})/gu, '$1 ; ')
    .replace(/,?\s*\b(?:(?:Life|Senior|Student|Graduate|Associate)\s+)*(?:Member|Fellow),?\s*(?:IEEE|ACM)\b/g, ' ; ')
    // A consortium behind the people.
    .replace(/\s+(?:for|on behalf of)\s+the\s+\p{Lu}.*$/u, '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(SIGNS, ' ; ')
    .replace(/,\s*(Jr|Sr|II|III|IV)\b\.?/g, ' $1');
  return s.split(SEPARATOR).map((x) => x.replace(/^[\s,.;:]+|[\s,;:]+$/g, '').replace(/^((?:\p{Lu}\p{Ll}+-)?\p{Lu}\p{Ll}{2,})(\p{Lu}\p{Ll}{2,})$/u, (m, a: string, b: string) => (namesNobody(m) ? m : `${a} ${b}`)).replace(/^(?:(?:and|und|et|&)\s+)+|\s+(?:and|und|&)$/gi, '').trim()).filter((x) => /\p{L}/u.test(x));
}

interface Line { row: Row; parts: { segment: Segment; names: string[][]; others: string[] }[]; names: number; others: number; cut?: boolean }

function read(row: Row): Line {
  const parts = row.segments.map((segment) => {
    const all = pieces(segment.text);
    const names: string[][] = [];
    const others: string[] = [];
    for (const p of all) {
      const w = p.endsWith(ALONE) ? (nameWords(`A ${p.slice(0, -1)}`) ? [p.slice(0, -1)] : null) : nameWords(p);
      if (w) names.push(w); else if (!/^(?:Ph\.?\s?D|M\.?\s?D|MSc|M\.?Sc|BSc|MPH|MBBS|RN|FRCP|Dr|Prof|and)\.?$/i.test(p) && !/^\p{Ll}\.?$/u.test(p)) others.push(p.replace(ALONE, ''));
    }
    return { segment, names, others };
  });
  return { row, parts, names: parts.reduce((n, p) => n + p.names.length, 0), others: parts.reduce((n, p) => n + p.others.length, 0) };
}

/** `below`: the last row of the title. */
export function authorsOnPage(rows: readonly Row[], title: readonly Row[], body: number): AuthorsFound | null {
  const from = rows.indexOf(title.at(-1)!);
  if (from < 0) return null;
  // "OPEN" printed before the first line stands further left than the title.
  const rest = title.slice(1);
  const left = title.length > 2 && rest.every((r) => Math.abs(r.x0 - rest[0]!.x0) < 4) && title[0]!.x0 < rest[0]!.x0 && /^\W*open\b/i.test(title[0]!.segments[0]!.text) ? rest[0]!.x0 : Math.min(...title.map((r) => r.x0));
  const right = Math.max(...title.map((r) => r.x1));
  // A title set apart from a narrow column at its left: that column names editors, dates and licences.
  const aside = title.length > 1 && title.every((r) => r.x0 < left + 4) && rows.some((r) => r.x1 < left - 4);
  const zone: Line[] = [];
  for (const whole of rows.slice(from + 1)) {
    const own = aside ? whole.segments.filter((s) => s.x1 >= left - 4) : whole.segments;
    if (!own.length || (aside && whole.x0 > right + 40)) continue;
    const row = own.length === whole.segments.length ? whole : { ...whole, segments: own, x0: own[0]!.x0, text: own.map((s) => s.text).join('   ') };
    const text = unmarked(row.text);
    if (END.test(text) && !nameWords(pieces(row.text)[0] ?? '')) {
      // Between the title and the names some journals print when the paper came in.
      if (zone.length < 4 && /^(?:received|accepted|published|open access|doi|copyright|©)/i.test(text) && !zone.some((l) => l.names)) continue;
      break;
    }
    // Running text: the abstract began without a heading. A row of addresses is none.
    if (text.length > 60 && row.size <= body * 1.02 && (text.replace(/\S*@\S*/g, '').match(/\b\p{Ll}{2,}\b/gu)?.length ?? 0) > 8) break;
    if (zone.length > 70) break;
    zone.push({ ...read(row), cut: row !== whole });
  }
  const first = zone.findIndex((l) => l.names > 0 && l.names >= l.others && l.parts.some((p) => p.names.length && (!aside || p.segment.x0 > left - 60)));
  // The authors stand near the title: further down are institutions, or the text.
  if (first < 0 || first > 6) return null;
  const lead = zone[first]!;
  // People in a row above that could not be read as a whole.
  // Also where names stand beside the lines of the title.
  const missed = zone.slice(0, first).some((l) => l.names > 0) || title.some((r) => r.segments.length > 1 && r.segments.some((s) => nameWords(unmarked(s.text))));
  const found: string[][] = [];
  const add = (w: string[][]) => { for (const x of w) if (!found.some((y) => y.join(' ') === x.join(' '))) found.push(x); };
  const listed = lead.parts.some((p) => p.names.length + p.others.length > 1) || /,\s*$|\band\s*$|[|•·∙]/i.test(unmarked(lead.row.text));
  const size = lead.row.size;
  /** A row shared with the column beside it has the size of both. */
  const alike = (l: Line) => Math.abs(l.row.size - size) <= size * 0.04 || (l.cut === true && l.names > 0 && !l.others);

  if (listed) {
    // One list over several lines: it goes on as long as the lines look alike and hold names.
    let doubt = 0;
    let carried = '';
    let goesOn = false;
    /** A piece that could be a person whose name is written otherwise. */
    let lost = false;
    let end = zone.length;
    for (let i = first; i < zone.length; i++) {
      const l = zone[i]!;
      // Marks that stand on a row of their own.
      if (!/\p{L}{2}/u.test(unmarked(l.row.text))) continue;
      if (/^\W*(?:and|&)\W*$/i.test(l.row.text)) { goesOn = true; continue; }
      end = i;
      if (!alike(l)) { if (i > first && l.names === 0) break; if (Math.abs(l.row.size - size) > size * 0.12) break; }
      const whole = carried ? read({ ...l.row, segments: [{ ...l.row.segments[0]!, text: `${carried}${carried.endsWith('-') ? '' : ' '}${l.row.segments[0]!.text}` }, ...l.row.segments.slice(1)] }) : l;
      if (i > first && (whole.names === 0 || whole.others > whole.names || whole.parts.some((p) => p.others.some(namesNobody)))) break;
      end = zone.length;
      // A comma between raised marks belongs to the marks.
      goesOn = /(?:,|\band|&)\s*$/i.test(l.row.text);
      // A name may go on in the next line.
      carried = '';
      const tail = whole.parts.at(-1)!;
      // "Anna M." at the end of a line: the family name stands in the next.
      const cut = tail.names.at(-1);
      const open = cut && /^\p{Lu}\.$/u.test(cut.at(-1)!) && unmarked(tail.segment.text).endsWith(cut.join(' ')) && zone[i + 1]?.names ? cut.join(' ') : undefined;
      if (open) tail.names.pop();
      const last = open ?? tail.others.at(-1);
      if (open) doubt += 1;
      const next = zone[i + 1];
      if (last && /^(?:\p{Lu}[\p{L}.'’-]*)(?: \p{Lu}\.?)*$/u.test(last) && unmarked(tail.segment.text).endsWith(last) && next && alike(next)) { carried = last; doubt -= 1; }
      add(whole.parts.flatMap((p) => p.names));
      doubt += whole.others;
      // "Emebet Adem, ..., Ingrid Müller": the page leaves people out.
      if (/,\s*(?:\.{3}|…)/.test(l.row.text)) lost = true;
      if (whole.parts.some((p) => p.others.some((x) => x !== carried && (/\uFFFD|^\p{Lu}[\p{L}-]*\p{Ll}\p{Lu}\p{Ll}/u.test(x) || (/^\p{Lu}\S+(?: \S+){1,3}$/u.test(x) && /\p{Lu}\S+$/u.test(x))) && !namesNobody(x)))) lost = true;
    }
    // Further people below the institution of the first: rows of several names and nothing else.
    for (const l of zone.slice(end)) if (alike(l) && l.names > 1 && !l.others && l.parts.every((p) => p.names.length)) {
      add(l.parts.flatMap((p) => p.names));
      goesOn ||= /(?:,|\band|&)\s*$/i.test(l.row.text);
    }
    // The list goes on where this reading of it stopped. A comma before an institution or a consortium only ends it.
    const next = zone.slice(end).find((l) => /\p{L}{2}/u.test(unmarked(l.row.text)));
    if (next && !next.names && (next.parts.some((p) => p.others.some(namesNobody)) || /^(?:for|on behalf of) the\b/i.test(unmarked(next.row.text))) && !/(?:\band|&)\s*$/i.test(unmarked(zone[zone.indexOf(next) - 1]?.row.text ?? ''))) goesOn = false;
    if (goesOn) doubt += found.length;
    // One name alone is believed only in the company of whole ones.
    const whole = found.filter((w) => w.length > 1).length;
    if (!whole) return null;
    if (whole < 3) for (let i = found.length - 1; i >= 0; i--) if (found[i]!.length === 1) { found.splice(i, 1); doubt += 1; }
    return { names: found.map((w) => splitName(w)), sure: !lost && !missed && doubt <= found.length * 0.2 };
  }

  // Blocks: each person with their institution below, alone or side by side.
  let doubt = lead.parts.some((p) => !p.names.length && p.others.some((x) => !namesNobody(x))) ? 2 : 0;
  const columns: { x: number; last: 'name' | 'other'; y: number }[] = [];
  const mail = (l: Line) => l.parts.length > 1 && l.parts[0]!.names.length === 1 && l.parts.slice(1).every((p) => p.segment.text.includes('@'));
  // One name below the other, three or more: a list, not names and what belongs to them.
  let column = 0;
  while (zone[first + column]?.parts.length === 1 && zone[first + column]!.names === 1 && !zone[first + column]!.others && alike(zone[first + column]!)) column++;
  for (const [i, l] of zone.slice(first).entries()) {
    if (mail(l) && mail(lead) && Math.abs(l.row.size - size) <= size * 0.4) { add([l.parts[0]!.names[0]!]); place(columns, l.parts[0]!.segment, 'name', l.row.y); continue; }
    const twice = new Set(l.parts.map((p) => p.segment.text)).size < l.parts.length;
    const single = l.parts.every((p) => p.names.length + p.others.length <= 1);
    if (!alike(l) || twice || (!single && l.others)) { for (const p of l.parts) place(columns, p.segment, 'other', l.row.y); continue; }
    const people = l.parts.length > 2 && l.parts.every((p) => p.names.length === 1 && !p.others.length);
    for (const p of l.parts) {
      const words = p.names[0]?.length === 1 ? undefined : p.names[0];
      const c = columns.find((k) => Math.abs(k.x - centre(p.segment)) < Math.max(40, (p.segment.x1 - p.segment.x0) / 2));
      // Directly below a name of the same block stands what belongs to it.
      const under = c?.last === 'name' && c.y - l.row.y < size * 1.9;
      if (words && p.names.length === 1 && !p.others.length && !(under && l.parts.some((q) => q.others.length))) {
        // Three or more people side by side are a further row of people, not what belongs to those above.
        if (under && !(column > 2 && i < column) && !people) doubt += 0.5;
        add([words]);
        place(columns, p.segment, 'name', l.row.y);
      } else place(columns, p.segment, 'other', l.row.y);
    }
  }
  return found.length ? { names: found.map((w) => splitName(w)), sure: !missed && doubt <= 1 } : null;
}
const centre = (s: Segment) => (s.x0 + s.x1) / 2;
function place(columns: { x: number; last: 'name' | 'other'; y: number }[], s: Segment, last: 'name' | 'other', y: number): void {
  const x = centre(s);
  const c = columns.find((k) => Math.abs(k.x - x) < Math.max(40, (s.x1 - s.x0) / 2));
  if (c) { c.last = last; c.y = y; } else columns.push({ x, last, y });
}

const PROGRAMS = /^(?:admin\w*|user|windows user|microsoft office user|owner|author|authors|unknown|anonymous|root|guest|default|test|latex.*|tex|adobe.*|pdf.*|acrobat.*|dell|hp|lenovo|asus|acer|pc|home|office|student|.*\b(?:ltd|inc|gmbh|publish\w*|press|typeset\w*|journal|editor\w*|production)\b.*|.{0,2})$/i;

/** Names in a list as files and citation lines give them: "A. One; B. Two", "One, A. and Two, B.", "A One, B Two". */
export function namesInList(raw: string, /** Takes what is no name. */ lost?: string[]): Name[] {
  const s = raw.replace(/\s+/g, ' ').replace(/\s*\bet al\.?$/i, '').trim();
  if (!s || PROGRAMS.test(s)) return [];
  const main = s.split(/\s*(?:;|\band\b|&|\||\n)\s*/i).filter(Boolean);
  const each = main.flatMap((part) => {
    const commas = part.split(/\s*,\s*/).filter(Boolean);
    if (commas.length === 1) return [commas[0]!];
    // "Family, Given" where each half is no whole name; otherwise a list of several people.
    if (commas.length === 2 && !commas.every((c) => nameWords(c))) return [`${commas[1]!} ${commas[0]!}`];
    if (commas.every((c) => nameWords(c))) return commas;
    // "One, A., Two, B.": pairs.
    if (commas.length % 2 === 0 && commas.every((c, i) => i % 2 === 0 || /^(?:\p{Lu}\.?[\s-]?){1,4}$/u.test(c))) return commas.flatMap((c, i) => (i % 2 ? [`${c} ${commas[i - 1]!}`] : []));
    return commas;
  });
  return each.flatMap((raw) => {
    // Without a comma only degrees that are no family name: "MA" and "DO" are people.
    const x = raw.replace(/(?:[\s,]+(?:Ph\.?D|MMed|M\.?Sc|B\.?Sc|MPH|MBBS|MBChB|PharmD|[BMD]PT|Dr\.?PH)\.?)+$/, '');
    if (PROGRAMS.test(x)) return [];
    // "yunlong yu", as somebody typed it.
    const w = nameWords(each.length > 1 && /^\p{Ll}+(?: \p{Ll}+){1,2}$/u.test(x) ? x.replace(/(?<!\p{L})\p{Ll}/gu, (c) => c.toUpperCase()) : x);
    if (!w) lost?.push(x);
    return w ? [splitName(w, /^\S+(?: \S+)? (?:\p{Lu}\.?-?){1,3}$/u.test(x) && !/^\p{Lu}\./u.test(x))] : [];
  });
}

const compact = (s: string) => plain(s).replace(/ /g, '');
/** Whether every one of these people stands on the page, by family name. */
export function allShown(names: readonly Name[], page: string): boolean {
  const text = compact(page);
  return names.length > 0 && names.every((n) => text.includes(compact(n.family)));
}
export const samePeople = (a: readonly Name[], b: readonly Name[]) => a.length === b.length && a.every((x, i) => compact(x.family) === compact(b[i]!.family) || compact(`${x.given}${x.family}`) === compact(`${b[i]!.given}${b[i]!.family}`));
