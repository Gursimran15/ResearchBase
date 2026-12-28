// A page for each paper and each project, made from the library each time it is shown (Run 4 W9, REQ-WIKI-01, REQ-WIKI-03).
// Nothing of it is stored: the same data gives the same page, and it can never write over what the person wrote. What the
// person writes about the paper or project is an ordinary page of theirs that names it (`WikiPage.about`), shown below.
import type { PaperNote } from '../biblio/zoteroView';
import { authorLinks } from '../graph/shared';
import { KIND_NAME, KINDS, PART_NAME, kindNameOf } from '../library/marks';
import { pageOfPiece } from '../pdftext';
import type { Annotation, Author, Id, Idea, Nugget, OpenProblem, OwnKind, ReaderState, ReadingStatus, Work } from '../types';

export type PageOf = { kind: 'paper' | 'project'; id: Id };

export interface GeneratedSection {
  id: 'details' | 'reading' | 'marks' | 'notes' | 'related' | 'mentions' | 'about' | 'papers' | 'ideas' | 'problems' | 'pages';
  heading: string;
  markdown: string;
}

export interface GeneratedPage {
  of: PageOf;
  title: string;
  sections: GeneratedSection[];
  /** The person's own page about it, when there is one. */
  own: Id | null;
  /**
   * Other pages of theirs about it (review R4-2-03): about a paper merged into this one, or a second page restored
   * from the deleted ones. Shown under the first, never joined into it.
   */
  alsoOwn: Id[];
}

type Paper = Pick<Work, 'id' | 'title' | 'authors' | 'year' | 'venue' | 'doi' | 'arxiv' | 'citationKey' | 'entryType' | 'abstract'>;
type Named = { id: Id; title: string };

/** So many marks of one kind are listed; the rest are counted, and the reader has them all. */
export const MOST_MARKS = 200;
/** So many related papers of each kind are named. */
export const MOST_RELATED = 30;

