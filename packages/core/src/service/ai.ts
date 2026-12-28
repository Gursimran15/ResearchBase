import { randomBytes } from 'node:crypto';
import { itemsOf, readAnswer, type Draft } from '@researchbase/domain/ai/answer';
import type { Method } from '@researchbase/domain/ai/method';
import { digest, gapsOf, NOTHING_GIVEN, takesMore, type Given, type GivenTarget } from '@researchbase/domain/ai/pass3';
import { pieceName, piecesOf, piecesOnPage, readingPieces, textOfPiece, type ReadingPiece, type Span } from '@researchbase/domain/ai/pieces';
import { maySend, placeOf, strictest, type AiPlace } from '@researchbase/domain/ai/privacy';
import { QuoteFinder } from '@researchbase/domain/ai/quotes';
import { answerable, buildRequest, rungFor, scopesFor, usesContext, type ScopeId } from '@researchbase/domain/ai/request';
import type { AiCheck, AiCheckStep, AiPreview, AiProviderSettings, AiRequest, AiResult, LocalModelServer } from '@researchbase/domain/client';
import { earlierText, threadOf, threadsOf } from '@researchbase/domain/ai/thread';
import { contextText, type RelatedPaper } from '@researchbase/domain/library/related';
import type { PageTextMap } from '@researchbase/domain/pdftext';
import { buildNovelty, ideaText, readNovelty, type NoveltyPaper } from '@researchbase/domain/ideas/novelty';
import { aiRequestAllowed, aiVisible, type AiContext } from '@researchbase/domain/policy/aiVisibility';
import type { AiFragment, AiPrivacyMode, Id, Idea, IdeaComparison, Nugget, NuggetLink, OpenProblem, ReaderState } from '@researchbase/domain/types';
import { ModelError, OpenAiCompatible, type ModelProvider } from '../adapters/openAiCompatible';
import { ClaudeMessages, isClaudeApi } from '../adapters/claudeMessages';
import { uuidv7 } from '../ids';
import { buildAgentQuestion, QUESTION, readNamed, sameTitle, type Named } from '@researchbase/domain/discovery/agent';
import { aiAddress, aiRoute, type AiAddress } from '../net/aiRoute';
import type { Gateway, NetPolicy, Route, RouteSpec } from '../net/gateway';
import { plainPng, testPicture } from './picture';
import type { SecretStore } from './serverSession';

/** A rule that applies to a paper. `awaits`: it is there only until a person says what the paper is (U-24). */
export interface Rule { context: string; mode: AiPrivacyMode; because: string; awaits?: true }

/** What the service needs of the core. */
export interface AiHost {
  /** The reader's own setting; `disabled` also while AI is turned off. */
  mode(): AiPrivacyMode;
  /** The model in use; for a lookup the agent chosen for it. */
  provider(use?: 'lookup'): AiProviderSettings;
  /** Keeps what an agent named as a search of its own, none of it a paper yet. */
  named(names: Named[]): Id;
  /** Why a paper is not used for searches outside the library, whoever does them; null where it may be. */
  keptHere(workId: Id): string | null;
  /** A paper too new for a model to have learnt it, from a scholarly service; null where none could be asked. */
  newest(): Promise<{ arxiv: string; title: string } | null>;
  /** The paper's title, and every rule that applies to it: its own, and those of its projects. Of a project, its own. */
  paper(workId: Id): { title: string; year: number | null; doi?: string; arxiv?: string; rules: Rule[] };
  text(workId: Id, versionId: Id): PageTextMap | null;
  /** Why a version may not be used any more; null while it may. */
  gone(workId: Id, versionId: Id): string | null;
  /** Asks whoever else decides about the paper for their rule now; false when they could not be asked. Does not throw. */
  ask(workId: Id): Promise<boolean>;
  reader(workId: Id): ReaderState;
  /** What the reader wrote about other papers of their own library that have to do with this one. */
  related(workId: Id, versionId: Id): RelatedPaper[];
  /** What the reader kept of this paper in Pass 3, each with what it rests on, and the projects of their own a nugget can be linked to. */
  knows(workId: Id): { nuggets: (Nugget & { about: Id[] })[]; links: NuggetLink[]; problems: (OpenProblem & { about: Id[] })[]; projects: GivenTarget[] };
  /** Another paper of the reader's own library, with its newest text that is here; null where it is none. */
  neighbour(workId: Id): { title: string; abstract: string; text: { versionId: Id; map: PageTextMap } | null } | null;
  /** The other papers and projects whose rules hold for a text of the reader about this paper. */
  restsOn(workId: Id, text: string): Id[];
  fragments(workId: Id): readonly AiFragment[];
  keep(fragments: AiFragment[]): void;
  /** An idea with what the reader has of its linked papers; null when it is not there. */
  idea(ideaId: Id): GivenIdea | null;
  keepComparison(c: Omit<IdeaComparison, 'id'>): void;
  method(): Method;
  gateway(routes: Partial<Record<Route, RouteSpec>>, policy: (context: string) => NetPolicy | null): Gateway;
  secrets: SecretStore;
  readerId: Id;
  now(): string;
}

/** What an idea is compared with. Every text with the papers and projects whose rules hold for it. */
export interface GivenIdea {
  idea: Idea;
  about: Id[];
  /** Read only when it is asked for: an abstract may have to be looked up in the paper's text. */
  papers(): { workId: Id; title: string; year: number | null; texts: { text: string; about: Id[] }[] }[];
}

interface Going {
  /** Exactly what will be sent, and what was shown. */
  body: Uint8Array;
  /** The other papers whose notes it holds, or an earlier answer in it was made with, and projects it describes: their rules hold too. */
  about: Id[];
  base: string;
  model: string;
  place: AiPlace;
  chars: number;
  /** What the answer does not rest on because it did not fit. */
  missing: string;
  at: number;
  /** Asked of the agent for lookups: about papers only as far as the reader added some, which are in `about`. */
  use?: 'lookup';
}
/** A comparison of an idea: about no single paper, so every paper in it is in `about`. */
interface PreparedIdea extends Going {
  ideaId: Id;
  /** The idea's project, and papers whose words stand in it. */
  ideaAbout: Id[];
  papers: NoveltyPaper[];
  of: string;
}
interface Prepared extends Going {
  workId: Id;
  versionId: Id;
  request: AiRequest;
  pieceIds: Id[];
  sent: Span[];
  /** The conversation a question belongs to; its own where it begins one. */
  thread?: string;
  sentences?: string[];
  rung?: { id: string; idx: number };
  given?: Given;
  other?: Other;
  pieces: ReadingPiece[];
  map: PageTextMap;
}
/** The text of a neighbour, and the parts of it that went along. */
interface Other { workId: Id; versionId: Id; map: PageTextMap; pieces: ReadingPiece[]; pieceIds: Id[] }
type PreparedLookup = Going & { use: 'lookup' };
/** A question to the model in Settings about no paper (the assistant, ADR 0051 §7): the person's own words only. */
type PreparedQuestion = Going & { question: true };
type AnyPrepared = Prepared | PreparedIdea | PreparedLookup | PreparedQuestion;
const isIdea = (p: AnyPrepared): p is PreparedIdea => 'ideaId' in p;
const isLookup = (p: AnyPrepared): p is PreparedLookup => p.use === 'lookup';
const isQuestion = (p: AnyPrepared): p is PreparedQuestion => 'question' in p;
const subjects = (p: AnyPrepared): Id[] => (isIdea(p) || isLookup(p) || isQuestion(p) ? p.about : [p.workId, ...p.about]);

