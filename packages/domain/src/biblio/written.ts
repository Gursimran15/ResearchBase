import type { SavedSearch } from '../library/savedSearch';
import { readerText, type KeptCitation } from '../sync/overlays';
import type { Annotation, Collection, ComparisonTable, Id, Idea, Membership, Nugget, NuggetLink, OpenProblem, Project, ReaderState, Tag, WikiPage, Work, WorkVersion } from '../types';
import { IDEA_FIELDS } from '../ideas/idea';
import { tableMarkdown } from '../ideas/table';
import { findPageByTitle } from '../wiki/links';
import { portablePage } from '../wiki/portable';
import { uniqueEntryNames } from './zip';
import type { PaperNote } from './zoteroView';

/**
 * What a person wrote in their personal library and how they arranged it (REQ-GEN-10): for a portable archive, in
 * files a person can read and in one JSON file with every record. The layout is documented in docs/PORTABLE_FORMAT.md;
 * a change to it needs a new number in `WRITTEN_FORMAT`.
 */
export const WRITTEN_FORMAT = 'researchbase-written';
export const WRITTEN_VERSION = 1;

export interface WrittenRecords {
  projects: Project[];
  /** Folders. */
  collections: Collection[];
  memberships: Membership[];
  tags: Tag[];
  savedSearches: SavedSearch[];
  versions: Pick<WorkVersion, 'id' | 'workId' | 'label' | 'kind' | 'fileName' | 'fileHash' | 'pages'>[];
  annotations: Annotation[];
  notes: PaperNote[];
  readers: ReaderState[];
  nuggets: Nugget[];
  nuggetLinks: NuggetLink[];
  problems: OpenProblem[];
  ideas: Idea[];
  tables: ComparisonTable[];
  pages: WikiPage[];
  /** Where the papers are that were merged into another. */
  mergedPapers: { from: Id; to: Id }[];
  /** Papers of groups that were read here: the person's own words only, as they would keep them if their access ended. */
  groupPapers: { group: string; citation: KeptCitation; notes: string[] }[];
}

const CATEGORY: Record<Annotation['category'], string> = { highlight: 'Highlight', question: 'Question', claim: 'Claim', evidence: 'Evidence', assumption: 'Assumption', note: 'Note' };
const NUGGET: Record<Nugget['kind'], string> = { claim: 'Claim', method: 'Method', idea: 'Idea' };
const RELATION: Record<NuggetLink['relation'], string> = { fits: 'Fits into', changes: 'Changes', agrees: 'Agrees with', extends: 'Extends', contradicts: 'Contradicts' };
/** Why, as it was proposed; where the reader changed the relation since, which one it was written for. */
const reason = (l: NuggetLink) => (l.text.trim() && l.saidOf ? `${l.text.trim()} (written for “${RELATION[l.saidOf]}”)` : l.text.trim());
const STATUS: Record<ReaderState['status'], string> = {
  unread: 'not read', skimmed: 'first pass done', reading: 'reading', read: 'read', reference: 'saved for reference', later: 'to read later', stopped: 'stopped',
};

const MODE: Record<ReaderState['mode'], string> = { standard: 'standard reading', pass1: 'first pass', pass2: 'second pass', pass3: 'third pass', critical: 'critical reading' };

/** The day it was where the reader is, as the application counts and shows it (review M34-08). */
function dayOf(at: string): string {
  const d = new Date(at);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}
