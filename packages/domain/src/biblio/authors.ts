import type { Author } from '../types';

/**
 * Authors as editable lines, one per line: `Family, Given` for a person and
 * `{Name}` for a corporate author. A line without a comma is read as
 * `Given … Family` (the last word is the family name). Formatting and parsing
 * round-trip exactly: a family name of several words without a given name is
 * written `Family,` so it is not split on the next save (review M7-10).
 */
export function formatAuthorLines(authors: readonly Author[]): string {
  return authors.map((a) => (a.corporate ? `{${a.family}}` : a.given ? `${a.family}, ${a.given}` : /\s/.test(a.family) ? `${a.family},` : a.family)).join('\n');
}

export function parseAuthorLines(text: string): { authors: Author[]; errors: string[] } {
  const authors: Author[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) return;
    if (line.length > 300) {
      errors.push(`Line ${i + 1} is too long.`);
      return;
    }
    const corp = /^\{(.+)\}$/.exec(line);
    if (corp) {
      authors.push({ given: '', family: corp[1]!.trim(), corporate: true });
      return;
    }
    const comma = line.indexOf(',');
    if (comma >= 0) {
      const family = line.slice(0, comma).trim();
      const given = line.slice(comma + 1).trim();
      if (!family) errors.push(`Line ${i + 1} has no family name before the comma.`);
      else authors.push({ given, family });
      return;
    }
    const words = line.split(' ');
    authors.push({ given: words.slice(0, -1).join(' '), family: words[words.length - 1]! });
  });
  if (authors.length > 500) errors.push('At most 500 authors.');
  return { authors, errors };
}

export const DOI_PATTERN = /^10\.\d{4,9}\/\S+$/;
export const ARXIV_PATTERN = /^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})$/;