/** Prepared requests kept; older ones have to be made again, and after this time as well. */
const KEPT = 20;
const VALID_MS = 30 * 60_000;
/** As long as a highlight can be. */
const PASSAGE = 5_000;
/** Characters per token in English text, taken low: what is said to fit should fit. */
const CHARS = 3.5;
/** Points of a picture for each token, as many services count them; only for the size that is shown. */
const POINTS = 750;
/** Left for the instructions and the answer. */
const RESERVED_TOKENS = 2_000;
export const DEFAULT_ROOM_TOKENS = 8_000;
/** How long a model on this computer waits for a group's server; nothing leaves the computer with it. */
const ASK_MS = 3_000;

const NOWHERE = { ok: false, reason: 'No model is set up. Choose one in Settings › AI and privacy. Everything else works without it.', step: 'address' } as const;
/**
 * A key was kept for the server and is not there now (D-130): on a computer without the system's protection, such as Linux
 * without a keyring, a key lasts only until ResearchBase closes; or the library was restored from a backup, or the data
 * folder came from another computer or account, and keys are in neither (review R4-4-10). Sending
 * without it would only bring the server's refusal, so nothing is sent and the person is told what to do.
 */
export const KEY_GONE = 'The key for this model server is no longer on this computer. Keys are not in backups, so a library restored or brought from another computer or account has none; and without the system’s protection for keys (on Linux, a keyring), a key is kept only until ResearchBase closes. Enter it again in Settings › AI and privacy.';

/** Which step of a check a failure belongs to (Run 4 W4): from what failed, and how far the check had come. */
export function failedStep(reason: ModelError['reason'], listed: boolean): AiCheckStep {
  if (reason === 'denied') return 'address';
  if (reason === 'unreachable') return listed ? 'answer' : 'reach';
  if (reason === 'key') return 'key';
  if (reason === 'model') return 'model';
  return listed ? 'answer' : 'models';
}
export const aiKeyName = (origin: string) => `ai-key:${origin}`;

/**
 * AI in the core (ADR 0025). Nothing reaches a model but by `send`, which sends what `prepare` showed, once. What may
 * be sent is decided three times by the same rules: when it is prepared, when it is sent, and by the gateway for every
 * request. Whether an answer may be kept is decided when it arrives: the reader may have turned AI off meanwhile,
 * changed a project's rule, or set a part back to unread.
 */
export class AiService {
  private readonly prepared = new Map<Id, AnyPrepared>();
  private readonly running = new Map<Id, { stop: AbortController; p: AnyPrepared; why: string | null }>();
  private closed = false;

  constructor(private readonly host: AiHost) {}

  get secrets(): SecretStore {
    return this.host.secrets;
  }

  /** Whether AI may be used for a paper at all, and which rule is in force. */
  forPaper(workId: Id): { mode: AiPrivacyMode; because: string | null } {
    const rules = [{ context: 'reader', mode: this.host.mode(), because: 'your own setting' }, ...this.host.paper(workId).rules];
    const mode = strictest(rules.map((r) => r.mode));
    return { mode, because: rules.find((r) => r.mode === mode)?.because ?? null };
  }

  /** Whether nothing but the paper's unconfirmed status keeps it from there: then the person is asked what it is (U-24). */
  private awaitsWord(workId: Id, place: AiPlace): boolean {
    const against = [this.host.mode(), ...this.host.paper(workId).rules.filter((r) => !r.awaits).map((r) => r.mode)];
    return against.every((m) => maySend(m, place) !== 'no') && this.host.paper(workId).rules.some((r) => r.awaits);
  }

  context(workId: Id): AiContext {
    const r = this.host.reader(workId);
    return { aiEnabled: this.forPaper(workId).mode !== 'disabled', mode: r.mode, pieces: r.pieces, showAiHighlights: r.showAiHighlights };
  }

  /** What of the stored answers about a paper its reader may see now (READ-MODE-01 to 05). The rest never leaves the core. */
  visible(workId: Id): AiFragment[] {
    if (this.isGone(workId)) return [];
    const all = this.host.fragments(workId);
    if (!all.length) return [];
    const c = this.context(workId);
    return all.filter((f) => aiVisible(f, c, this.host.readerId).visible);
  }

  shows(f: AiFragment): boolean { return this.visible(f.workId).some((x) => x.id === f.id); }
  /** Whether a model may be asked about this paper at all. */
  on(workId: Id): boolean { return !this.isGone(workId) && this.forPaper(workId).mode !== 'disabled'; }

