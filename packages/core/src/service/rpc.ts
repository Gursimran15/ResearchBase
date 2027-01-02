import { ENTRY_TYPES } from '@researchbase/domain/biblio/fields';
import { SIMILAR } from '@researchbase/domain/graph/links';
import { TABLE, type TableChange } from '@researchbase/domain/ideas/table';
import type { GroupAdminChange } from '@researchbase/domain/groupAdmin';
import type { KeepScope } from '@researchbase/domain/groupKeeping';
import type { GroupLibraryChange } from '@researchbase/domain/groupLibrary';
import { SHARED_IDEA_PAPERS, SHARED_IDEA_SIZE, SHARED_PAGE_MAX, SHARED_TEXT_MAX, SHARED_TITLE_MAX, type SharedChange, type SharedPatch, type SharedScope, isSharedIdea, type SharedIdea } from '@researchbase/domain/groupShared';
import type { GroupDecision } from '@researchbase/domain/groups';
import type { RpcCall, RpcErrorCode, RpcResult } from '@researchbase/domain/rpc';
import { ADD_MAX } from './groupLibrary';
import { LocalCore, RefusedError, UI_PREF_MAX, UnavailableError } from './localCore';
import { MAX_REFERENCE_FILE } from './references';
import { BODY_MAX } from '@researchbase/domain/sync/client';
import type { AiRequest, AppSettings, MarkPatch, NewMark, ShareWithAi, WorkPatch } from '@researchbase/domain/client';
import { MOST_FOUND, MOST_SEEDS } from './discovery';
import { GRANT_PARTS } from '@researchbase/domain/ai/grants';
import { PAPER_SOURCES } from '@researchbase/domain/library/savedSearch';
import { MERGE_FIELDS, type MergeChoices } from '@researchbase/domain/library/mergeWorks';
import { arr, backupName, bool, bytes, id, int, InvalidInput, nullable, obj, oneOf, optional, or, record, str, uiPrefKey, type V } from './validate';

const MAX_PDF = 512 * 1024 * 1024;

const readingStatus = oneOf('unread', 'skimmed', 'reading', 'read', 'reference', 'later', 'stopped');
const readingMode = oneOf('standard', 'pass1', 'pass2', 'pass3', 'critical');
const pieceState = oneOf('unread', 'read', 'questioned', 'answered', 'checked', 'clear');
const category = oneOf('highlight', 'question', 'claim', 'evidence', 'assumption', 'note');
const colour: V<string> = (x, at) => {
  if (typeof x !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(x)) throw new InvalidInput(`${at}: expected a colour`);
  return x;
};
const ownKind = obj({ id, name: str(80), colour, sign: str(8) });
const markPart = oneOf('figure', 'table', 'equation', 'other');
const nuggetKind = oneOf('claim', 'method', 'idea');
const visibility = oneOf('private', 'selected', 'group');
const aiMode = oneOf('disabled', 'local-only', 'lab-only', 'cloud-confirm', 'cloud-allowed');
const audience = or(obj({ kind: oneOf('private') }), obj({ kind: oneOf('project'), projectId: id }));
const zoteroAllowed = obj({ stored: bool, linked: arr(str(4000), 100) });
const destination = obj({ projectId: nullable(id), collectionId: nullable(id) });
const unit = { min: 0, max: 1 };
const frac: V<number> = (x, at) => {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < unit.min || x > unit.max) throw new InvalidInput(`${at}: expected a number in 0..1`);
  return x;
};
const textAnchor = obj({ versionId: id, pieceId: id, quote: str(5000), prefix: str(500), suffix: str(500), start: int(0, 10_000_000), end: int(0, 10_000_000), page: int(0, 100_000) });
const rect = obj({ x: frac, y: frac, w: frac, h: frac });
// A mark by area (ADR 0060): a region with one rectangle per line, where the text could not be matched.
const regionAnchor = obj({ versionId: id, pieceId: id, figureId: id, page: int(0, 100_000), rect, area: optional(oneOf(true)), rects: optional(arr(rect, 200)) });
const ideaField = oneOf('problem', 'motivation', 'gap', 'hypothesis', 'novelty', 'merit', 'impact', 'feasibility', 'evaluation', 'risks', 'venues', 'literature', 'people');
const ideaStatus = oneOf('proposed', 'exploring', 'active', 'paused', 'done');
const fiveC = obj({ text: str(5000), checked: bool });

const settingsPatch = obj({
  theme: oneOf('light', 'dark', 'system'), density: oneOf('compact', 'comfortable'), aiEnabled: bool, aiMode,
  pass1Defaults: obj({ topFew: int(0, 100), randomBelowCut: int(0, 100), outsideInterests: int(0, 100) }),
  highlightColors: record(category, colour), markKinds: arr(ownKind, 40),
  onboarded: bool, firstSteps: obj({ marked: bool, cited: bool, closed: bool }), tours: obj({ done: arr(str(40), 40), declined: arr(str(40), 40) }), identifierLookup: bool, lookupAfterImport: bool, trashDays: nullable(oneOf(30, 90, 365)), backupReminder: nullable(oneOf(7, 14, 30)), discoveryProviders: obj({ openalex: bool, crossref: bool, arxiv: bool, semanticscholar: bool, unpaywall: bool, dblp: bool }, { partial: true }) as V<AppSettings['discoveryProviders']>,
  updates: obj({ channel: nullable(oneOf('stable', 'prerelease')), auto: bool }),
}, { partial: true });

const pass1Patch = obj({
  background: record(id, oneOf('known', 'lookup', 'skip', 'undecided'), 5000),
  fiveCs: obj({ category: fiveC, context: fiveC, correctness: fiveC, contributions: fiveC, clarity: fiveC }, { partial: true }),
  considered: obj({ credentials: str(5000), audience: str(5000), overt: str(5000), covert: str(5000) }, { partial: true }),
  decision: oneOf('undecided', 'continue', 'stop', 'skip', 'reference', 'later', 'assign'),
  plan: arr(str(1000), 200),
  neighbours: arr(id, 500),
}, { partial: true });

const ideaInput = obj({
  id: id, title: str(300), status: ideaStatus, projectId: nullable(id), contributors: arr(id, 100), fromProblemId: nullable(id), linkedWorkIds: arr(id, 1000), nuggetIds: arr(id, 1000),
  noveltyVerified: bool, noveltyCheckedAt: str(40), fields: record(ideaField, str(20_000), 20), ownerId: id, updatedAt: str(40),
}, { partial: true });

/** One change of a table: nothing but what belongs to it is taken. */
const TABLE_CHANGES = {
  title: obj({ do: oneOf('title'), title: str(300) }),
  papers: obj({ do: oneOf('papers'), add: arr(id, 100), remove: arr(id, 1000) }),
  label: obj({ do: oneOf('label'), columnId: id, label: str(100) }),
  'add-column': obj({ do: oneOf('add-column'), columnId: id }),
  'remove-column': obj({ do: oneOf('remove-column'), columnId: id }),
  'move-column': obj({ do: oneOf('move-column'), columnId: id, by: oneOf(1, -1) }),
} satisfies { [K in TableChange['do']]: V<Extract<TableChange, { do: K }>> };
const tableChange: V<TableChange> = (x, at) => {
  const what = typeof x === 'object' && x !== null ? (x as { do?: unknown }).do : undefined;
  if (typeof what !== 'string' || !Object.hasOwn(TABLE_CHANGES, what)) throw new InvalidInput(`${at}.do: expected a change to a table`);
  return TABLE_CHANGES[what as TableChange['do']](x, at);
};

