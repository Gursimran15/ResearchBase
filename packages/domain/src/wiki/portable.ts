import type { Id } from '../types';
import { paperOf, replaceLinks, type ParsedLink } from './links';

/** A page of a paper, or a part of it in fractions of that page, in one version (REQ-WIKI-04). */
export interface PaperPart {
  page: number;
  rect?: { x: number; y: number; w: number; h: number };
  versionId?: Id;
}

const N = '(\\d(?:\\.\\d{1,6})?)';
const PART = new RegExp(`^p(\\d{1,5})(?:@${N},${N},${N},${N}(?:;([\\w-]{1,64}))?)?$`);

/** What stands behind # in a link to a paper: `p3`, or `p3@x,y,w,h;version`. Null when it is something else. */
export function partOf(fragment: string | null): PaperPart | null {
  const m = fragment === null ? null : PART.exec(fragment);
  if (!m || !Number(m[1])) return null;
  if (m[2] === undefined) return { page: Number(m[1]) };
  const [x, y, w, h] = m.slice(2, 6).map(Number) as [number, number, number, number];
  // A little over the edge comes from rounding.
  if (!w || !h || x + w > 1.001 || y + h > 1.001) return null;
  return { page: Number(m[1]), rect: { x, y, w, h }, ...(m[6] ? { versionId: m[6] } : {}) };
}

/** The line that shows a marked part of a paper on a page. */
export function embedPart(workId: Id, part: Required<PaperPart>, caption: string): string {
  const { x, y, w, h } = part.rect;
  const words = caption.replace(/[[\]|`\s]+/g, ' ').trim().slice(0, 200);
  return `![[paper:${workId}#p${part.page}@${[x, y, w, h].map((n) => String(Number(n.toFixed(4)))).join(',')};${part.versionId}${words ? `|${words}` : ''}]]`;
}

/** Words that cannot end a Markdown link or begin one. */
const words = (s: string) => s.replace(/[\\[\]]/g, '\\$&').replace(/\s+/g, ' ').trim();
/** A title as it is: none of its signs means anything in Markdown or HTML. */
const named = (s: string) => words(s).replace(/[*_<`$]/g, '\\$&');

/**
 * A page for other programs: links as Markdown links to the files of the other pages, papers by name and identifier,
 * a part of a paper as its caption and place. Code stays as it is.
 */
export function portablePage(body: string, names: { page: (title: string) => string | null; paper: (id: Id) => { title: string; doi?: string } | null }): string {
  return replaceLinks(body, (l: ParsedLink) => {
    const id = paperOf(l.target);
    if (id === null) {
      const to = names.page(l.target);
      const said = l.label === null ? named(l.target) : words(l.label);
      return to === null ? said : `[${said}](${encodeURI(to).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)})`;
    }
    const paper = names.paper(id);
    const part = partOf(l.fragment);
    const title = paper ? `“${named(paper.title)}”` : 'a paper that is not here';
    const place = part ? `${title}, page ${part.page}` : title;
    const text = l.label === null ? place : l.embed ? `${words(l.label)} (${place})` : words(l.label);
    if (paper?.doi && /^10\.\S+$/.test(paper.doi)) return `[${text}](https://doi.org/${encodeURI(paper.doi).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)})`;
    return l.label === null || l.embed ? text : `${text} (${title})`;
  });
}