  /** `notes`: whether what the reader wrote about other papers goes along; unsaid, only to a model on this computer. */
  prepare(workId: Id, versionId: Id, given: AiRequest, scopeId?: ScopeId, notes?: boolean): AiPreview {
    const to = this.destination();
    if (!to) return NOWHERE;
    const { mode, because } = this.forPaper(workId);
    if (mode === 'disabled') return { ok: false, reason: `AI is turned off by ${because}. Nothing was sent. Change that setting, or ask whoever set it.` };
    const may = maySend(mode, to.place);
    if (may === 'no') return { ok: false, reason: `${WHERE[to.place]} is not allowed by ${because}. Nothing was sent.`, ...(this.awaitsWord(workId, to.place) ? { status: true as const } : {}) };
    if (!answerable(given)) return { ok: false, reason: 'This is not available in this version. Choose another action.' };
    const map = this.host.text(workId, versionId);
    if (!map) return { ok: false, reason: this.host.gone(workId, versionId) ?? 'The text of this version is not there. Open the paper again.' };
    const pieces = readingPieces(map, versionId);
    const placed = this.placed(given, pieces, map);
    if (typeof placed === 'string') return { ok: false, reason: placed };
    const { request, picture } = placed;
    const goes = (about: readonly Id[] | undefined) => (about ?? []).every((x) => this.mayGo(x, to.place));
    const state = this.host.reader(workId);
    // A question of the plan can be a model's, made with notes about another paper (review M35-01).
    const plan = request.kind === 'pass2-question' ? state.pass1.plan.map((ask) => ({ ask, about: this.host.restsOn(workId, ask) })).filter((q) => goes(q.about)) : null;
    const reader = plan ? { ...state, pass1: { ...state.pass1, plan: plan.map((q) => q.ask) } } : state;
    // What a model wrote with notes about another paper is under that paper's rules too.
    const all = this.visible(workId);
    const visible = all.filter((f) => goes(f.about));
    const related = usesContext(request) || request.kind === 'links' ? this.host.related(workId, versionId).filter((p) => p.items.length || p.known.length) : [];
    // A note that is about a second paper or a project goes only where the rules of both let it.
    const free = related.filter((p) => this.mayGo(p.workId, to.place)).map((p) => ({ ...p, items: p.items.filter((i) => goes(i.about)), known: p.known.filter((k) => goes(p.termAbout?.[k])) })).filter((p) => p.items.length || p.known.length);
    // So can what the reader writes for this request, or rebuilt.
    const wrote = 'question' in request ? request.question : 'answer' in request ? request.answer : 'summary' in request ? request.summary : request.kind === 'rebuild-hint' || request.kind === 'rebuild-compare' ? state.pass3.rebuild : '';
    const rests = wrote ? this.host.restsOn(workId, wrote) : [];
    if (!goes(rests)) return { ok: false, reason: 'What you wrote holds words of an answer that was made with your notes about another paper, which may not go there. Say it in your own words.' };
    const withNotes = notes ?? to.place === 'local';
    const provider = this.host.provider();
    const room = Math.max(500, Math.floor(((provider.room ?? DEFAULT_ROOM_TOKENS) - RESERVED_TOKENS - (picture ? Math.ceil((picture.width * picture.height) / POINTS) : 0)) * CHARS));
    const kept = request.kind === 'neighbour' ? this.neighbour(request, workId, to.place, Math.floor(room / 2))
      : takesMore(request.kind) ? this.given(request.kind, workId, { reader, visible, place: to.place, papers: withNotes ? free : [] }) : undefined;
    if (typeof kept === 'string') {
      const notes = request.kind === 'links' && !withNotes && free.length > 0;
      return { ok: false, reason: kept, ...(notes ? { notes: free.length } : {}) };
    }
    const c = { title: this.host.paper(workId).title, map, pieces, reader, visible, method: this.host.method(), ...(kept ? { given: kept.given } : {}) };
    if (request.kind === 'pass2-feedback' && !c.visible.some((f) => f.id === request.questionId && f.kind === 'question' && f.pieceIds[0] === request.pieceId)) return { ok: false, reason: 'That question is not there any more. Ask for another.' };
    const before = request.kind === 'ask' && request.after ? all.find((f) => f.id === request.after && f.kind === 'answer') : undefined;
    if (request.kind === 'ask' && request.after && !before) return { ok: false, reason: 'The answer this follows on is not there any more. Ask without it.' };
    if (before && !visible.includes(before)) return { ok: false, reason: `The answer this follows on was made with your notes about another paper, which ${(before.about ?? []).some((x) => this.isGone(x)) ? 'is no longer in your library' : 'may not go there'}. Ask without it.` };
    const scopes = scopesFor(request, c);
    if (!scopes.length) return { ok: false, reason: request.kind === 'contextual' && request.region ? (request.pieceIds!.length ? 'In Pass 2 a picture can be asked about once every part on its page is marked as read: a figure does not show which of them it belongs to.' : 'This page has no text, so nothing shows which part it belongs to. In Pass 2 it cannot be asked about.') : request.kind.startsWith('pass2') || request.kind === 'contextual' ? 'Mark this section as read first.' : 'In Pass 2 this would draw on sections you have not marked as read.' };
    const scope = scopes.find((s) => s.id === scopeId) ?? scopes[0]!;
    const turnsOf = (fs: AiFragment[]) => (before && threadsOf(fs.filter((f) => f.kind === 'answer')).find((x) => x.key === threadOf(before))?.turns) || [];
    const turns = turnsOf(visible);
    const earlier = before ? earlierText(turns, Math.floor(room / 4)) : undefined;
    const talk = { left: earlier?.left ?? 0, kept: turnsOf(all).length - turns.length };
    const along = withNotes && usesContext(request) ? contextText(free, Math.floor(room / 4)) : { text: '', used: [], about: [] };
    const built = buildRequest(request, scope, c, { mark: `=====${randomBytes(12).toString('hex')}=====`, room, ...(along.text ? { notes: along.text } : {}), ...(earlier ? { earlier } : {}) });
    const rung = request.kind === 'pass2-question' ? rungFor(c, request.pieceId) : undefined;
    const about = [...new Set([...along.about, ...rests, ...(rung?.id === 'plan' ? (plan!.find((q) => rung.ask.endsWith(q.ask))?.about ?? []) : []), ...built.about, ...built.used.flatMap((f) => f.about ?? [])])];
    const left = [...built.left, ...(kept?.withheld ?? [])];
    const notesSent = request.kind === 'links' ? (built.given?.targets.filter((x) => x.kind === 'work').length ?? 0) : along.used.length;
    // The rule for display, applied before anything is made or sent (P1-8).
    const allowed = aiRequestAllowed(built.pieceIds, this.context(workId), this.host.readerId);
    if (!allowed.visible) return { ok: false, reason: allowed.reason };
    const body = this.model(to.at).body({ model: provider.model ?? '', messages: built.messages, json: provider.json === true, ...(picture ? { picture: picture.data } : {}) });
    const id = uuidv7();
    const chars = built.messages.reduce((n, m) => n + m.content.length, 0);
    this.keepRequest(id, {
      workId, versionId, request, body, pieceIds: built.pieceIds, sent: built.sent, about, ...(request.kind === 'ask' ? { thread: before ? threadOf(before) : id } : {}), ...(built.sentences ? { sentences: built.sentences } : {}),
      ...(rung ? { rung } : {}), ...(built.given ? { given: built.given } : {}), ...(kept?.other ? { other: kept.other } : {}),
      pieces, map, base: to.at.base, model: provider.model ?? '', place: to.place, chars, missing: missing({ left, cut: built.cut, turns: talk.left + talk.kept }), at: Date.parse(this.host.now()),
    });
    return {
      ok: true, id, place: to.place, host: to.at.host, model: provider.model ?? '', mode, confirm: may === 'ask' || about.some((x) => this.rulesOf(x).some((r) => maySend(r.mode, to.place) === 'ask')),
      scope: scope.id, scopes: scopes.map(({ id: s, label }) => ({ id: s, label })),
      messages: built.messages, ...(picture ? { picture } : {}), tokens: Math.ceil(chars / CHARS) + (picture ? Math.ceil((picture.width * picture.height) / POINTS) : 0), left, cut: built.cut, ...(talk.left || talk.kept ? { talk } : {}),
      ...(related.length ? { notes: { papers: free.length, sent: notesSent, kept: related.length - free.length } } : {}),
    };
  }

  private keepRequest(id: Id, request: AnyPrepared): void {
    for (const [old, p] of this.prepared) if (this.prepared.size >= KEPT || Date.parse(this.host.now()) - p.at > VALID_MS) this.prepared.delete(old);
    this.prepared.set(id, request);
  }