const DETAILS = {
  title: str(1000),
  authors: arr(obj({ given: str(200), family: str(200), corporate: optional(bool) }), 500),
  citationKey: str(200),
  venue: str(500),
  year: nullable(int(1000, 2200)),
  editors: arr(obj({ given: str(200), family: str(200), corporate: optional(bool) }), 500),
  volume: str(100),
  number: str(100),
  pages: str(100),
  publisher: str(500),
  series: str(500),
  url: str(2000),
  abstract: str(20_000),
  openalex: str(20),
  doi: str(300),
  arxiv: str(40),
  status: oneOf('published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown'),
  entryType: oneOf(...ENTRY_TYPES),
};
const workPatch = obj(DETAILS, { partial: true });
const mergeChoices = obj(Object.fromEntries([...MERGE_FIELDS, 'status', 'citationKey'].map((f) => [f, oneOf('keep', 'other')])) as Record<keyof MergeChoices, V<'keep' | 'other'>>, { partial: true });
/**
 * The details as the person saw them: only compared, never stored. A value a server takes and a form would not is just
 * what someone corrects, so only their names and size are checked (review M25-02).
 */
const seenDetails: V<WorkPatch> = (x, at) => {
  const seen = obj(Object.fromEntries(Object.keys(DETAILS).map((k) => [k, (v: unknown) => v])), { partial: true })(x, at);
  let size = Infinity;
  try { size = JSON.stringify(seen).length; } catch { /* a circle: no details */ }
  if (size > BODY_MAX) throw new InvalidInput(`${at}: expected the details of a paper`);
  return seen as WorkPatch;
};

/** One change to a group's papers or folders: the shape belongs to what is done, and nothing else is taken. */
const GROUP_CHANGES = {
  edit: obj({ do: oneOf('edit'), workId: id, patch: workPatch, seen: seenDetails }),
  file: obj({ do: oneOf('file'), workIds: arr(id, ADD_MAX), projectId: id, folderId: nullable(id) }),
  'take-out': obj({ do: oneOf('take-out'), workId: id, projectId: id }),
  trash: obj({ do: oneOf('trash'), workId: id }),
  restore: obj({ do: oneOf('restore'), workId: id }),
  'create-folder': obj({ do: oneOf('create-folder'), projectId: id, parentId: nullable(id), name: str(200) }),
  'rename-folder': obj({ do: oneOf('rename-folder'), folderId: id, name: str(200), seen: str(200) }),
  'move-folder': obj({ do: oneOf('move-folder'), folderId: id, parentId: nullable(id) }),
  'delete-folder': obj({ do: oneOf('delete-folder'), folderId: id }),
} satisfies { [K in GroupLibraryChange['do']]: V<Extract<GroupLibraryChange, { do: K }>> };
const groupChange: V<GroupLibraryChange> = (x, at) => {
  const what = typeof x === 'object' && x !== null ? (x as { do?: unknown }).do : undefined;
  if (typeof what !== 'string' || !Object.hasOwn(GROUP_CHANGES, what)) throw new InvalidInput(`${at}.do: expected a change to a group’s library`);
  return GROUP_CHANGES[what as GroupLibraryChange['do']](x, at);
};

const day: V<string> = (x, at) => {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x) || Number.isNaN(Date.parse(x)) || new Date(x).toISOString().slice(0, 10) !== x) throw new InvalidInput(`${at}: expected a date`);
  return x;
};
const sharedTitle = str(SHARED_TITLE_MAX);
const sharedText = str(SHARED_TEXT_MAX);
const session = { date: day, presenterId: nullable(id), handoutPageId: nullable(id), questions: arr(str(2000), 100) };
/** An idea in a project (D-148): exactly what the group server takes, checked by the same rule. */
/**
 * An idea as it may be written (closed), or as it was seen (open: an idea received may carry parts a later version
 * added, and the person's edit names it as it was; review R5-6k-01). A value that cannot even be measured, such as one
 * with a cycle, is refused as invalid, not answered as an internal error (R5-6k-02).
 */
const ideaV = (open: boolean): V<SharedIdea> => (x, at) => {
  const isId = (w: unknown) => { try { id(w, at); return true; } catch { return false; } };
  let ok = false;
  try { ok = isSharedIdea(x, isId, open); } catch { ok = false; }
  if (!ok) throw new InvalidInput(`${at}: expected an idea: a status, the template's fields, at most ${SHARED_IDEA_PAPERS} papers and at most ${SHARED_IDEA_SIZE.toLocaleString('en')} characters in all`);
  return x as SharedIdea;
};
const sharedIdeaV = ideaV(false);
const sharedPatch: V<SharedPatch> = obj({ title: sharedTitle, text: str(SHARED_PAGE_MAX), settled: bool, category, ...session, archived: bool, idea: sharedIdeaV }, { partial: true });
const seenPatch: V<SharedPatch> = obj({ title: sharedTitle, text: str(SHARED_PAGE_MAX), settled: bool, category, ...session, archived: bool, idea: ideaV(true) }, { partial: true });
/** One change to what a project's members say to each other. */
const SHARED_CHANGES = {
  'share-annotation': obj({ do: oneOf('share-annotation'), projectId: id, workId: id, category, text: sharedText, quote: str(5000), page: nullable(int(1, 100_000)) }),
  'start-discussion': obj({ do: oneOf('start-discussion'), projectId: id, workId: nullable(id), title: sharedTitle, text: sharedText }),
  'write-page': obj({ do: oneOf('write-page'), projectId: id, workId: nullable(id), title: sharedTitle, text: str(SHARED_PAGE_MAX), handout: bool }),
  'write-idea': obj({ do: oneOf('write-idea'), projectId: id, title: sharedTitle, idea: sharedIdeaV }),
  'plan-session': obj({ do: oneOf('plan-session'), projectId: id, workId: id, ...session }),
  comment: obj({ do: oneOf('comment'), on: id, text: sharedText }),
  edit: obj({ do: oneOf('edit'), id, patch: sharedPatch, seen: seenPatch }),
  remove: obj({ do: oneOf('remove'), id }),
  restore: obj({ do: oneOf('restore'), id }),
  'let-go': obj({ do: oneOf('let-go'), id }),
} satisfies { [K in SharedChange['do']]: V<Extract<SharedChange, { do: K }>> };
const sharedChange: V<SharedChange> = (x, at) => {
  const what = typeof x === 'object' && x !== null ? (x as { do?: unknown }).do : undefined;
  if (typeof what !== 'string' || !Object.hasOwn(SHARED_CHANGES, what)) throw new InvalidInput(`${at}.do: expected a change to a project’s shared work`);
  return SHARED_CHANGES[what as SharedChange['do']](x, at);
};
const keepScope: V<KeepScope> = or(
  or(obj({ kind: oneOf('workspace'), workspaceId: id }), obj({ kind: oneOf('project'), projectId: id })),
  or(obj({ kind: oneOf('collection'), collectionId: id, includeDescendants: bool }), obj({ kind: oneOf('paper'), workId: id })),
);
const sharedScope: V<SharedScope> = or(obj({ workId: id }), obj({ projectId: id }));

