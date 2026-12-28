import { createHash } from 'node:crypto';
import { pagePieceId } from '@researchbase/domain/pdftext';
import { QuoteFinder } from '@researchbase/domain/ai/quotes';
import { readingPieces } from '@researchbase/domain/ai/pieces';
import { COLUMNS } from '@researchbase/domain/ideas/table';
import { anchorFromRange, type PageTextMap } from '@researchbase/domain/pdftext';
import type { CoreSnapshot, ExampleRecord } from '@researchbase/domain/client';
import type { HighlightCategory, Id, Idea } from '@researchbase/domain/types';
import { pageCalled } from '@researchbase/domain/wiki/links';
import { RefusedError } from '../service/errors';
import type { LocalCore } from '../service/localCore';
import { examplePdf } from './pdf';
import { EXAMPLE_PAPERS, EXAMPLE_VENUE, type ExamplePaper } from './papers';

const PAGE = { top: 'Example: shared notebooks', waiting: 'Example: waiting' };
const emptyRecord = (): ExampleRecord => ({ projectId: null, workIds: [], pages: [], ideas: {}, problems: {}, tables: {} });

/** What an idea, a problem or a table says, so that one the person changed is told from one that is still the example's. */
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const said = {
  ideas: (s: CoreSnapshot, id: Id) => { const i = s.ideas.find((x) => x.id === id); return i && digest({ ...i, updatedAt: '', projectId: null }); },
  problems: (s: CoreSnapshot, id: Id) => { const p = s.problems.find((x) => x.id === id); return p && digest({ ...p, projectId: null }); },
  tables: (s: CoreSnapshot, id: Id) => { const t = s.tables.find((x) => x.id === id); return t && digest([t.title, t.workIds, t.columns, t.cells]); },
};

/**
 * A paper or page of an earlier example that the person brought back, or that a lost settings file no longer knows, is
 * theirs now. Adding the example would write over what they noted there, so it is named and nothing is added (review M46-B02).
 */
function refuseWhatIsTheirs(core: LocalCore): void {
  const s = core.getSnapshot();
  const files = new Set(EXAMPLE_PAPERS.map((p) => createHash('sha256').update(examplePdf(p)).digest('hex')));
  const work = s.works.find((w) => w.versions.some((v) => files.has(v.version.fileHash)));
  if (work) throw new RefusedError(`“${work.work.title}” from an earlier example is in your library. Move it to Trash to add the example again.`);
  const page = Object.values(PAGE).map((title) => pageCalled(s.wikiPages, { audience: { kind: 'private' } }, title)).find(Boolean);
  if (page) throw new RefusedError(`The page “${page.title}” is in your wiki. Delete or rename it to add the example again.`);
}

/**
 * Fills a small workspace with the example (REQ-REL-03), through the same operations a person uses, so nothing in it is
 * of a kind that a person could not make. `keep` is told after each step what is there, so that a program that ends in
 * the middle leaves nothing that could not be taken away again.
 */