const line = (s: string) => s.replace(/\s+/g, ' ').trim();
/** The words of a document, quoted: a picture or a tag written into it stays words in every program (review M32-06). */
const quoted = (s: string) => s.replace(/!(?=\[)/g, '!\\').replace(/<(?=[a-z/!?])/gi, '\\<').trim().split(/\r?\n/).map((l) => `> ${l}`.trimEnd()).join('\n');
const heading = (w: KeptCitation) => `# ${line(w.title) || 'Untitled paper'}\n\n${[w.authors.map((a) => [a.given, a.family].filter(Boolean).join(' ')).join(', '), w.year, w.doi && `doi:${w.doi}`].filter(Boolean).join(' · ')}`.trimEnd();

/** A paper's notes as text, or null when nothing was written about it. */
function notesOf(w: Work, r: { annotations: readonly Annotation[]; notes: readonly PaperNote[]; readers: readonly ReaderState[]; nuggets: readonly Nugget[]; links: ReadonlyMap<Id, readonly NuggetLink[]>; compared: readonly NuggetLink[] }, versions: ReadonlyMap<Id, string>, names: ReadonlyMap<Id, string>): string | null {
  const parts: string[] = [];
  for (const s of r.readers) {
    const text = readerText(s);
    if (s.status !== 'unread') parts.push(`Reading status: ${STATUS[s.status] ?? s.status}`);
    if (s.history?.length) parts.push(`## Reading history\n\n${s.history.map((e) => `- ${dayOf(e.at)}: ${e.did === 'status' ? STATUS[e.to] ?? e.to : e.did === 'mode' ? MODE[e.to] ?? e.to : 'read on'}`).join('\n')}`);
    if (text) parts.push(`## Reading notes\n\n${text}`);
  }
  if (r.annotations.length) {
    const several = new Set(r.annotations.map((a) => a.anchor.versionId)).size > 1;
    const at = (a: Annotation) => ('start' in a.anchor ? a.anchor.start : 0);
    const sorted = [...r.annotations].sort((a, b) => (a.anchor.versionId < b.anchor.versionId ? -1 : a.anchor.versionId > b.anchor.versionId ? 1 : a.anchor.page - b.anchor.page || at(a) - at(b)));
    parts.push('## Annotations', ...sorted.map((a) => [
      `### ${a.own ? line(a.own.name) : (CATEGORY[a.category] ?? a.category)}${a.part && a.part !== 'other' ? ` (${a.part})` : ''}, page ${a.anchor.page}${several ? `, ${line(versions.get(a.anchor.versionId) ?? 'another version')}` : ''}`,
      ...('quote' in a.anchor && a.anchor.quote.trim() ? [quoted(a.anchor.quote)] : 'rect' in a.anchor ? [a.anchor.area ? '(marked by area: its text could not be matched with the paper’s text)' : '(a region of the page)'] : []),
      ...(a.body.trim() ? [a.body.trim()] : []),
      ...(a.fromAi ? [`(proposed by a model, ${line(a.fromAi.model)}, and kept by the reader)`] : []),
      ...a.replies.map((x) => x.body.trim()).filter(Boolean),
    ].join('\n\n')));
  }
  if (r.nuggets.length) parts.push('## Collected from this paper', ...r.nuggets.map((n) => [
    `### ${NUGGET[n.kind] ?? n.kind}${n.at ? `, page ${n.at.page}` : ''}`, ...(n.quote.trim() ? [quoted(n.quote)] : []), n.text.trim(),
    ...(r.links.get(n.id) ?? []).map((l) => [`${RELATION[l.relation]} ${l.target.kind === 'project' ? 'the project ' : ''}“${names.get(l.target.id) ?? 'something no longer there'}”:`, ...(l.there.trim() ? [quoted(l.there)] : []), reason(l), l.remark.trim()].filter(Boolean).join('\n\n')),
  ].filter(Boolean).join('\n\n')));
  if (r.compared.length) parts.push('## Compared with other papers', ...r.compared.map((l) => [
    `### ${RELATION[l.relation]} “${names.get(l.target.id) ?? 'something no longer there'}”`, ...(l.here?.text.trim() ? [`This paper${l.here.at ? `, page ${l.here.at.page}` : ' (not found in its text)'}:`, quoted(l.here.text)] : []),
    ...(l.there.trim() ? [`The other${l.thereAt ? `, page ${l.thereAt.page}` : ' (not found in a text of it)'}:`, quoted(l.there)] : []), reason(l), l.remark.trim(),
  ].filter(Boolean).join('\n\n')));
  if (r.notes.length) parts.push('## Notes', ...r.notes.map((n) => `### ${n.createdAt.slice(0, 10)}${n.origin.kind === 'zotero' ? ', from Zotero' : ''}\n\n${n.body.trim()}`));
  return parts.length ? `${[heading(w), ...parts].join('\n\n')}\n` : null;
}

const group = <T>(xs: readonly T[], key: (x: T) => Id) => {
  const out = new Map<Id, T[]>();
  for (const x of xs) {
    const list = out.get(key(x));
    if (list) list.push(x);
    else out.set(key(x), [x]);
  }
  return out;
};

/** The text files of an archive, by the name they ask for; `folders` names each paper's. */
export function writtenFiles(r: WrittenRecords, works: readonly Work[], folders: ReadonlyMap<Id, string>, now: Date): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  const annotations = group(r.annotations, (x) => x.workId);
  const notes = group(r.notes, (x) => x.workId);
  const readers = group(r.readers, (x) => x.workId);
  const nuggets = group(r.nuggets, (x) => x.workId);
  const links = group(r.nuggetLinks.filter((x) => x.nuggetId !== null), (x) => x.nuggetId!);
  const compared = group(r.nuggetLinks.filter((x) => x.nuggetId === null), (x) => x.workId);
  const names = new Map([...works.map((w): [Id, string] => [w.id, line(w.title)]), ...r.projects.map((p): [Id, string] => [p.id, line(p.name)])]);
  const versions = new Map(r.versions.map((v) => [v.id, v.label || v.fileName]));
  for (const w of works) {
    const text = notesOf(w, { annotations: annotations.get(w.id) ?? [], notes: notes.get(w.id) ?? [], readers: readers.get(w.id) ?? [], nuggets: nuggets.get(w.id) ?? [], links, compared: compared.get(w.id) ?? [] }, versions, names);
    if (text) out.push({ name: `papers/${folders.get(w.id)}/notes.md`, text });
  }
  const file = (title: string) => line(title).replace(/[/\\]/g, '_') || 'Untitled';
  // Named by their titles. The names are final here, because the links between the pages hold them.
  const pageFiles = uniqueEntryNames(r.pages.map((p) => `wiki/${file(p.title)}.md`));
  const pageFile = new Map(r.pages.map((p, i) => [p.id, pageFiles[i]!.slice('wiki/'.length)]));
  const byId = new Map(works.map((w) => [w.id, w]));
  const merged = new Map(r.mergedPapers.map((m) => [m.from, m.to]));
  r.pages.forEach((p, i) => {
    const body = portablePage(p.body, { page: (t) => pageFile.get(findPageByTitle(r.pages, t, p.audience)?.id ?? '') ?? null, paper: (id) => byId.get(merged.get(id) ?? id) ?? null });
    out.push({ name: pageFiles[i]!, text: body.endsWith('\n') ? body : `${body}\n` });
  });
  const titles = new Map(works.map((w) => [w.id, line(w.title)]));
  for (const i of r.ideas) {
    const papers = i.linkedWorkIds.flatMap((id) => titles.get(id) ?? []);
    out.push({
      name: `ideas/${file(i.title)}.md`,
      text: `${[`# ${line(i.title) || 'Untitled idea'}`, `Status: ${i.status}`, ...IDEA_FIELDS.flatMap(({ field: k, label }) => (i.fields[k]?.trim() ? [`## ${label}\n\n${k === 'novelty' ? `${i.noveltyVerified ? `Checked against a literature search${i.noveltyCheckedAt ? `, ${dayOf(i.noveltyCheckedAt)}` : ''}.` : 'Provisional: not checked against a literature search.'}\n\n` : ''}${i.fields[k].trim()}`] : [])), ...(papers.length ? [`## Papers\n\n${papers.map((t) => `- ${t}`).join('\n')}`] : [])].join('\n\n')}\n`,
    });
  }
  const nuggetOf = new Map(r.nuggets.map((n) => [n.id, n]));
  for (const t of r.tables) out.push({ name: `tables/${file(t.title)}.md`, text: `# ${line(t.title)}\n\n${tableMarkdown({ table: t, works, nuggets: nuggetOf })}` });
  if (r.problems.length) {
    out.push({
      name: 'open-problems.md',
      text: `${r.problems.map((p) => [`# ${line(p.title) || 'Untitled problem'}`, `Status: ${p.status}`, ...(p.whyItMatters.trim() ? [p.whyItMatters.trim()] : []), ...(p.workId && titles.get(p.workId) ? [`Paper: ${titles.get(p.workId)!}`] : []), ...r.nuggets.filter((n) => n.id === p.nuggetId).map((n) => `Comes from: ${line(n.text)}`)].join('\n\n')).join('\n\n')}\n`,
    });
  }
  if (r.projects.length) out.push({ name: 'projects.md', text: projectsText(r, titles) });
  if (r.groupPapers.length) {
    out.push({
      name: 'notes-on-papers-of-groups.md',
      text: `${r.groupPapers.map((p) => [heading(p.citation), `Shared in the group “${line(p.group)}”.`, ...p.notes].join('\n\n')).join('\n\n')}\n`,
    });
  }
  out.push({ name: 'researchbase-records.json', text: JSON.stringify({ format: WRITTEN_FORMAT, version: WRITTEN_VERSION, createdAt: now.toISOString(), ...r }, null, 2) });
  return out;
}