  /** Prepares the comparison of an idea with its linked papers (REQ-IDEA-04), each under the rules that hold for it. */
  prepareIdea(ideaId: Id): AiPreview {
    const to = this.destination();
    if (!to) return NOWHERE;
    const may = maySend(this.host.mode(), to.place);
    if (may === 'no') return { ok: false, reason: `${this.host.mode() === 'disabled' ? 'AI is turned off' : `${WHERE[to.place]} is not allowed`} by your own setting. Nothing was sent.` };
    const given = this.host.idea(ideaId);
    if (!given) return { ok: false, reason: 'This idea is not there any more. Open the list again.' };
    const goes = (about: readonly Id[]) => about.every((x) => this.mayGo(x, to.place));
    if (!goes(given.about)) return { ok: false, reason: 'A rule of its project, or of a paper whose words stand in it, does not let this idea go there. Nothing was sent. Choose a model that the rules allow.' };
    const papers: NoveltyPaper[] = [];
    const kept: string[] = [];
    const none: string[] = [];
    const linked = given.papers();
    for (const p of linked) {
      if (!p.texts.length) none.push(`“${p.title}” (you have no abstract, nugget or note of it)`);
      const texts = this.mayGo(p.workId, to.place) ? p.texts.filter((t) => goes(t.about)) : [];
      if (texts.length < p.texts.length) kept.push(`${texts.length ? 'some of ' : ''}what you have of “${p.title}” (a rule does not let it go there)`);
      if (texts.length) papers.push({ workId: p.workId, title: p.title, year: p.year, text: texts.map((t) => t.text).join('\n'), about: [...new Set(texts.flatMap((t) => t.about))] });
    }
    if (!papers.length) return { ok: false, reason: !linked.length ? 'Link a paper first: an idea is compared with the papers linked to it.' : kept.length ? 'A rule does not let what you have of the linked papers go there. Nothing was sent.' : 'There is nothing to compare with: the linked papers have no abstract, and you kept no nugget or note about them.' };
    const provider = this.host.provider();
    const room = Math.max(500, Math.floor(((provider.room ?? DEFAULT_ROOM_TOKENS) - RESERVED_TOKENS) * CHARS));
    const built = buildNovelty(given.idea, papers, this.host.method(), { mark: `=====${randomBytes(12).toString('hex')}=====`, room });
    const about = [...new Set([...given.about, ...built.papers.flatMap((p) => [p.workId, ...p.about])])];
    const left = [...kept, ...none];
    const id = uuidv7();
    const chars = built.messages.reduce((n, m) => n + m.content.length, 0);
    this.keepRequest(id, {
      ideaId, ideaAbout: [...given.about], papers: built.papers, of: digest(ideaText(given.idea)), about, base: to.at.base, model: provider.model ?? '', place: to.place, chars, missing: missing({ left, cut: built.cut, turns: 0 }), at: Date.parse(this.host.now()),
      body: this.model(to.at).body({ model: provider.model ?? '', messages: built.messages, json: provider.json === true }),
    });
    return {
      ok: true, id, place: to.place, host: to.at.host, model: provider.model ?? '', mode: this.host.mode(), confirm: may === 'ask' || about.some((x) => this.rulesOf(x).some((r) => maySend(r.mode, to.place) === 'ask')),
      scope: 'selection', scopes: [{ id: 'selection', label: `the title, the abstract and your nuggets and notes of ${papers.length === 1 ? 'one paper' : `${papers.length} papers`}, not the text` }],
      messages: built.messages, tokens: Math.ceil(chars / CHARS), left, cut: built.cut,
    };
  }

  /** Prepares a question to the agent that looks papers up (REQ-GRF-15), with the papers the reader added and nothing else. */
  prepareLookup(question: string, papers: readonly Id[]): AiPreview {
    const to = this.destination('lookup');
    if (!to) return NOWHERE;
    const mode = this.host.mode();
    const may = maySend(mode, to.place);
    if (may === 'no') return { ok: false, reason: `${mode === 'disabled' ? 'AI is turned off' : `${WHERE[to.place]} is not allowed`} by your own setting. Nothing was sent.` };
    if (!question.trim()) return { ok: false, reason: 'Write a question first.' };
    const about = [...new Set(papers)];
    // A lookup goes on to services outside, wherever the agent itself runs (REQ-AI-04, review M40-01).
    const stays = this.staysHere(about);
    if (stays) return { ok: false, reason: `${stays} Take ${stays.startsWith('These ') ? 'them' : 'it'} out of the question. Nothing was sent.`, ...(about.some((x) => this.host.paper(x).rules.some((r) => r.awaits)) ? { status: true as const } : {}) };
    const kept = about.filter((x) => !this.mayGo(x, to.place));
    if (kept.length) return { ok: false, reason: `A rule does not let ${kept.map((x) => `“${this.host.paper(x).title}”`).join(', ')} go there. Take ${kept.length === 1 ? 'it' : 'them'} out of the question. Nothing was sent.` };
    const provider = this.host.provider('lookup');
    const messages = buildAgentQuestion(question, about.map((x) => this.host.paper(x)), this.host.method(), `=====${randomBytes(12).toString('hex')}=====`);
    const id = uuidv7();
    const chars = messages.reduce((n, m) => n + m.content.length, 0);
    this.keepRequest(id, {
      use: 'lookup', about, base: to.at.base, model: provider.model ?? '', place: to.place, chars, missing: '', at: Date.parse(this.host.now()),
      body: this.model(to.at, 'lookup').body({ model: provider.model ?? '', messages, json: provider.json === true }),
    });
    return {
      ok: true, id, place: to.place, host: to.at.host, model: provider.model ?? '', mode, confirm: may === 'ask' || about.some((x) => this.rulesOf(x).some((r) => maySend(r.mode, to.place) === 'ask')),
      scope: 'selection', scopes: [{ id: 'selection', label: about.length ? `the titles, years and identifiers of ${about.length === 1 ? 'one paper' : `${about.length} papers`}, nothing of their text` : 'nothing of any paper' }],
      messages, tokens: Math.ceil(chars / CHARS), left: [], cut: question.trim().length > QUESTION ? ['your question'] : [],
    };
  }