export async function buildExample(core: LocalCore, keep: (r: ExampleRecord) => void): Promise<void> {
  const r = emptyRecord();
  const workspaceId = core.getSnapshot().workspaces.find((w) => w.kind === 'personal')!.id;
  refuseWhatIsTheirs(core);
  const projectId = await core.createProject({
    workspaceId, visibility: 'private', name: 'Example: shared notebooks',
    description: 'A small invented project to look around in. Its papers, authors and numbers do not exist. You can remove it on Home.',
  });
  r.projectId = projectId;
  keep(r);
  await core.updateProject(projectId, { goal: 'Find out how long a shared notebook can wait before it sends changes.' });
  const folder = { waiting: await core.createCollection(projectId, null, 'Waiting'), merging: await core.createCollection(projectId, null, 'Merging') };

  const id = {} as Record<ExamplePaper['key'], Id>;
  for (const p of EXAMPLE_PAPERS) {
    const { workId } = await core.importPdf(examplePdf(p), `${p.title}.pdf`, { projectId, collectionId: p.key === 'waiting' || p.key === 'groups' ? folder.waiting : folder.merging });
    id[p.key] = workId;
    r.workIds.push(workId);
    keep(r);
    await core.updateWork(workId, { title: p.title, authors: p.authors, year: p.year, venue: EXAMPLE_VENUE, status: 'published', entryType: 'inproceedings' });
  }
  await core.setTags(Object.values(id), ['example']);
  await core.setReadingStatus([id.paragraphs], 'read');
  await core.setReadingStatus([id.readers], 'later');

  await core.whenTextReady();
  const textOf = (workId: Id): { versionId: Id; map: PageTextMap } | null => {
    const versionId = core.getSnapshot().works.find((w) => w.work.id === workId)?.versions[0]?.version.id;
    const map = versionId ? core.readTextMap(versionId) : null;
    return versionId && map ? { versionId, map } : null;
  };
  /** The place of a sentence of a paper. Where its text could not be read there are no notes, and the rest stands. */
  const placeOf = (workId: Id, quote: string) => {
    const t = textOf(workId);
    if (!t) return null;
    const pieces = readingPieces(t.map, t.versionId);
    const at = new QuoteFinder(t.map, pieces).find(quote, pieces.flatMap((p) => p.spans), 'first');
    return at ? { ...t, at } : null;
  };
  const note = async (workId: Id, quote: string, category: HighlightCategory, body: string) => {
    const p = placeOf(workId, quote);
    if (p) await core.addAnnotation({ workId, anchor: anchorFromRange(p.map, p.versionId, p.at.page, p.at.start, p.at.end), category, body, audience: { kind: 'private' } });
  };
  const nugget = async (workId: Id, kind: 'claim' | 'method' | 'idea', quote: string, text: string): Promise<Id | null> => {
    const p = placeOf(workId, quote);
    if (!p) return null;
    return core.saveNugget({ workId, kind, text, quote, pieceId: `page-${p.at.page}`, checked: true, versionId: p.versionId, at: { page: p.at.page, start: p.at.start, end: p.at.end } });
  };

  const saves = 'Batching reduced the number of requests by 62 percent.';
  const anySize = 'We expect the same for groups of any size, because people rarely edit the same note at the same moment.';
  const doubled = 'With eight people waiting doubled the number of conflicts.';
  await note(id.waiting, saves, 'claim', 'The main result. Table 1 supports it.');
  await note(id.waiting, anySize, 'question', 'This was not measured: all groups had three people.');
  await note(id.waiting, 'Four groups of three people wrote shared notes for two weeks.', 'evidence', 'Twelve people, one waiting time.');
  await note(id.groups, doubled, 'evidence', 'Contradicts what the paper from 2021 expected.');
  await note(id.groups, 'There were only two groups of each size.', 'assumption', 'Few groups. The direction is clear, the size of the effect is not.');
  await note(id.paragraphs, 'In four of them the result contradicted itself', 'note', 'Merged notes still need a reader.');

  // Where the reader stands in the first paper: Pass 1 is done, two sections of Pass 2 are read.
  await core.updatePass1(id.waiting, {
    fiveCs: {
      category: { text: 'A field study with a before-and-after comparison.', checked: true },
      context: { text: 'Work on batching in shared notebooks.', checked: true },
      correctness: { text: 'The counts look right. The step to groups of any size is not supported.', checked: true },
      contributions: { text: 'Waiting 30 seconds saves 62 percent of the requests in groups of three.', checked: true },
      clarity: { text: 'Short and clear.', checked: true },
    },
    decision: 'continue', neighbours: [id.groups, id.paragraphs],
  });
  await core.setMode(id.waiting, 'pass2');
  const text = textOf(id.waiting);
  const sections = text ? readingPieces(text.map, text.versionId).filter((p) => /^(abstract|introduction)$/i.test(p.title)) : [];
  for (const p of sections) await core.setPieceState(id.waiting, p.id, 'clear');
  if (sections.length) core.setLastPiece(id.waiting, pagePieceId(sections.at(-1)!.page));
  await core.setReadingStatus([id.waiting], 'reading');

  const saving = await nugget(id.waiting, 'claim', saves, 'Waiting 30 seconds saves 62 percent of the requests (groups of three).');
  const doubt = await nugget(id.groups, 'claim', doubled, 'With eight people, waiting doubles the conflicts.');
  const way = await nugget(id.paragraphs, 'method', 'From it we find out which paragraphs each of them changed.', 'Compare both versions with the last common one, paragraph by paragraph.');
  if (saving) await core.saveLink({ nuggetId: saving, target: { kind: 'project', id: projectId }, relation: 'fits', there: '', remark: 'The case for waiting.' });
  if (doubt) await core.saveLink({ nuggetId: doubt, target: { kind: 'project', id: projectId }, relation: 'changes', there: '', remark: 'Waiting is not free in larger groups.' });
  const version = textOf(id.groups)?.versionId ?? null;
  await core.compareWith({ workId: id.groups, versionId: version, otherId: id.waiting, relation: 'contradicts', here: doubled, there: anySize, remark: 'One expected it, the other measured it.' });

  const page = async (title: string, body: string, parentId: Id | null = null) => {
    const made = await core.saveWikiPage({ title, body, tags: ['example'], parentId, audience: { kind: 'private' }, workspaceId });
    r.pages.push(made);
    keep(r);
    return made;
  };
  const top = await page(PAGE.top, [
    'An invented example. Change it as you like.', '',
    'Two questions belong together:', '',
    '- How long may a notebook wait before it sends changes? See [[Example: waiting]].',
    '- What happens to changes of the same note? Merging by paragraph removes most conflicts, but a merged note needs a reader.', '',
    'The saving in the paper of 2021 is $1 - 6990/18400 \\approx 0.62$.',
  ].join('\n'));
  await page(PAGE.waiting, [
    'In groups of three, 30 seconds cost nothing. With eight people the conflicts double.', '',
    'So the waiting time should depend on the size of the group. Back to [[Example: shared notebooks]].',
  ].join('\n'), top);

  const keepSaid = (kind: keyof typeof said, made: Id) => { r[kind][made] = said[kind](core.getSnapshot(), made)!; keep(r); };
  keepSaid('problems', await core.saveProblem({ title: 'Does merging by paragraph remove the conflicts that waiting adds in large groups?', whyItMatters: 'The paper of 2023 names this and did not test it. If it does, large groups could wait too.', workId: id.groups, nuggetId: doubt, projectId }));
  const fields: Partial<Idea['fields']> = {
    problem: 'A fixed waiting time is good for small groups and bad for large ones.',
    hypothesis: 'A waiting time that shrinks with the number of people writing keeps the saving and adds no conflicts.',
    evaluation: 'Repeat the study of 2023 with a waiting time of 30 seconds divided by the number of active people.',
    risks: 'Two groups of each size are too few to see small effects.',
  };
  keepSaid('ideas', await core.saveIdea({ title: 'Let the waiting time follow the size of the group', status: 'exploring', projectId, linkedWorkIds: [id.waiting, id.groups], nuggetIds: [saving, doubt].filter((n) => n !== null), fields: fields as Idea['fields'] }));

  const columns = COLUMNS.map((label, i) => ({ id: `example-${i + 1}`, label }));
  const table = await core.saveTable({ title: 'Example: what is known about waiting and merging', projectId, workIds: [id.waiting, id.groups, id.paragraphs], columns });
  keepSaid('tables', table);
  const cells: [Id, number, string, Id | null][] = [
    [id.waiting, 0, 'Wait 30 seconds, then send all changes', null], [id.waiting, 1, 'Groups of three stand for all groups', null], [id.waiting, 2, 'Four groups, two weeks', null], [id.waiting, 3, '', saving],
    [id.groups, 0, 'The same, in groups of 3, 8 and 15', null], [id.groups, 2, 'Two groups of each size', null], [id.groups, 3, '', doubt],
    [id.paragraphs, 0, '', way], [id.paragraphs, 2, '300 recorded conflicts, replayed', null], [id.paragraphs, 3, '91 percent need no decision', null],
  ];
  for (const [work, column, words, taken] of cells) if (words || taken) await core.saveTableCell(table, work, columns[column]!.id, { ...(words ? { text: words } : {}), ...(taken ? { add: taken } : {}) });
  keepSaid('tables', table);
}