function projectsText(r: WrittenRecords, titles: ReadonlyMap<Id, string>): string {
  const folders = new Map(r.collections.map((c) => [c.id, c]));
  const path = (id: Id | null): string => {
    const names: string[] = [];
    const seen = new Set<Id>();
    for (let c = id ? folders.get(id) : undefined; c && !seen.has(c.id); c = c.parentId ? folders.get(c.parentId) : undefined) {
      seen.add(c.id);
      names.unshift(line(c.name));
    }
    return names.join(' / ');
  };
  const inProject = group(r.memberships, (m) => m.projectId);
  const below = group(r.collections, (c) => c.projectId);
  return `${r.projects.map((p) => {
    const at = new Map<string, string[]>();
    // Empty folders are part of how it is arranged.
    for (const c of below.get(p.id) ?? []) at.set(path(c.id), []);
    for (const m of inProject.get(p.id) ?? []) {
      const title = titles.get(m.workId);
      if (title === undefined) continue;
      const where = path(m.collectionId);
      at.set(where, [...(at.get(where) ?? []), title || 'Untitled paper']);
    }
    return [
      `# ${line(p.name)}`, ...(p.description.trim() ? [p.description.trim()] : []), ...(p.goal.trim() ? [`Goal: ${p.goal.trim()}`] : []),
      ...[...at].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).flatMap(([where, papers]) => [...(where ? [`## ${where}`] : []), ...(papers.length ? [papers.sort().map((t) => `- ${t}`).join('\n')] : [])]),
    ].join('\n\n');
  }).join('\n\n')}\n`;
}