const role = oneOf('owner', 'admin', 'researcher', 'contributor', 'viewer');
const GROUP_ADMIN_CHANGES = {
  approve: obj({ do: oneOf('approve'), memberId: id, checkCode: optional(str(40)) }),
  'set-role': obj({ do: oneOf('set-role'), memberId: id, role }),
  'remove-member': obj({ do: oneOf('remove-member'), memberId: id }),
  'withdraw-invitation': obj({ do: oneOf('withdraw-invitation'), invitationId: id }),
  'create-project': obj({ do: oneOf('create-project'), name: str(200), visibility }),
  'online-only': obj({ do: oneOf('online-only'), projectId: id, onlineOnly: bool }),
  'ai-rule': obj({ do: oneOf('ai-rule'), projectId: id, rule: aiMode }),
  'internal-reading': obj({ do: oneOf('internal-reading'), projectId: id, on: bool }),
  'file-policy': obj({ do: oneOf('file-policy'), projectId: id, policy: oneOf('none', 'selected-members', 'any-audience') }),
  'project-access': obj({ do: oneOf('project-access'), projectId: id, version: int(0), ownerId: id, visibility, selectedMemberIds: arr(id, 1000), roleOverrides: record(id, role, 1000) }),
} satisfies { [K in GroupAdminChange['do']]: V<Extract<GroupAdminChange, { do: K }>> };
const groupAdminChange: V<GroupAdminChange> = (x, at) => {
  const what = typeof x === 'object' && x !== null ? (x as { do?: unknown }).do : undefined;
  if (typeof what !== 'string' || !Object.hasOwn(GROUP_ADMIN_CHANGES, what)) throw new InvalidInput(`${at}.do: expected a change to a group`);
  return GROUP_ADMIN_CHANGES[what as GroupAdminChange['do']](x, at);
};

const shareFile = obj({
  workId: id, projectId: id, kind: oneOf('pdf', 'supplement'), label: str(200), confirmed: bool, internalReading: optional(bool), publicChecked: optional(bool),
  rights: obj({ basis: oneOf('open-licence', 'own-work', 'author-permission', 'institutional-licence', 'publisher-restricted', 'unknown'), licence: str(200), unpublished: bool, institutionApproved: bool }),
});

const groupDecision: V<GroupDecision> = or(
  or(obj({ do: oneOf('retry', 'restore', 'discard', 'take-out'), id: int(1) }), obj({ do: oneOf('keep-theirs', 'use-mine', 'keep-both'), id: int(1), mark: str(64) })),
  or(obj({ do: oneOf('seen-ended'), projectId: nullable(id) }), obj({ do: oneOf('seen-restored') })),
);

/** Every method the interface may call, with its argument validators. Anything else is refused. */
type Method = { args: V<unknown>[]; run: (core: LocalCore, a: unknown[]) => unknown };
type Args<A extends readonly V<unknown>[]> = { -readonly [K in keyof A]: A[K] extends V<infer T> ? T : never };

/** Binds a method's argument types to its validators, so a call can only receive what was validated. */
function def<const A extends readonly V<unknown>[]>(args: A, run: (core: LocalCore, a: Args<A>) => unknown): Method {
  return { args: [...args], run: run as Method['run'] };
}

const scopeId = oneOf('selection', 'piece', 'skim', 'read', 'paper');
const aiText = str(20_000);
const contextual = oneOf('explain', 'walkthrough', 'assumption', 'evidence', 'compare', 'question', 'limits');
/** A request to a model: what is asked, never where it goes or what else is sent with it. */
const AI_REQUESTS = {
  'pass1-highlights': obj({ kind: oneOf('pass1-highlights') }),
  'standard-highlights': obj({ kind: oneOf('standard-highlights') }),
  'pass1-background': obj({ kind: oneOf('pass1-background') }),
  'pass1-fivecs': obj({ kind: oneOf('pass1-fivecs') }),
  'pass1-plan': obj({ kind: oneOf('pass1-plan') }),
  'pass2-question': obj({ kind: oneOf('pass2-question'), pieceId: id }),
  'pass2-feedback': obj({ kind: oneOf('pass2-feedback'), pieceId: id, questionId: id, answer: aiText }),
  ask: obj({ kind: oneOf('ask'), pieceIds: arr(id, 5_000), question: str(5_000), after: optional(id) }),
  contextual: obj({ kind: oneOf('contextual'), action: contextual, pieceId: id, selection: str(50_000), at: optional(obj({ page: int(1, 100_000), start: int(0, 10_000_000), end: int(0, 10_000_000) })), region: optional(obj({ page: int(1, 100_000), rect: obj({ x: frac, y: frac, w: frac, h: frac }), picture: str(4_000_000) })) }),
  'summary-check': obj({ kind: oneOf('summary-check'), summary: aiText }),
  critical: obj({ kind: oneOf('critical') }),
  neighbour: obj({ kind: oneOf('neighbour'), otherId: id }),
  'rebuild-hint': obj({ kind: oneOf('rebuild-hint') }),
  'rebuild-compare': obj({ kind: oneOf('rebuild-compare') }),
  nuggets: obj({ kind: oneOf('nuggets') }),
  links: obj({ kind: oneOf('links') }),
  'open-problems': obj({ kind: oneOf('open-problems') }),
  handout: obj({ kind: oneOf('handout') }),
} satisfies { [K in AiRequest['kind']]?: V<Extract<AiRequest, { kind: K }>> };
const aiRequest: V<AiRequest> = (x, at) => {
  const what = typeof x === 'object' && x !== null ? (x as { kind?: unknown }).kind : undefined;
  if (typeof what !== 'string' || !Object.hasOwn(AI_REQUESTS, what)) throw new InvalidInput(`${at}.kind: expected a request this version can answer`);
  return AI_REQUESTS[what as keyof typeof AI_REQUESTS](x, at) as AiRequest;
};

const aiUse = optional(oneOf('lookup'));
const discoveryAsk = or(
  obj({ kind: oneOf('around'), workIds: arr(id, MOST_SEEDS), relations: arr(oneOf('reference', 'citing', 'shared-reference', 'same-author', 'recent'), 5) }),
  obj({ kind: oneOf('words'), words: str(1_000) }),
);