  /**
   * Prepares a question about no paper (the assistant, ADR 0051 §7): only the words typed go, under the person's own
   * setting for the place of the model in Settings, with the same preview and confirmation as every other request.
   */
  prepareQuestion(question: string): AiPreview {
    const to = this.destination();
    if (!to) return NOWHERE;
    const mode = this.host.mode();
    const may = maySend(mode, to.place);
    if (may === 'no') return { ok: false, reason: `${mode === 'disabled' ? 'AI is turned off' : `${WHERE[to.place]} is not allowed`} by your own setting. Nothing was sent. Change it in Settings › AI and privacy.` };
    const asked = question.trim();
    if (!asked) return { ok: false, reason: 'Write a question first.' };
    const provider = this.host.provider();
    const messages: { role: 'system' | 'user'; content: string }[] = [
      { role: 'system', content: 'You help a researcher. Answer the question plainly and briefly. You were given no paper: say so where an answer would need one, and do not invent sources, quotations or page numbers.' },
      { role: 'user', content: asked.slice(0, QUESTION) },
    ];
    const id = uuidv7();
    const chars = messages.reduce((n, m) => n + m.content.length, 0);
    this.keepRequest(id, {
      question: true, about: [], base: to.at.base, model: provider.model ?? '', place: to.place, chars, missing: '', at: Date.parse(this.host.now()),
      body: this.model(to.at).body({ model: provider.model ?? '', messages, json: false }),
    });
    return {
      ok: true, id, place: to.place, host: to.at.host, model: provider.model ?? '', mode, confirm: may === 'ask',
      scope: 'selection', scopes: [{ id: 'selection', label: 'your question only, nothing of any paper' }],
      messages, tokens: Math.ceil(chars / CHARS), left: [], cut: asked.length > QUESTION ? ['your question'] : [],
    };
  }

  /** Sends what was prepared, once. `confirmed` says that the reader approved this very request. */
  async send(id: Id, confirmed: boolean): Promise<AiResult> {
    const p = this.prepared.get(id);
    this.prepared.delete(id);
    if (!p || Date.parse(this.host.now()) - p.at > VALID_MS) return { ok: false, reason: 'This request was sent already, or was prepared too long ago. Ask again.' };
    const not = this.forbids(p, confirmed);
    if (not) return { ok: false, reason: `${not} Nothing was sent.` };
    const run = { stop: new AbortController(), p, why: null as string | null };
    this.running.set(id, run);
    try {
      const at = aiAddress(this.host.provider(p.use).endpoint);
      const key = await this.host.secrets.get(aiKeyName(at.origin));
      if (key === null && this.host.provider(p.use).keyKept) return { ok: false, reason: `${KEY_GONE} Nothing was sent.` };
      const asked = await this.asked(p, run.stop.signal);
      const changed = run.why ?? this.forbids(p, confirmed) ?? (asked || p.place === 'local' || run.stop.signal.aborted ? null : 'The group’s server could not be asked whether the group still allows this.');
      if (changed) return { ok: false, reason: `${changed} Nothing was sent.` };
      if (run.stop.signal.aborted) return { ok: false, reason: 'Stopped. Nothing was sent.' };
      const answer = await this.model(at, p.use).send(p.body, { contexts: this.contexts(p), key, signal: run.stop.signal });
      // A rule that only asks from now on takes nothing back: this text was allowed to go when it went.
      const now = this.closed ? 'ResearchBase is closing.' : (run.why ?? this.forbids(p, true));
      if (now) return { ok: false, reason: `${now} The answer was not kept.` };
      const cutShort = answer.cutOff ? 'The model stopped before its answer was complete.' : undefined;
      if (isIdea(p)) {
        const said = readNovelty(answer.text, p.papers);
        if (!said.ok) return { ok: false, reason: answer.cutOff ? CUT_OFF : said.reason };
        this.host.keepComparison({ ideaId: p.ideaId, model: p.model, place: p.place, at: this.host.now(), compared: p.papers.map((x) => x.workId), points: said.points, left: said.left, of: p.of, about: p.ideaAbout });
        const notices = [p.missing || undefined, cutShort, shortRead(p.chars, answer.read)].filter((n) => n !== undefined);
        return { ok: true, fragmentIds: [], ...(notices.length ? { notice: notices.join(' ') } : {}) };
      }
      if (isQuestion(p)) {
        if (!answer.text.trim()) return { ok: false, reason: answer.cutOff ? CUT_OFF : 'The model gave no answer. Ask again, or in other words.' };
        // Shown in the assistant and not kept: the person keeps what they want of it themselves.
        return { ok: true, fragmentIds: [], said: answer.text, ...(cutShort ? { notice: cutShort } : {}) };
      }
      if (isLookup(p)) {
        const names = readNamed(answer.text);
        if (!names) return { ok: false, reason: answer.cutOff ? CUT_OFF : 'The agent’s answer did not have the form ResearchBase asked for, so nothing was taken from it. Try again, or choose another agent.' };
        if (!names.length) return { ok: false, reason: 'The agent named no paper. Ask in other words.' };
        return { ok: true, fragmentIds: [], searchId: this.host.named(names), ...(cutShort ? { notice: cutShort } : {}) };
      }
      const read = readAnswer(p.request, answer.text, {
        pieceIds: p.pieceIds, sent: p.sent, finder: new QuoteFinder(p.map, p.pieces), method: this.host.method(), existing: this.host.fragments(p.workId),
        ...(p.sentences ? { sentences: p.sentences } : {}), ...(p.rung ? { rung: p.rung } : {}), ...(p.given ? { given: p.given } : {}),
        ...(p.other ? { other: { finder: new QuoteFinder(p.other.map, p.other.pieces), versionId: p.other.versionId, spans: p.other.pieces.flatMap((x) => x.spans) } } : {}),
      });
      if (!read.ok) return { ok: false, reason: answer.cutOff ? CUT_OFF : read.reason };
      // One time for one answer: what came together is shown together.
      const arrived = this.host.now();
      const fragments = read.drafts.map((d) => this.fragment(d, p, arrived, id));
      if (fragments.length) this.host.keep(fragments);
      // The reader may not have seen the request: what did not fit is said with the answer too.
      const notices = [p.missing || undefined, read.notice, cutShort, shortRead(p.chars, answer.read)].filter((n) => n !== undefined);
      return { ok: true, fragmentIds: fragments.map((f) => f.id), ...(notices.length ? { notice: notices.join(' ') } : {}) };
    } catch (e) {
      if (run.why) return { ok: false, reason: `${run.why} The answer was not kept.` };
      if (e instanceof ModelError) return { ok: false, reason: e.message };
      throw e;
    } finally {
      this.running.delete(id);
    }
  }

  cancel(id: Id): void {
    this.prepared.delete(id);
    this.running.get(id)?.stop.abort();
  }

  /** Something changed: what may no longer be asked is stopped, not waited for. */
  changed(): void {
    for (const run of this.running.values()) {
      run.why ??= this.forbids(run.p, true);
      if (run.why) run.stop.abort();
    }
  }

  close(): void {
    this.closed = true;
    this.prepared.clear();
    for (const run of this.running.values()) run.stop.abort();
  }

  /**
   * Model servers on this computer, at the addresses Ollama and LM Studio use unless one changes them. Asked only when
   * the person asks; only their lists of models are asked for, and nothing is sent. Each has three seconds to answer.
   */
  async findLocal(): Promise<LocalModelServer[]> {
    const out: LocalModelServer[] = [];
    for (const [name, endpoint] of LOCAL_SERVERS) {
      const at = aiAddress(endpoint);
      const gateway = this.host.gateway({ ai: aiRoute(at) }, (c) => (c === 'reader' ? ALLOW : null));
      try {
        const models = await new OpenAiCompatible(gateway, at).models({ contexts: ['reader'], key: null, signal: AbortSignal.timeout(3_000) });
        out.push({ name, endpoint: at.base, models });
      } catch (e) {
        if (!(e instanceof ModelError)) throw e;
        out.push({ name, endpoint: at.base, models: null, reason: e.reason === 'cancelled' || e.reason === 'unreachable' ? `${name} does not answer at ${at.host}. Start it, or enter the address it shows.` : e.message });
      }
    }
    return out;
  }