/**
 * Takes the example away again. Papers go to Trash with whatever the person noted on them, and pages to the deleted ones,
 * so both can be brought back. An idea, a problem or a table cannot: one that the person changed stays. Each step leaves
 * out what is gone already, so a removal that was broken off is simply done again.
 */
export async function takeExampleAway(core: LocalCore, r: ExampleRecord): Promise<void> {
  const here = () => core.getSnapshot();
  // One that was moved to a project of the person's is theirs. Without a project it only lost the example's.
  const moved = (kind: keyof typeof said, id: Id) => { const at = here()[kind].find((x) => x.id === id)?.projectId; return !!at && at !== r.projectId; };
  const own = (kind: keyof typeof said) => Object.entries(r[kind]).flatMap(([id, as]) => (said[kind](here(), id) === as && !moved(kind, id) ? [id] : []));
  for (const id of own('tables')) await core.deleteTable(id);
  for (const id of own('ideas')) await core.deleteIdea(id);
  for (const id of own('problems')) await core.removeProblem(id);
  for (const id of r.pages) if (here().wikiPages.some((p) => p.id === id)) await core.deleteWikiPage(id);
  if (r.projectId && here().projects.some((p) => p.id === r.projectId)) await core.deleteProject(r.projectId);
  await core.trashWorks(r.workIds);
}