/** Words inside a link's brackets that would end it early. */
const label = (s: string) => s.replace(/[[\]|\n]+/g, ' ').replace(/\s+/g, ' ').trim() || 'untitled';
const paperLink = (p: Named, fragment?: string) => `[[paper:${p.id}${fragment ? `#${fragment}` : ''}|${label(p.title)}]]`;
/** A line of text kept as text: no heading, list, quote or table begins it, and no link or formula is made of it. */
export const plainLine = (s: string): string => s.replace(/\s+/g, ' ').trim().replace(/([[\]`$*_|\\])/g, '\\$1').replace(/^([#>\-+])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2');
const plain = plainLine;

const name = (a: Author) => (a.corporate ? a.family : [a.given, a.family].filter(Boolean).join(' '));
const names = (as: readonly Author[]) => (as.length <= 3 ? as.map(name).join(', ') : `${as.slice(0, 3).map(name).join(', ')} and ${as.length - 3} more`);

export const STATUS_WORDS: Record<ReadingStatus, string> = {
  unread: 'Not read yet', skimmed: 'Skimmed', reading: 'Reading', read: 'Read', reference: 'Kept for reference', later: 'To read later', stopped: 'Stopped reading',
};

export interface PaperPageData {
  work: Paper;
  reader: Pick<ReaderState, 'status' | 'lastPiece'> | null;
  /** Live marks of this paper, the person's own and those shared with them. */
  marks: readonly Annotation[];
  ownKinds: readonly OwnKind[];
  nuggets: readonly Pick<Nugget, 'id' | 'kind' | 'text' | 'pieceId'>[];
  /** The paper's notes: written in its details, brought from Zotero, or written by a merge (review R4-2-04). */
  paperNotes?: readonly Pick<PaperNote, 'id' | 'body' | 'origin' | 'createdAt'>[];
  cites: readonly Named[];
  citedBy: readonly Named[];
  /** Every other paper of the library, for links by author. */
  library: readonly Pick<Paper, 'id' | 'title' | 'authors'>[];
  /** Pages that link to this paper, by title. */
  mentions: readonly Named[];
  projects: readonly { id: Id; name: string }[];
  own: Id | null;
  alsoOwn?: Id[];
}

const NUGGET_NAME = { claim: 'Claims', method: 'Methods', idea: 'Ideas' } as const;

function where(a: Annotation): { page: number | null; at: number } {
  const page = 'figureId' in a.anchor ? a.anchor.page : pageOfPiece(a.anchor.pieceId);
  return { page, at: 'start' in a.anchor ? a.anchor.start : 0 };
}

/** The page of a paper: always the same for the same data. */
export function paperPage(d: PaperPageData): GeneratedPage {
  const w = d.work;
  const sections: GeneratedSection[] = [];
  const details = [
    `**${plain(w.title) || 'Untitled'}**`,
    '',
    ...(w.authors.length ? [`- Authors: ${plain(names(w.authors))}`] : []),
    ...(w.year !== null ? [`- Year: ${w.year}`] : []),
    ...(w.venue.trim() ? [`- Venue: ${plain(w.venue)}`] : []),
    ...(w.doi ? [`- DOI: \`${w.doi.replace(/`/g, '')}\``] : []),
    ...(w.arxiv ? [`- arXiv: \`${w.arxiv.replace(/`/g, '')}\``] : []),
    ...(w.citationKey ? [`- Cite as: \`\\cite{${w.citationKey.replace(/`/g, '')}}\``] : []),
    ...(d.projects.length ? [`- In ${d.projects.length === 1 ? 'the project' : 'the projects'}: ${d.projects.map((p) => plain(p.name)).join(', ')}`] : []),
    '',
    `Open it: ${paperLink(w)}`,
  ];
  sections.push({ id: 'details', heading: 'Details and citation', markdown: details.join('\n') });

  const last = d.reader?.lastPiece ? pageOfPiece(d.reader.lastPiece) : null;
  sections.push({ id: 'reading', heading: 'Reading', markdown: `${STATUS_WORDS[d.reader?.status ?? 'unread']}.${last ? ` Last read at ${paperLink({ id: w.id, title: `page ${last}` }, `p${last}`)}.` : ''}` });

  const live = d.marks.filter((a) => !a.removedBy && a.workId === w.id);
  const sorted = [...live].sort((a, b) => { const [x, y] = [where(a), where(b)]; return (x.page ?? 1e9) - (y.page ?? 1e9) || x.at - y.at || (a.id < b.id ? -1 : 1); });
  const groups = new Map<string, Annotation[]>();
  for (const k of KINDS) groups.set(KIND_NAME[k], []);
  for (const a of sorted) {
    const g = kindNameOf(a, d.ownKinds);
    groups.set(g, [...(groups.get(g) ?? []), a]);
  }
  const markLines: string[] = [];
  for (const [kind, list] of groups) {
    if (!list.length) continue;
    markLines.push(`### ${plain(kind)} (${list.length})`, '');
    for (const a of list.slice(0, MOST_MARKS)) {
      const { page } = where(a);
      const at = page ? paperLink({ id: w.id, title: `p. ${page}` }, `p${page}`) : paperLink({ id: w.id, title: 'in the paper' });
      const what = 'quote' in a.anchor ? `“${plain(a.anchor.quote.slice(0, 400))}”` : `${a.part ? PART_NAME[a.part] : 'area' in a.anchor && a.anchor.area ? 'Marked by area (its text could not be matched)' : 'A part of the page'}`;
      markLines.push(`- ${what} ${at}${a.body.trim() ? `: ${plain(a.body.slice(0, 600))}` : ''}`);
    }
    if (list.length > MOST_MARKS) markLines.push(`- And ${list.length - MOST_MARKS} more: open the paper to see them.`);
    markLines.push('');
  }
  sections.push({ id: 'marks', heading: 'Marks', markdown: markLines.length ? markLines.join('\n').trim() : 'No marks yet. What you mark in the paper appears here, by kind.' });

  const notes = d.nuggets.map((n) => n).sort((a, b) => (pageOfPiece(a.pieceId) ?? 1e9) - (pageOfPiece(b.pieceId) ?? 1e9) || (a.id < b.id ? -1 : 1));
  const written = [...(d.paperNotes ?? [])].filter((n) => n.body.trim()).sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
  const noteLines = [
    ...(written.length ? ['### Notes on the paper', '', ...written.map((n) => `- ${plain(n.body.length > 600 ? `${n.body.slice(0, 600)}…` : n.body)}${n.origin.kind === 'zotero' ? ' (from Zotero)' : ''}`), ''] : []),
    ...(['claim', 'method', 'idea'] as const).flatMap((k) => {
    const of = notes.filter((n) => n.kind === k);
    if (!of.length) return [];
    return [`### ${NUGGET_NAME[k]}`, '', ...of.map((n) => { const p = pageOfPiece(n.pieceId); return `- ${plain(n.text.slice(0, 600))}${p ? ` ${paperLink({ id: w.id, title: `p. ${p}` }, `p${p}`)}` : ''}`; }), ''];
    }),
  ];
  sections.push({ id: 'notes', heading: 'Notes', markdown: noteLines.length ? noteLines.join('\n').trim() : 'No notes yet. Notes written in the paper’s details or brought from Zotero, and claims, methods and ideas you take from it, appear here.' });

  const byTitle = (a: Named, b: Named) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1);
  const list = (xs: readonly Named[]) => [...xs].sort(byTitle).slice(0, MOST_RELATED).map((p) => `- ${paperLink(p)}`).concat(xs.length > MOST_RELATED ? [`- And ${xs.length - MOST_RELATED} more.`] : []);
  const shared = authorLinks([w, ...d.library.filter((p) => p.id !== w.id)].map((p) => ({ id: p.id, title: p.title, authors: p.authors, venue: '' })))
    .filter((e) => e.from === w.id || e.to === w.id)
    .map((e) => ({ other: d.library.find((p) => p.id === (e.from === w.id ? e.to : e.from))!, why: e.label! }));
  const related = [
    ...(d.cites.length ? ['### It cites', '', ...list(d.cites), ''] : []),
    ...(d.citedBy.length ? ['### Cited by', '', ...list(d.citedBy), ''] : []),
    ...(shared.length ? ['### By the same authors', '', ...shared.sort((a, b) => byTitle(a.other, b.other)).slice(0, MOST_RELATED).map((s) => `- ${paperLink(s.other)}: ${s.why}`), ...(shared.length > MOST_RELATED ? [`- And ${shared.length - MOST_RELATED} more.`] : []), ''] : []),
  ];
  sections.push({ id: 'related', heading: 'Related papers in your library', markdown: related.length ? related.join('\n').trim() : 'None known: no paper of your library cites it, is cited by it or shares an author with it.' });

  sections.push({ id: 'mentions', heading: 'Pages that mention it', markdown: d.mentions.length ? [...d.mentions].sort(byTitle).map((p) => `- [[${label(p.title)}]]`).join('\n') : 'No page links to this paper yet.' });
  return { of: { kind: 'paper', id: w.id }, title: w.title || 'Untitled paper', sections, own: d.own, alsoOwn: d.alsoOwn ?? [] };
}