  /** Asks the model server for its models, and whether it keeps to a form: with a sentence of ours, never of a paper. */
  async check(use?: 'lookup'): Promise<AiCheck> {
    const to = this.address(use);
    if (!to) return NOWHERE;
    const gateway = this.host.gateway({ ai: aiRoute(to.at) }, (c) => (c === 'reader' && maySend(this.host.mode(), to.place) !== 'no' ? ALLOW : null));
    const model = providerAt(gateway, to.at);
    const provider = this.host.provider(use);
    let listed = false;
    try {
      const o = { contexts: ['reader'], key: await this.host.secrets.get(aiKeyName(to.at.origin)) };
      if (o.key === null && provider.keyKept) return { ok: false, reason: KEY_GONE, step: 'key', notTried: ['reach'] };
      const models = await model.models(o);
      listed = true;
      if (!provider.model) return { ok: true, models, place: to.place, answers: null, json: false, pictures: null };
      const ask = (json: boolean) => model.send(model.body({ model: provider.model!, json, messages: [{ role: 'user', content: 'Answer with this JSON object and nothing else: {"items":[{"text":"ready"}]}' }] }), o);
      let json = true;
      let text: string;
      try {
        ({ text } = await ask(true));
      } catch (e) {
        // A server may refuse the wish for a form and still answer.
        if (!(e instanceof ModelError) || (e.reason !== 'refused' && e.reason !== 'unreachable')) throw e;
        json = false;
        ({ text } = await ask(false));
      }
      const answers = /"ready"/.test(text);
      return { ok: true, models, place: to.place, answers, json, pictures: answers && !use ? await this.seesPictures(model, provider.model, json, o) : null, ...(use ? { searches: answers ? await this.canSearch(model, provider.model, json, o) : null } : {}) };
    } catch (e) {
      if (e instanceof ModelError) return { ok: false, reason: e.message, step: failedStep(e.reason, listed) };
      throw e;
    }
  }

  /** Whether an agent can look something up: asked for the title of a paper so new that no model has learnt it. */
  private async canSearch(model: ModelProvider, name: string, json: boolean, o: Parameters<ModelProvider['send']>[1]): Promise<boolean | null> {
    const it = await this.host.newest();
    if (!it) return null;
    try {
      const { text } = await model.send(model.body({ model: name, json, messages: [{ role: 'user', content: `Look up the paper with the arXiv identifier ${it.arxiv} and give its exact title. Answer with one JSON object and nothing else: {"items":[{"title":"..."}]}. Leave the title empty if you cannot look it up.` }] }), o);
      return sameTitle(String(itemsOf(text)?.[0]?.title ?? ''), it.title);
    } catch (e) {
      if (e instanceof ModelError) return null;
      throw e;
    }
  }

  /** Whether the model sees pictures, asked with one of ours: never taken from its name or its address (AI_DESIGN). */
  private async seesPictures(model: ModelProvider, name: string, json: boolean, o: Parameters<ModelProvider['send']>[1]): Promise<boolean | null> {
    const { data, left, right } = testPicture();
    try {
      const { text } = await model.send(model.body({
        model: name, json, picture: data,
        messages: [{ role: 'user', content: 'The left and the right half of the picture have one colour each: red, green, blue, yellow, black or white. Answer with one JSON object and nothing else: {"items":[{"left":"...","right":"..."}]}' }],
      }), o);
      const said = itemsOf(text)?.[0];
      const is = (v: unknown, c: string) => typeof v === 'string' && v.trim().toLowerCase() === c;
      return !!said && is(said.left, left) && is(said.right, right);
    } catch (e) {
      if (!(e instanceof ModelError)) throw e;
      // A server whose model takes only text refuses the request, or fails over it.
      return e.reason === 'refused' || e.reason === 'unreachable' ? false : null;
    }
  }

  /** The address and place of the provider as set; null where there is none, or no usable one. */
  address(use?: 'lookup'): { at: AiAddress; place: AiPlace } | null {
    const p = this.host.provider(use);
    if (p.kind === 'none' || !p.endpoint) return null;
    try {
      const at = aiAddress(p.endpoint);
      // A service the core itself knows as a cloud is one, whatever was declared (review M53-B-05).
      return { at, place: placeOf({ loopback: at.loopback, declared: isClaudeApi(at) ? 'cloud' : p.kind, model: p.model ?? '' }) };
    } catch {
      return null;
    }
  }

  private destination(use?: 'lookup'): { at: AiAddress; place: AiPlace } | null {
    return this.host.provider(use).model ? this.address(use) : null;
  }

  /** Why a prepared request, or its answer, is not allowed now; null when it is. */
  private forbids(p: AnyPrepared, confirmed: boolean): string | null {
    const to = this.destination(p.use);
    if (!to || to.at.base !== p.base || to.place !== p.place || this.host.provider(p.use).model !== p.model) return 'The model in Settings has changed since.';
    if (isIdea(p) || isLookup(p) || isQuestion(p)) {
      if (isIdea(p) && !this.host.idea(p.ideaId)) return 'This idea is not there any more. Open the list again.';
      const mode = this.host.mode();
      const may = maySend(mode, p.place);
      if (may === 'no') return mode === 'disabled' ? 'AI was turned off by your own setting.' : `${WHERE[p.place]} is no longer allowed by your own setting.`;
      return may === 'ask' && !confirmed ? 'This needs your confirmation.' : (this.othersForbid(p, confirmed) ?? (isLookup(p) ? this.staysHere(p.about) : null));
    }
    let rule: ReturnType<AiService['forPaper']>;
    try {
      rule = this.forPaper(p.workId);
    } catch {
      return 'This paper is no longer in your library.';
    }
    const gone = this.host.gone(p.workId, p.versionId);
    if (gone) return gone;
    // The reader said something else of their rebuild since (review M36-11).
    const finished = p.request.kind.startsWith('rebuild-') && this.host.reader(p.workId).pass3.rebuildFinished;
    if (p.request.kind === 'rebuild-hint' && finished) return 'You have finished your rebuild since.';
    if (p.request.kind === 'rebuild-compare' && !finished) return 'You are writing your rebuild again.';
    const may = maySend(rule.mode, p.place);
    if (may === 'no') return rule.mode === 'disabled' ? `AI was turned off by ${rule.because}.` : `${WHERE[p.place]} is no longer allowed by ${rule.because}.`;
    if (may === 'ask' && !confirmed) return 'This needs your confirmation.';
    const others = this.othersForbid(p, confirmed);
    if (others) return others;
    const allowed = aiRequestAllowed(p.pieceIds, this.context(p.workId), this.host.readerId);
    if (!allowed.visible) return allowed.reason;
    // The other paper is read under a rule of its own (READ-MODE-03).
    return p.other && !aiRequestAllowed(p.other.pieceIds, this.context(p.other.workId), this.host.readerId).visible ? 'Parts of the other paper are not marked as read any more.' : null;
  }