const METHODS: Record<string, Method> = {
  previewDiscovery: def([discoveryAsk], (c, [a]) => c.previewDiscovery(a)),
  startDiscovery: def([id], (c, [x]) => c.startDiscovery(x)),
  moreDiscovery: def([id, str(200)], (c, [x, k]) => c.moreDiscovery(x, k)),
  expandDiscovery: def([id, str(400), oneOf('reference', 'citing')], (c, [x, f, how]) => c.expandDiscovery(x, f, how)),
  confirmNamed: def([id], (c, [x]) => c.confirmNamed(x)),
  recentDiscovery: def([id, oneOf('author', 'venue'), str(50)], (c, [x, what, of]) => c.recentDiscovery(x, what, of)),
  seeDiscovery: def([id], (c, [x]) => c.seeDiscovery(x)),
  stopDiscovery: def([id], (c, [x]) => c.stopDiscovery(x)),
  closeDiscovery: def([id], (c, [x]) => c.closeDiscovery(x)),
  getCopy: def([id, str(400), id, str(1_000)], (c, [s, f, w, u]) => c.getCopy(s, f, w, u)),
  stopCopy: def([], (c) => c.stopCopy()),
  updateCheck: def([], (c) => c.updateCheck()),
  updateDownload: def([], (c) => c.updateDownload()),
  updateInstall: def([], (c) => c.updateInstall()),
  planDiscovered: def([id, arr(str(400), MOST_FOUND)], (c, [x, f]) => c.planDiscovered(x, f)),
  searchWeb: def([str(1_000), int(1, 100)], (c, [w, p]) => c.searchWeb(w, p)),
  stopWebSearch: def([], (c) => c.stopWebSearch()),
  setWebSearch: def([oneOf('none', 'brave', 'searxng'), str(500)], (c, [k, a]) => c.setWebSearch(k, a)),
  setWebSearchKey: def([nullable(str(2_000))], (c, [k]) => c.setWebSearchKey(k)),
  setDiscoveryKey: def([oneOf('openalex', 'semanticscholar'), nullable(str(2_000))], (c, [s, k]) => c.setDiscoveryKey(s, k)),
  setCrossrefMailto: def([str(500)], (c, [a]) => c.setCrossrefMailto(a)),
  discoveryBudget: def([], (c) => c.discoveryBudget()),
  prepareLookupAi: def([str(2_000), arr(id, MOST_SEEDS)], (c, [q, w]) => c.prepareLookupAi(q, w)),
  prepareAiQuestion: def([str(2_000)], (c, [q]) => c.prepareAiQuestion(q)),
  aiPlace: def([], (c) => c.aiPlace()),
  setAiProvider: def([obj({ kind: oneOf('none', 'local', 'lab', 'cloud'), endpoint: str(500), model: str(200), room: int(2_500, 2_000_000) }), aiUse], (c, [p, u]) => c.setAiProvider(p, u)),
  setAiKey: def([nullable(str(2_000)), aiUse], (c, [k, u]) => c.setAiKey(k, u)),
  checkAi: def([aiUse], (c, [u]) => c.checkAi(u)),
  findLocalModels: def([], (c) => c.findLocalModels()),
  aiMethod: def([], (c) => c.aiMethod()),
  aiMethodCopy: def([], (c) => c.aiMethodCopy()),
  setPaperAiRule: def([id, nullable(aiMode)], (c, [w, r]) => c.setPaperAiRule(w, r)),
  prepareAi: def([id, id, aiRequest, optional(scopeId), optional(bool)], async (c, [w, v, r, s, n]) => { await c.textForAi(w, v); return c.prepareAi(w, v, r, s, n); }),
  readerContext: def([id, nullable(id)], (c, [w, v]) => c.readerContext(w, v)),
  sendAi: def([id, bool], (c, [x, yes]) => c.sendAi(x, yes)),
  cancelAi: def([id], (c, [x]) => c.cancelAi(x)),
  decideFragment: def([id, nullable(oneOf('accepted', 'rejected', 'edited')), optional(aiText)], (c, [x, d, t]) => c.decideFragment(x, d, t)),
  setFragmentChecked: def([id, bool], (c, [x, on]) => c.setFragmentChecked(x, on)),
  removeFragments: def([arr(id, 5_000)], (c, [x]) => c.removeFragments(x)),
  getSnapshot: def([], (c) => c.getSnapshot()),
  updateSettings: def([settingsPatch], (c, [p]) => c.updateSettings(p)),
  setDisplayName: def([str(80)], (c, [n]) => c.setDisplayName(n)),
  completeOnboarding: def([oneOf('local', 'join', 'create', 'zotero', 'microsoft', 'server')], (c, [x]) => c.completeOnboarding(x)),
  dismissNotice: def([id], (c, [x]) => c.dismissNotice(x)),
  createProject: def([obj({ workspaceId: id, name: str(200), description: str(5000), visibility, parentProjectId: optional(nullable(id)) })], (c, [x]) => c.createProject(x)),
  updateProject: def([id, obj({ name: str(200), description: str(5000), goal: str(5000), visibility, selectedMemberIds: arr(id, 1000), aiPolicy: aiMode, onlineOnly: bool, searches: oneOf('on', 'off') }, { partial: true })], (c, [p, x]) => c.updateProject(p, x)),
  createCollection: def([id, nullable(id), str(200)], (c, [p, parent, n]) => c.createCollection(p, parent, n)),
  renameCollection: def([id, str(200)], (c, [x, n]) => c.renameCollection(x, n)),
  moveCollection: def([id, nullable(id)], (c, [x, parent]) => c.moveCollection(x, parent)),
  deleteCollection: def([id], (c, [x]) => c.deleteCollection(x)),
  deleteProject: def([id], (c, [x]) => c.deleteProject(x)),
  // The core checks the filter again (checkSavedSearch): this only keeps the shape and the sizes.
  saveSearch: def([obj({ name: str(200), filter: obj({
    text: str(300), yearFrom: nullable(int(0, 3000)), yearTo: nullable(int(0, 3000)), venue: str(300), author: str(300), tagId: or(oneOf(''), id),
    status: or(oneOf(''), readingStatus), file: oneOf('', 'available', 'none'), importedFrom: oneOf('', ...PAPER_SOURCES), projectId: or(oneOf(''), id),
  }) })], (c, [x]) => c.saveSearch(x)),
  deleteSavedSearch: def([id], (c, [x]) => c.deleteSavedSearch(x)),
  addToProject: def([arr(id, 10_000), id, nullable(id)], (c, [w, p, col]) => c.addToProject(w, p, col)),
  removeFromCollection: def([arr(id, 10_000), id, optional(nullable(id))], (c, [w, p, f]) => c.removeFromCollection(w, p, f ?? null)),
  setTags: def([arr(id, 10_000), arr(str(100), 100)], (c, [w, t]) => c.setTags(w, t)),
  removeTag: def([arr(id, 10_000), id], (c, [w, t]) => c.removeTag(w, t)),
  renameTag: def([id, str(100)], (c, [t, n]) => c.renameTag(t, n)),
  deleteTag: def([id], (c, [t]) => c.deleteTag(t)),
  setPublicationStatus: def([arr(id, 10_000), nullable(DETAILS.status)], (c, [w, s]) => c.setPublicationStatus(w, s)),
  setReadingStatus: def([arr(id, 10_000), readingStatus], (c, [w, s]) => c.setReadingStatus(w, s)),
  updateWork: def([id, workPatch], (c, [w, p]) => c.updateWork(w, p)),
  saveDetails: def([arr(obj({ workId: id, patch: workPatch }), 1000)], (c, [x]) => c.saveDetails(x)),
  readDetails: def([id], (c, [w]) => c.readDetails(w)),
  readDetailsAgain: def([arr(id, 10_000)], (c, [w]) => c.readDetailsAgain(w)),
  takeOffPdf: def([id], (c, [v]) => c.takeOffPdf(v)),
  persistProposedKeys: def([record(id, str(200), 10_000)], (c, [k]) => c.persistProposedKeys(k)),
  settleSharedKey: def([str(300), nullable(id)], (c, [k, w]) => c.settleSharedKey(k, w)),
  mergeDuplicates: def([id, id, optional(mergeChoices)], (c, [a, b, x]) => c.mergeDuplicates(a, b, x)),
  trashWorks: def([arr(id, 10_000)], (c, [w]) => c.trashWorks(w)),
  trashedWorks: def([], (c) => c.trashedWorks()),
  restoreFromTrash: def([id], (c, [w]) => c.restoreFromTrash(w)),
  restoreWorks: def([arr(id, 100_000)], (c, [w]) => c.restoreWorks(w)),
  previewErasure: def([arr(id, 100_000)], (c, [w]) => c.previewErasure(w)),
  previewTrashPeriod: def([int(1, 3650)], (c, [d]) => c.previewTrashPeriod(d)),
  eraseWorks: def([arr(id, 100_000)], (c, [w]) => c.eraseWorks(w)),
  retryExtraction: def([id], (c, [v]) => c.retryExtraction(v)),
  importPdf: def([bytes(MAX_PDF), str(300), destination], (c, [b, n, d]) => c.importPdf(b, n, d)),
  importBegin: def([str(300), int(1, MAX_PDF), destination], (c, [n, s, d]) => c.importBegin(n, s, d)),
  importChunk: def([id, bytes(16 * 1024 * 1024)], (c, [u, b]) => c.importChunk(u, b)),
  importEnd: def([id], (c, [u]) => c.importEnd(u)),
  /** A PDF added as a new version of a paper (REQ-LIB-08), sent with importChunk and finished with importEnd. */
  versionBegin: def([id, str(300), int(1, MAX_PDF)], (c, [w, n, s]) => c.versionBegin(w, n, s)),
  importAbort: def([id], (c, [u]) => c.importAbort(u)),
  planReferences: def([str(300), bytes(MAX_REFERENCE_FILE)], (c, [n, b]) => c.planReferences(n, b)),
  lookupIdentifier: def([str(500)], (c, [s]) => c.lookupIdentifier(s)),
  previewCompletion: def([arr(id, 10_000), bool], (c, [w, t]) => c.previewCompletion(w, t)),
  startCompletion: def([id, arr(id, 10_000)], (c, [p, w]) => c.startCompletion(p, w)),
  completion: def([], (c) => c.completion()),
  stopCompletion: def([], (c) => c.stopCompletion()),
  forgetCompletion: def([arr(id, 10_000)], (c, [w]) => c.forgetCompletion(w)),
  zoteroLibraries: def([], (c) => c.zoteroLibraries()),
  planZotero: def([obj({ library: str(200), collectionKeys: nullable(arr(str(50), 100_000)) })], (c, [x]) => c.planZotero(x)),
  applyZotero: def(
    [
      id, arr(obj({ itemKey: str(50), action: oneOf('import', 'skip', 'merge', 'restore'), mergeInto: optional(id) }), 1_000_000),
      obj({
        tags: bool, ownTags: optional(bool), notes: bool, files: optional(nullable(zoteroAllowed)), supplements: optional(bool), marks: optional(bool),
        destination: obj({ projectId: nullable(id), collectionId: nullable(id), newProject: optional(str(200)) }),
      }),
    ],
    (c, [p, d, o]) => c.applyZotero(p, d, o),
  ),
  compareZotero: def([id, zoteroAllowed], (c, [p, a]) => c.compareZotero(p, a)),
  zoteroProgress: def([], (c) => c.zoteroProgress()),
  zoteroCheck: def([], (c) => c.zoteroCheck()),
  networkLog: def([], (c) => c.networkLog()),
  zoteroReadProgress: def([], (c) => c.zoteroReadProgress()),
  stopZoteroRead: def([], (c) => c.stopZoteroRead()),
  zoteroMeasure: def([obj({ library: str(200), collectionKeys: nullable(arr(str(50), 100_000)) })], (c, [x]) => c.zoteroMeasure(x)),
  stopZotero: def([], (c) => c.stopZotero()),
  zoteroReports: def([], (c) => c.zoteroReports()),
  zoteroReport: def([id], (c, [r]) => c.zoteroReport(r)),
  ownAnnotations: def([arr(id, 50)], (c, [w]) => c.ownAnnotations(w)),
  paperNotes: def([id], (c, [w]) => c.paperNotes(w)),
  writtenRecords: def([nullable(arr(id, 100_000))], (c, [w]) => c.writtenRecords(w)),
  paperSources: def([id], (c, [w]) => c.paperSources(w)),
  applyReferences: def([id, arr(obj({ index: int(0, 10_000_000), action: oneOf('import', 'skip', 'merge'), mergeInto: optional(id) }), 1_000_000), destination], (c, [p, d, dest]) => c.applyReferences(p, d, dest)),
  readVersion: def([id], (c, [v]) => c.readVersion(v)),
  search: def([str(500), int(1, 200)], (c, [q, n]) => c.search(q, n)),
  searchIds: def([str(500), int(1, 200)], (c, [q, n]) => c.searchIds(q, n)),
  searchSnippets: def([str(500), arr(id, 60)], (c, [q, w]) => c.searchSnippets(q, w)),
  setMode: def([id, readingMode], (c, [w, m]) => c.setMode(w, m)),
  setPieceState: def([id, id, pieceState], (c, [w, p, s]) => c.setPieceState(w, p, s)),
  setShowAiHighlights: def([id, bool], (c, [w, s]) => c.setShowAiHighlights(w, s)),
  updatePass1: def([id, pass1Patch], (c, [w, p]) => c.updatePass1(w, p)),
  updatePass3: def([id, obj({ rebuild: str(50_000), rebuildFinished: bool, own: obj({ leftOut: aiText, added: aiText, notChallenged: aiText }, { partial: true }) }, { partial: true })], (c, [w, p]) => c.updatePass3(w, p)),
  setLastPiece: def([id, id], (c, [w, p]) => c.setLastPiece(w, p)),
  addAnnotation: def([obj({ workId: id, anchor: or(textAnchor, regionAnchor), category, body: str(20_000), audience, own: optional(ownKind), part: optional(markPart), colour: optional(colour), underline: optional(bool), proposal: optional(id) })], (c, [x]) => c.addAnnotation(x as NewMark)),
  updateAnnotation: def([id, obj({ body: str(20_000), category, audience, own: nullable(ownKind), part: nullable(markPart), colour: nullable(colour), underline: bool }, { partial: true }), optional(str(30_000))], (c, [a, p, e]) => c.updateAnnotation(a, p as MarkPatch, e ?? undefined)),
  restoreAnnotation: def([id, optional(str(30_000))], (c, [a, e]) => c.restoreAnnotation(a, e ?? undefined)),
  deleteAnnotation: def([id, optional(obj({ expect: str(30_000), takenBack: bool }, { partial: true }))], (c, [a, o]) => c.deleteAnnotation(a, o ?? {})),
  deletedMarks: def([id], (c, [w]) => c.deletedMarks(w)),
  confirmAnnotationPlace: def([id, obj({ versionId: id, page: int(1, 100_000), start: int(0, 10_000_000), end: int(1, 10_000_000) })], (c, [a, p]) => c.confirmAnnotationPlace(a, p)),
  withdrawAnnotationPlace: def([id, id], (c, [a, v]) => c.withdrawAnnotationPlace(a, v)),
  saveWikiPage: def([obj({ id: optional(id), title: str(300), body: str(1_000_000), tags: arr(str(100), 100), parentId: nullable(id), audience, workspaceId: id, was: optional(str(1_000_000)), goesOn: optional(bool), about: optional(obj({ kind: oneOf('paper', 'project'), id })) })], (c, [x]) => c.saveWikiPage(x)),
  generatedPage: def([obj({ kind: oneOf('paper', 'project'), id })], (c, [x]) => c.generatedPage(x)),
  changeWikiPage: def([id, obj({ body: str(1_000_000), was: str(1_000_000), goesOn: bool, parentId: nullable(id), addTag: str(100), removeTag: str(100) }, { partial: true })], (c, [p, x]) => c.changeWikiPage(p, x)),
  restoreWikiPage: def([id], (c, [p]) => c.restoreWikiPage(p)),
  eraseWikiPage: def([id], (c, [p]) => c.eraseWikiPage(p)),
  renameWikiPage: def([id, str(300)], (c, [p, t]) => c.renameWikiPage(p, t)),
  readWikiRevision: def([id, int(0, 1000)], (c, [p, i]) => c.readWikiRevision(p, i)),
  readTextMap: def([id], (c, [v]) => c.readTextMap(v)),
  triage: def([arr(id, 20_000)], (c, [w]) => c.triage(w)),
  surveyLibrary: def([arr(id, 1_000)], (c, [w]) => c.surveyLibrary(w)),
  paperLinks: def([arr(id, 20_000), oneOf(...SIMILAR)], (c, [w, s]) => c.paperLinks(w, s)),
  focusWorks: def([arr(id, 50)], (c, [w]) => c.focusWorks(w)),
  deleteWikiPage: def([id], (c, [p]) => c.deleteWikiPage(p)),
  saveIdea: def([ideaInput], (c, [x]) => c.saveIdea(x as never)),
  prepareIdeaAi: def([id], (c, [i]) => c.prepareIdeaAi(i)),
  takeIdeaPoint: def([id, str(2000)], (c, [i, s]) => c.takeIdeaPoint(i, s)),
  removeIdeaComparison: def([id], (c, [i]) => c.removeIdeaComparison(i)),
  linkIdea: def([id, obj({ papers: obj({ add: arr(id, 100), remove: arr(id, 1000) }, { partial: true }), nuggets: obj({ add: arr(id, 1000), remove: arr(id, 1000) }, { partial: true }) }, { partial: true })], (c, [i, x]) => c.linkIdea(i, x)),
  deleteIdea: def([id], (c, [i]) => c.deleteIdea(i)),
  saveTable: def([obj({ title: str(300), projectId: nullable(id), workIds: arr(id, 100), columns: arr(obj({ id, label: str(100) }), 20) })], (c, [t]) => c.saveTable(t)),
  changeTable: def([id, tableChange], (c, [t, x]) => c.changeTable(t, x)),
  // The core knows how long a cell may be: one that a merge made longer can still be shortened.
  saveTableCell: def([id, id, id, obj({ text: str(1_000_000), add: id, remove: id }, { partial: true })], (c, [t, w, col, x]) => c.saveTableCell(t, w, col, x)),
  remarks: def([arr(id, 2 * TABLE.papers)], (c, [w]) => c.remarks(w)),
  deleteTable: def([id], (c, [t]) => c.deleteTable(t)),
  setIdeaStatus: def([id, ideaStatus], (c, [i, s]) => c.setIdeaStatus(i, s)),
  setIdeaField: def([id, ideaField, str(20_000)], (c, [i, f, v]) => c.setIdeaField(i, f, v)),
  saveProblem: def([obj({ id: id, title: str(300), whyItMatters: str(20_000), nuggetId: nullable(id), workId: nullable(id), projectId: nullable(id), status: oneOf('open', 'promoted', 'dropped'), ownerId: id }, { partial: true })], (c, [p]) => c.saveProblem(p as never)),
  promoteProblem: def([id], (c, [p]) => c.promoteProblem(p)),
  removeProblem: def([id], (c, [p]) => c.removeProblem(p)),
  saveNugget: def([obj({ workId: id, kind: nuggetKind, text: str(20_000), quote: str(5000), pieceId: id, checked: bool, versionId: optional(id), at: optional(obj({ page: int(1, 100_000), start: int(0, 10_000_000), end: int(0, 10_000_000) })) })], (c, [n]) => c.saveNugget(n)),
  updateNugget: def([id, obj({ text: str(20_000), kind: nuggetKind }, { partial: true })], (c, [n, p]) => c.updateNugget(n, p)),
  removeNugget: def([id], (c, [n]) => c.removeNugget(n)),
  saveLink: def([obj({ id: optional(id), nuggetId: nullable(id), target: obj({ kind: oneOf('project', 'work'), id }), relation: oneOf('fits', 'changes', 'agrees', 'extends', 'contradicts'), there: str(5000), remark: str(5000) })], (c, [l]) => c.saveLink(l)),
  compareWith: def([obj({ workId: id, versionId: nullable(id), otherId: id, relation: oneOf('agrees', 'extends', 'contradicts'), here: str(5000), there: str(5000), remark: str(5000) })], (c, [x]) => c.compareWith(x)),
  changeRelation: def([id, oneOf('fits', 'changes', 'agrees', 'extends', 'contradicts')], (c, [l, r]) => c.changeRelation(l, r)),
  removeLink: def([id], (c, [l]) => c.removeLink(l)),
  runBackup: def([], (c) => c.runBackup().then((r) => ({ files: r.files }))),
  addExample: def([], (c) => c.addExample()),
  removeExample: def([], (c) => c.removeExample()),
  listBackups: def([], (c) => c.listBackups()),
  restoreBackup: def([backupName], (c, [n]) => c.restoreBackup(n)),
  setOneDrive: def([obj({ clientId: str(100), tenant: str(100), onedriveBackup: bool, keep: int(1, 100) }, { partial: true })], (c, [p]) => c.setOneDrive(p)),
  connectOneDrive: def([], (c) => c.connectOneDrive()),
  disconnectOneDrive: def([], (c) => c.disconnectOneDrive()),
  stopOneDrive: def([], (c) => c.stopOneDrive()),
  backupKey: def([], (c) => c.backupKey()),
  backupKeyKept: def([], (c) => c.backupKeyKept()),
  useBackupKey: def([str(10_000)], (c, [t]) => c.useBackupKey(t)),
  // The folder is chosen in the system's dialog; no call names a path.
  chooseBackupFolder: def([], (c) => c.chooseBackupFolder()),
  forgetBackupFolder: def([], (c) => c.forgetBackupFolder()),
  setBackupFolder: def([obj({ auto: bool, keep: int(1, 100) }, { partial: true })], (c, [p]) => c.setBackupFolder(p)),
  stopBackupFolder: def([], (c) => c.stopBackupFolder()),
  copyToBackupFolder: def([], (c) => c.copyToBackupFolder()),
  backupFolderCopies: def([], (c) => c.backupFolderCopies()),
  fetchFromBackupFolder: def([str(300)], (c, [i]) => c.fetchFromBackupFolder(i)),
  removeFromBackupFolder: def([str(300)], (c, [i]) => c.removeFromBackupFolder(i)),
  copyToOneDrive: def([], (c) => c.copyToOneDrive()),
  oneDriveCopies: def([], (c) => c.oneDriveCopies()),
  fetchFromOneDrive: def([str(300)], (c, [i]) => c.fetchFromOneDrive(i)),
  removeFromOneDrive: def([str(300)], (c, [i]) => c.removeFromOneDrive(i)),
  // Groups (V02_PLAN increment 9). An invitation holds a secret: it is passed on and never logged.
  groupList: def([], (c) => c.groupList()),
  groupLook: def([str(2_000)], (c, [i]) => c.groupLook(i)),
  groupProviders: def([str(300)], (c, [o]) => c.groupProviders(o)),
  groupCheckServer: def([str(300)], (c, [o]) => c.groupCheckServer(o)),
  groupJoin: def([str(2_000), str(500)], (c, [i, p]) => c.groupJoin(i, p)),
  groupJoinWithKey: def([str(2_000), str(60)], (c, [i, n]) => c.groupJoinWithKey(i, n)),
  groupCheckCode: def([id], (c, [w]) => c.groupCheckCode(w)),
  groupWays: def([str(300)], (c, [o]) => c.groupWays(o)),
  groupRecover: def([str(300), str(200), str(60)], (c, [o, k, n]) => c.groupRecover(o, k, n)),
  serverPrepared: def([], (c) => c.serverPrepared()),
  serverPrepare: def([obj({ kind: oneOf('cloudflare', 'self-hosted'), name: str(41), storageGb: int(1, 10_000), origin: optional(str(300)) })], (c, [o]) => c.serverPrepare(o)),
  serverUpgrade: def([], (c) => c.serverUpgrade()),
  serverFinish: def([str(64), str(300), str(200), str(60)], (c, [i, o, g, n]) => c.serverFinish(i, o, g, n)),
  serverForget: def([str(64)], (c, [i]) => c.serverForget(i)),
  // With this computer's key: the creator's code from the wizard, and the name the group will see (ADR 0052 §3).
  groupCreate: def([str(300), str(200), str(500), optional(obj({ creatorCode: optional(str(200)), personName: optional(str(60)) }))], (c, [o, n, p, k]) => c.groupCreate(o, n, p, k)),
  groupSignInAgain: def([str(300), str(500)], (c, [o, p]) => c.groupSignInAgain(o, p)),
  groupAttach: def([str(300), str(500)], (c, [o, p]) => c.groupAttach(o, p)),
  groupSignOut: def([str(300)], (c, [o]) => c.groupSignOut(o)),
  groupComputers: def([str(300)], (c, [o]) => c.groupComputers(o)),
  groupRemoveComputer: def([str(300), id, str(500)], (c, [o, d, p]) => c.groupRemoveComputer(o, d, p)),
  groupRemove: def([id, optional(bool)], (c, [w, f]) => c.groupRemove(w, f === true)),
  // Groups in a shared folder (D-182): the folder itself is chosen in the main process's dialog, never named here.
  folderGroupCreate: def([str(200), str(200)], (c, [g, p]) => c.folderGroupCreate(g, p)),
  folderGroupJoin: def([str(20_000), str(200)], (c, [code, n]) => c.folderGroupJoin(code, n)),
  folderGroupRecover: def([str(200), str(200)], (c, [code, n]) => c.folderGroupRecover(code, n)),
  folderGroupCutLost: def([id, str(200), optional(bool), optional(nullable(arr(str(128), 50))), optional(bool)], (c, [w, code, now, devices, readNow]) => c.folderGroupCutLost(w, code, now === true, devices ?? undefined, readNow === true)),
  folderGroupLostComputers: def([id, optional(arr(str(128), 50))], (c, [w, devices]) => c.folderGroupLostComputers(w, devices ?? undefined)),
  folderGroupInvite: def([id, oneOf('member', 'reader')], (c, [w, r]) => c.folderGroupInvite(w, r)),
  folderGroupInviteDevice: def([id], (c, [w]) => c.folderGroupInviteDevice(w)),
  folderGroupRequests: def([id], (c, [w]) => c.folderGroupRequests(w)),
  folderGroupApprove: def([id, str(200), str(100)], (c, [w, r, code]) => c.folderGroupApprove(w, r, code)),
  folderGroupPeople: def([id], (c, [w]) => c.folderGroupPeople(w)),
  folderGroupRemovePerson: def([id, str(200), optional(bool), optional(bool)], (c, [w, k, now, readNow]) => c.folderGroupRemovePerson(w, k, now === true, readNow === true)),
  folderGroupRemoveComputer: def([id, str(200), optional(bool), optional(bool)], (c, [w, d, now, readNow]) => c.folderGroupRemoveComputer(w, d, now === true, readNow === true)),
  folderGroupSetRole: def([id, str(200), oneOf('member', 'reader'), optional(bool), optional(bool)], (c, [w, k, r, now, readNow]) => c.folderGroupSetRole(w, k, r, now === true, readNow === true)),
  folderGroupSetAdmin: def([id, str(200), bool, optional(bool)], (c, [w, k, admin, readNow]) => c.folderGroupSetAdmin(w, k, admin, readNow === true)),
  folderGroupCreateProject: def([id, str(300)], (c, [w, n]) => c.folderGroupCreateProject(w, n)),
  folderGroupSetInternalReading: def([id, id, bool], (c, [w, p, on]) => c.folderGroupSetInternalReading(w, p, on)),
  folderGroupRestrictProject: def([id, str(300), arr(str(200), 500)], (c, [w, n, keys]) => c.folderGroupRestrictProject(w, n, keys)),
  folderGroupRestricted: def([id], (c, [w]) => c.folderGroupRestricted(w)),
  folderGroupProjectMember: def([id, str(200), str(200), bool, optional(bool), optional(bool)], (c, [w, p, k, m, now, readNow]) => c.folderGroupProjectMember(w, p, k, m, now === true, readNow === true)),
  groupKeysUnreadable: def([], (c) => c.groupKeysUnreadable()),
  groupStartKeysAgain: def([], (c) => c.groupStartKeysAgain()),
  groupCancelSignIn: def([], (c) => c.groupCancelSignIn()),
  groupExchange: def([], (c) => c.groupExchange()),
  groupSetSchedule: def([obj({ frequency: oneOf('automatic', 'scheduled', 'manual'), minutes: int(5, 1440) })], (c, [s]) => c.groupSetSchedule(s)),
  groupIssues: def([id], (c, [w]) => c.groupIssues(w)),
  groupAdmin: def([id], (c, [w]) => c.groupAdmin(w)),
  groupAdminChange: def([id, groupAdminChange], (c, [w, x]) => c.groupAdminChange(w, x)),
  groupInvite: def([id, obj({ role, days: int(1, 7), email: nullable(str(320)) })], (c, [w, o]) => c.groupInvite(w, o)),
  groupVersions: def([id, id, bool], (c, [w, x, ask]) => c.groupVersions(w, x, ask)),
  groupShareVersion: def([id, id, shareFile], (c, [w, v, o]) => c.groupShareVersion(w, v, o)),
  groupLetPaperGo: def([id], (c, [p]) => c.groupLetPaperGo(p)),
  groupRead: def([id, id, id], (c, [w, x, v]) => c.groupRead(w, x, v)),
  groupText: def([id, id, id], (c, [w, x, v]) => c.groupText(w, x, v)),
  groupOpenVersion: def([id, id, id], (c, [w, x, v]) => c.groupOpenVersion(w, x, v)),
  groupSaveVersion: def([id, id, id], (c, [w, x, v]) => c.groupSaveVersion(w, x, v)),
  groupWithdrawGrant: def([id, id], (c, [w, g]) => c.groupWithdrawGrant(w, g)),
  groupCancelTransfer: def([id], (c, [t]) => c.groupCancelTransfer(t)),
  groupDecide: def([id, groupDecision], (c, [w, d]) => c.groupDecide(w, d)),
  groupLibrary: def([id], (c, [w]) => c.groupLibrary(w)),
  groupLinks: def([id, bool], (c, [w, s]) => c.groupLinks(w, s)),
  groupAddPapers: def([id, arr(id, ADD_MAX), id, nullable(id)], (c, [w, papers, p, f]) => c.groupAddPapers(w, papers, p, f)),
  groupCopyToLibrary: def([id, arr(id, ADD_MAX)], (c, [w, papers]) => c.groupCopyToLibrary(w, papers)),
  groupShared: def([id, sharedScope], (c, [w, s]) => c.groupShared(w, s)),
  groupKeep: def([id, keepScope, nullable(oneOf('excluded', 'metadata', 'online-only', 'on-demand', 'offline'))], (c, [w, s, k]) => c.groupKeep(w, s, k)),
  groupKeepDefaults: def([obj({ all: oneOf('metadata', 'online-only', 'on-demand', 'offline'), pdfs: bool, supplements: bool, words: bool })], (c, [d]) => c.groupKeepDefaults(d)),
  groupDropCopies: def([id], (c, [w]) => c.groupDropCopies(w)),
  groupBorrow: def([id, sharedScope], (c, [w, s]) => c.groupBorrow(w, s)),
  groupGiveBack: def([id, sharedScope], (c, [w, s]) => c.groupGiveBack(w, s)),
  groupAudit: def([id, nullable(id), nullable(int(1, Number.MAX_SAFE_INTEGER))], (c, [w, p, b]) => c.groupAudit(w, p, b)),
  groupOverview: def([id], (c, [w]) => c.groupOverview(w)),
  groupSharedChange: def([id, sharedChange], (c, [w, x]) => c.groupSharedChange(w, x)),
  groupChange: def([id, groupChange], (c, [w, x]) => c.groupChange(w, x)),
  servingState: def([], (c) => c.servingState()),
  setServing: def([bool], (c, [on]) => c.setServing(on)),
  serveAgain: def([], (c) => c.serveAgain()),
  servedLog: def([], (c) => c.servedLog()),
  extensionBytes: def([], (c) => c.extensionBytes()),
  aiGrants: def([], (c) => c.aiGrants()),
  shareWithAi: def([obj({ target: oneOf('paper', 'project', 'folder'), ids: arr(id, 5_000), parts: arr(oneOf(...GRANT_PARTS), GRANT_PARTS.length), until: oneOf('revoked', 'session'), confirm: arr(obj({ id, status: oneOf('published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown') }), 5_000), turnAiOn: optional(bool) })], (c, [x]) => c.shareWithAi(x as ShareWithAi)),
  revokeAiGrant: def([nullable(id)], (c, [g]) => c.revokeAiGrant(g)),
  whyServedFor: def([id], (c, [w]) => c.whyServedFor(w)),
  readableByAi: def([], (c) => c.readableByAi()),
  testServingNow: def([optional(nullable(str(300)))], (c, [q]) => c.testServingNow(q ?? null)),
  aiClientSetup: def([], (c) => c.aiClientSetup()),
  getUiPrefs: def([], (c) => c.getUiPrefs()),
  setUiPrefs: def([record(uiPrefKey, nullable(str(UI_PREF_MAX)), 100)], (c, [p]) => c.setUiPrefs(p)),
};