export interface ProjectPageData {
  project: { id: Id; name: string; description: string; goal: string };
  papers: readonly (Named & { status: ReadingStatus; marks: number })[];
  ideas: readonly Pick<Idea, 'id' | 'title' | 'status'>[];
  problems: readonly Pick<OpenProblem, 'id' | 'title' | 'status'>[];
  pages: readonly Named[];
  own: Id | null;
  alsoOwn?: Id[];
}

const ORDER: ReadingStatus[] = ['reading', 'unread', 'later', 'skimmed', 'read', 'reference', 'stopped'];

/** The page of a project: always the same for the same data. */
export function projectPage(d: ProjectPageData): GeneratedPage {
  const p = d.project;
  const about = [...(p.goal.trim() ? [`**Goal:** ${plain(p.goal)}`] : []), ...(p.description.trim() ? [plain(p.description)] : [])];
  const papers = ORDER.flatMap((s) => {
    const of = d.papers.filter((x) => x.status === s).sort((a, b) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1));
    return of.length ? [`### ${STATUS_WORDS[s]} (${of.length})`, '', ...of.map((x) => `- ${paperLink(x)}${x.marks ? `, ${x.marks} mark${x.marks === 1 ? '' : 's'}` : ''}`), ''] : [];
  });
  return {
    of: { kind: 'project', id: p.id },
    title: p.name,
    own: d.own,
    alsoOwn: d.alsoOwn ?? [],
    sections: [
      { id: 'about', heading: 'About the project', markdown: about.length ? about.join('\n\n') : 'No goal or description yet. Add them in the project’s settings.' },
      { id: 'papers', heading: 'Papers', markdown: papers.length ? papers.join('\n').trim() : 'No papers yet.' },
      { id: 'ideas', heading: 'Ideas', markdown: d.ideas.length ? [...d.ideas].sort((a, b) => a.title.localeCompare(b.title)).map((i) => `- ${plain(i.title)} (${i.status})`).join('\n') : 'No ideas yet.' },
      { id: 'problems', heading: 'Open problems', markdown: d.problems.filter((x) => x.status === 'open').length ? d.problems.filter((x) => x.status === 'open').sort((a, b) => a.title.localeCompare(b.title)).map((x) => `- ${plain(x.title)}`).join('\n') : 'No open problems yet.' },
      { id: 'pages', heading: 'Pages about its papers', markdown: d.pages.length ? [...d.pages].sort((a, b) => a.title.localeCompare(b.title)).map((x) => `- [[${label(x.title)}]]`).join('\n') : 'No page links to its papers yet.' },
    ],
  };
}

/** The whole page as one text, for export and for tests: generated sections first, marked as such. */
export function asMarkdown(g: GeneratedPage, own?: string): string {
  return [`# ${plain(g.title)}`, '', '_Made from your library; it is made again each time it is shown._', '', ...g.sections.flatMap((s) => [`## ${s.heading}`, '', s.markdown, '']), ...(own === undefined ? [] : ['## Your own notes', '', own, ''])].join('\n');
}