  private staysHere(papers: readonly Id[]): string | null {
    const kept = papers.flatMap((x) => { const why = this.host.keptHere(x); return why ? [{ title: `“${this.host.paper(x).title}”`, why }] : []; });
    if (kept.length < 2) return kept[0] ? `${kept[0].title} is not used for searches outside your library: ${kept[0].why}.` : null;
    return `These are not used for searches outside your library: ${kept.map((k) => `${k.title} (${k.why})`).join(', ')}.`;
  }

  private othersForbid(p: Going, confirmed: boolean): string | null {
    for (const x of p.about) {
      let rules: ReturnType<AiService['rulesOf']>;
      try {
        rules = this.rulesOf(x);
      } catch {
        return 'Another paper or project this is about is no longer in your library.';
      }
      for (const r of rules) {
        const also = maySend(r.mode, p.place);
        if (also === 'no') return `What you wrote about another paper or project may not go there any more: ${r.because}.`;
        if (also === 'ask' && !confirmed) return 'This needs your confirmation.';
      }
    }
    return null;
  }

  /**
   * What of another paper stands beside this one (READ-PTWO-06): its text as far as the reader's way of reading it
   * allows, else its abstract, else nothing; which of them is said. `withheld` names what is not with it.
   */
  private neighbour({ otherId }: Extract<AiRequest, { kind: 'neighbour' }>, workId: Id, place: AiPlace, room: number): { given: Given; withheld: string[]; other?: Other } | string {
    const n = otherId === workId ? null : this.host.neighbour(otherId);
    if (!n) return 'That is not another paper of your own library, so nothing can be compared with it.';
    const name = `“${n.title}”`;
    if (!this.mayGo(otherId, place)) return `A rule of ${name}, or of a project it is in, does not let its text go there. Nothing was sent.`;
    const given = (text: string): Given => ({ ...NOTHING_GIVEN, targets: [{ kind: 'work', id: otherId, name: n.title, text, about: [otherId] }] });
    if (!n.text) return n.abstract.trim() ? { given: given(n.abstract.trim()), withheld: [`the text of ${name}, which is not on this computer: only its abstract`] } : `Neither the text nor the abstract of ${name} is on this computer, so nothing can be quoted from it. Import its PDF, or compare the two yourself.`;
    const { map, versionId } = n.text;
    const pieces = readingPieces(map, versionId);
    const scopes = scopesFor({ kind: 'neighbour', otherId }, { pieces, reader: this.host.reader(otherId) });
    if (!scopes.length) return `You read ${name} in Pass 2 and have marked no part of it as read, so nothing of it goes to a model yet.`;
    const write = (ids: readonly Id[]) => pieces.filter((p) => ids.includes(p.id)).map((p) => `[${pieceName(p)}, page ${p.page}]\n${textOfPiece(map, p)}`).join('\n\n');
    const all = write(scopes[0]!.pieceIds);
    // Where all of it does not fit, its abstract, introduction and conclusion say more than its first pages.
    const skim = all.length > room ? scopes.find((s) => s.id === 'skim') : undefined;
    const pieceIds = (skim ?? scopes[0]!).pieceIds;
    const rest = pieces.length - pieceIds.length;
    return { given: given(skim ? write(pieceIds) : all), withheld: rest ? [`${rest} of the ${pieces.length} parts of ${name}${skim ? '' : ', which you have not marked as read'}`] : [], other: { workId: otherId, versionId, map, pieces, pieceIds } };
  }

  /**
   * For Pass 3: what the reader rebuilt and kept, as far as it may go to this place, or why there is nothing to ask
   * with. `withheld` names what a rule keeps here.
   */
  private given(kind: AiRequest['kind'], workId: Id, o: { reader: ReaderState; visible: AiFragment[]; place: AiPlace; papers: RelatedPaper[] }): { given: Given; withheld: string[]; other?: undefined } | string {
    const { rebuild, rebuildFinished, own } = o.reader.pass3;
    const knows = this.host.knows(workId);
    const withheld: string[] = [];
    const may = <T extends { about: Id[] }>(all: readonly T[], name: string): T[] => {
      const go = all.filter((x) => x.about.every((id) => this.mayGo(id, o.place)));
      if (go.length < all.length) withheld.push(`${all.length - go.length} of ${name} (a rule of another paper or project)`);
      return go;
    };
    const given: Given = { ...NOTHING_GIVEN, rebuild, hints: o.visible.filter((f) => f.kind === 'rebuild-hint'), nuggets: may(knows.nuggets, 'your nuggets') };
    if (kind === 'rebuild-hint') return rebuildFinished ? 'You said that your rebuild is finished.' : { given, withheld: [] };
    if (kind === 'rebuild-compare') return !rebuildFinished ? 'Say first that your rebuild is finished, so that the comparison cannot shape it.' : !rebuild.trim() ? 'Write your rebuild first.' : { given, withheld: [] };
    if (kind === 'nuggets') return { given, withheld };
    // Named as kept back only where they would have gone.
    if (kind !== 'links') given.problems = may(knows.problems.filter((p) => p.status !== 'dropped'), 'your open problems');
    if (kind === 'handout') return given.nuggets.length || given.problems.length ? { given, withheld } : 'Keep a nugget or an open problem first.';
    if (!given.nuggets.length) return 'Keep a nugget first.';
    if (kind === 'links') {
      const projects = knows.projects.filter((p) => this.mayGo(p.id, o.place));
      if (projects.length < knows.projects.length) withheld.push(`${knows.projects.length - projects.length} of your projects (their own rule)`);
      given.targets = [...projects, ...o.papers.map((p): GivenTarget => {
        // Its notes can be about a third paper, whose rule goes with them.
        const { text, about } = contextText([p], Infinity);
        return { kind: 'work', id: p.workId, name: p.title, text: text.split('\n').slice(1).join('\n'), about };
      })];
      const none = knows.projects.length ? `The rules of your ${knows.projects.length === 1 ? 'project do' : 'projects do'} not let ${knows.projects.length === 1 ? 'its' : 'their'} description go there` : 'None of your projects has a description or a goal';
      return given.targets.length ? { given, withheld } : `There is nothing this may be linked to yet. ${none}, and what you wrote about related papers is not with it.`;
    }
    given.gaps = may(gapsOf(own, o.visible, knows.links, (text) => this.host.restsOn(workId, text)), 'the gaps');
    return given.gaps.length ? { given, withheld } : 'Compare your rebuild with the paper first, or link a nugget to a work it contradicts: open problems come from there.';
  }

