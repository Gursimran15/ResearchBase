import { placeOf } from './fields';
import type { Work } from '../types';

/**
 * A printable report of papers (REQ-EXP-05, "PDF reports"): a self-contained HTML page that the desktop prints to PDF
 * in a window without scripts or network. Every text is escaped; the page carries a policy that forbids scripts and
 * every load, so a title or abstract read from a PDF cannot run or fetch anything even if escaping failed.
 */
export interface ReportInput {
  title: string;
  works: readonly Work[];
  tagName: (id: string) => string | undefined;
  includeAbstracts: boolean;
  now: Date;
}

const STATUS: Record<Work['status'], string> = {
  published: 'Published', accepted: 'Accepted', 'under-review': 'Under review', preprint: 'Preprint', unpublished: 'Unpublished', unknown: '',
};

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function authorsOf(w: Work): string {
  const names = w.authors.map((a) => (a.corporate ? a.family : [a.given, a.family].filter(Boolean).join(' ')));
  return names.length > 6 ? `${names.slice(0, 6).join(', ')} and ${names.length - 6} more` : names.join(', ');
}

export function reportHtml(input: ReportInput): string {
  const { works, tagName, includeAbstracts, now } = input;
  const title = input.title.trim().slice(0, 200) || 'Papers';
  const items = works.map((w) => {
    const details = [placeOf(w), w.volume ? `vol. ${w.volume}` : '', w.number ? `no. ${w.number}` : '', w.pages ? `pp. ${w.pages}` : '', w.year ? String(w.year) : 'year unknown'].filter(Boolean).join(', ');
    const ids = [w.doi ? `DOI ${w.doi}` : '', w.arxiv ? `arXiv ${w.arxiv}` : '', w.citationKey ? `key ${w.citationKey}` : ''].filter(Boolean).join(' · ');
    const tags = w.tags.map(tagName).filter((t): t is string => !!t);
    const status = STATUS[w.status];
    return `<li>
<h2>${escapeHtml(w.title || 'Untitled')}</h2>
${w.authors.length ? `<p class="authors">${escapeHtml(authorsOf(w))}</p>` : ''}
<p class="details">${escapeHtml(details)}${status ? ` <span class="status">${escapeHtml(status)}</span>` : ''}</p>
${ids ? `<p class="ids">${escapeHtml(ids)}</p>` : ''}
${tags.length ? `<p class="tags">Tags: ${escapeHtml(tags.join(', '))}</p>` : ''}
${w.metadataReview ? '<p class="check">Details not yet checked.</p>' : ''}
${includeAbstracts && w.abstract ? `<p class="abstract">${escapeHtml(w.abstract.slice(0, 5000))}</p>` : ''}
</li>`.replace(/\n{2,}/g, '\n');
  });
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escapeHtml(title)}</title>
<style>
@page { size: A4; margin: 18mm 16mm; }
body { font-family: "Segoe UI", system-ui, -apple-system, "Noto Sans", sans-serif; font-size: 10.5pt; color: #111; line-height: 1.4; }
header { border-bottom: 1px solid #999; margin-bottom: 10pt; }
h1 { font-size: 17pt; margin: 0 0 2pt; }
.meta { color: #555; margin: 0 0 6pt; }
ol { padding-left: 18pt; }
li { margin-bottom: 9pt; break-inside: avoid; }
h2 { font-size: 11.5pt; margin: 0; }
p { margin: 1pt 0; }
.authors { font-style: italic; }
.details, .ids, .tags { color: #333; }
.status { border: 1px solid #777; border-radius: 3pt; padding: 0 3pt; font-size: 9pt; }
.check { color: #8a4b00; }
.abstract { margin-top: 3pt; text-align: justify; }
</style>
</head>
<body>
<header>
<h1>${escapeHtml(title)}</h1>
<p class="meta">${works.length} paper${works.length === 1 ? '' : 's'} · ${escapeHtml(now.toISOString().slice(0, 10))} · ResearchBase</p>
</header>
<ol>
${items.join('\n')}
</ol>
</body>
</html>
`;
}