export const RPC_METHODS = Object.keys(METHODS);

function errorOf(e: unknown): { code: RpcErrorCode; message: string; about?: string } {
  if (e instanceof UnavailableError) return { code: 'unavailable', message: e.message };
  if (e instanceof RefusedError) return { code: 'refused', message: e.message, ...(e.about ? { about: e.about } : {}), ...(e.reason ? { reason: e.reason } : {}) };
  if (e instanceof InvalidInput) return { code: 'invalid', message: e.message };
  // Internal errors are reported without stack or paths; details stay in the core's log.
  // Not every operation is a single transaction (backups, files), so nothing is promised about what was saved (review M1-02).
  return { code: 'internal', message: 'Something went wrong inside ResearchBase while doing this. The details were written to its log.' };
}

/**
 * Validates and runs one call. Unknown methods, wrong argument counts and invalid values are refused before any
 * command runs; only the core's own refusals and the generic internal error reach the interface.
 */
export async function dispatch(core: LocalCore, msg: unknown, log: (e: unknown) => void = () => {}): Promise<RpcResult | null> {
  if (typeof msg !== 'object' || msg === null || (msg as RpcCall).t !== 'call' || !Number.isSafeInteger((msg as RpcCall).id)) return null;
  const call = msg as RpcCall;
  const m = Object.prototype.hasOwnProperty.call(METHODS, call.method) ? METHODS[call.method] : undefined;
  if (!m) return { t: 'result', id: call.id, ok: false, error: { code: 'unknown-method', message: `Unknown method ${String(call.method).slice(0, 60)}` } };
  try {
    if (!Array.isArray(call.args) || call.args.length > m.args.length) throw new InvalidInput(`${call.method}: expected ${m.args.length} arguments`);
    const args = m.args.map((v, i) => v(call.args[i], `${call.method}[${i}]`));
    const value = await m.run(core, args);
    return { t: 'result', id: call.id, ok: true, value: value === undefined ? null : value };
  } catch (e) {
    const error = errorOf(e);
    if (error.code === 'internal') log(e);
    return { t: 'result', id: call.id, ok: false, error };
  }
}