  private isGone(id: Id): boolean {
    try {
      this.rulesOf(id);
      return false;
    } catch {
      return true;
    }
  }

  /** Whether what rests on notes about a paper, or on a project, may go to a place; one that is gone has no rule that allows it. */
  private mayGo(workId: Id, place: AiPlace): boolean {
    try {
      return this.rulesOf(workId).every((r) => maySend(r.mode, place) !== 'no');
    } catch {
      return false;
    }
  }

  /** The rule of someone else's paper is asked for just before it is read; not longer than until the reader stops it. */
  private async asked(p: AnyPrepared, stop: AbortSignal): Promise<boolean> {
    const ends = [isIdea(p) || isLookup(p) || isQuestion(p) ? Promise.all(p.about.map((x) => this.host.ask(x))).then((all) => all.every(Boolean)) : this.host.ask(p.workId)];
    const timer = new AbortController();
    const until = (s: AbortSignal) => new Promise<boolean>((r) => { if (s.aborted) r(false); else s.addEventListener('abort', () => r(false), { once: true, signal: timer.signal }); });
    ends.push(until(stop));
    if (p.place === 'local') ends.push(until(AbortSignal.timeout(ASK_MS)));
    try {
      return await Promise.race(ends);
    } finally {
      timer.abort();
    }
  }

  private rulesOf(workId: Id): Rule[] {
    return this.host.paper(workId).rules;
  }

  private contexts(p: AnyPrepared): string[] {
    return ['reader', ...new Set(subjects(p).flatMap((x) => this.rulesOf(x).map((r) => r.context)))];
  }

  /** The provider, through a gateway that asks for the rule of each context again at every request. */
  private model(at: AiAddress, use?: 'lookup'): ModelProvider {
    const gateway = this.host.gateway({ ai: aiRoute(at) }, (context) => {
      const to = this.destination(use);
      if (!to || to.at.base !== at.base) return null;
      const mode = context === 'reader' ? this.host.mode() : this.ruleOf(context);
      return mode && maySend(mode, to.place) !== 'no' ? ALLOW : null;
    });
    return providerAt(gateway, at);
  }

  private ruleOf(context: string): AiPrivacyMode | null {
    for (const run of this.running.values()) {
      const rule = subjects(run.p).flatMap((x) => this.rulesOf(x)).find((r) => r.context === context);
      if (rule) return rule.mode;
    }
    return null;
  }

  /** A request about a passage names the parts it touches, found here in the text and not taken from the window. */
  private placed(r: AiRequest, pieces: ReadingPiece[], map: PageTextMap): { request: AiRequest; picture?: { data: string; width: number; height: number } } | string {
    if (r.kind === 'contextual' && r.region) {
      const { page, rect } = r.region;
      if (!map.pages.some((p) => p.page === page) || rect.w <= 0 || rect.h <= 0 || rect.x + rect.w > 1.0001 || rect.y + rect.h > 1.0001) return 'This part is not on a page of this version.';
      if (this.host.provider().pictures !== true) return 'The model in Settings was not seen to recognise pictures. Choose one that does, and check it in Settings › AI and privacy.';
      const picture = plainPng(r.region.picture);
      if (!picture) return 'The picture of this part could not be used: it is too large, or no picture as this window draws it.';
      const touched = piecesOnPage(map, pieces, page).map((p) => p.id);
      // The picture is in the body that is sent; it is not kept beside it.
      return { request: { kind: r.kind, action: r.action, region: { page, rect, picture: '' }, selection: `Part of page ${page}`, pieceId: touched[0] ?? '', pieceIds: touched }, picture };
    }
    if (r.kind === 'contextual') {
      if (!r.at) return 'This passage has no place in the text of the paper.';
      const text = map.pages.find((p) => p.page === r.at!.page)?.text.slice(r.at.start, r.at.end) ?? '';
      const touched = piecesOf(pieces, r.at);
      if (!text.trim() || !touched.length) return 'This passage is not in the text of this version.';
      if (text.length > PASSAGE) return 'A passage can hold at most 5,000 characters: select less.';
      return { request: { ...r, selection: text, pieceId: touched[0]!.id, pieceIds: touched.map((p) => p.id) } };
    }
    if ((r.kind === 'pass2-question' || r.kind === 'pass2-feedback') && !pieces.some((p) => p.id === r.pieceId)) return 'This section is not in this version of the paper.';
    if (r.kind === 'ask' && !r.question.trim()) return 'Write a question first.';
    if (r.kind === 'pass2-feedback' && !r.answer.trim()) return 'Write your answer first.';
    if (r.kind === 'summary-check' && !r.summary.trim()) return 'Write your summary first.';
    return { request: r };
  }

  private fragment({ about: of, ...d }: Draft, p: Prepared, at: string, turn: Id): AiFragment {
    const about = of ?? p.about;
    return {
      id: uuidv7(), workId: p.workId, readerId: this.host.readerId, versionId: p.versionId, place: p.place, checked: false,
      createdInMode: this.host.reader(p.workId).mode, model: p.model, createdAt: at, decision: null, ...d,
      // What names what it is made of rests on that alone; another thing in the same request does not bind it (review M36-01).
      ...(about.length ? { about } : {}), ...(p.thread ? { meta: { ...d.meta, turn, thread: p.thread } } : {}),
    };
  }
}

const CUT_OFF = 'The model stopped before its answer was complete, so nothing was taken from it. Ask for less text at a time, or choose another model.';
const ALLOW: NetPolicy = { routes: new Set<Route>(['ai']) };
/** Anthropic's own API, or any that speaks the OpenAI-compatible one. */
const providerAt = (gateway: Gateway, at: AiAddress): ModelProvider => (isClaudeApi(at) ? new ClaudeMessages(gateway, at) : new OpenAiCompatible(gateway, at));
/** Where Ollama and LM Studio listen unless one changes it. */
const LOCAL_SERVERS = [['Ollama', 'http://127.0.0.1:11434/v1'], ['LM Studio', 'http://127.0.0.1:1234/v1']] as const;
const WHERE: Record<AiPlace, string> = { local: 'A model on this computer', lab: 'A model of your institution', cloud: 'Sending to a cloud service' };

const missing = (b: { left: string[]; cut: string[]; turns: number }): string =>
  [b.turns ? `${b.turns} earlier ${b.turns === 1 ? 'question' : 'questions'} of this conversation did not go with it.` : '', b.cut.length ? `Only the beginning was sent of: ${b.cut.join(', ')}.` : '', b.left.length ? `Not sent: ${b.left.join(', ')}.` : ''].filter(Boolean).join(' ');

/** Servers that cut a long text at their own limit do not say so; the tokens they count do. */
function shortRead(chars: number, read: number | null): string | undefined {
  if (read === null || chars < 4_000 || chars / read < 8) return undefined;
  return `The model counted only ${read} tokens of about ${Math.ceil(chars / CHARS)}: its server probably cut the text. Raise the context length there, or lower “How much text the model takes” in Settings.`;
}
