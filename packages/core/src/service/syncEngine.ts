import { isTalkKind, SYNC_KINDS, type PushOp, type ServerAnswer, type ServerView, type TalkKind } from '@researchbase/domain/sync/client';
import { isSharedIdea } from '@researchbase/domain/groupShared';
import type { SyncReply, SyncTransport } from '../net/syncRoute';
import type { RestoreTold, SyncStore } from '../store/syncStore';

/**
 * One exchange of a group workspace's records with its server: what waits is sent, what changed is taken in, and
 * what merging left to say is sent (ADR 0017). It runs when asked; when to ask is the caller's. Nothing here decides
 * about access: an answer that says access ended is handed to the caller, which acts only on a statement the
 * server signed (ADR 0011). What an answer says about the projects this member may reach goes the same way (`AccessTold`).
 */
export type SyncOutcome =
  | { status: 'done'; sent: number; received: number }
  /** The server is out of reach or busy: the same again later. */
  | { status: 'later'; reason: string; retryAfterMs: number | null }
  | { status: 'signed-out' }
  /** The network may not be used now (offline, or a project does not allow it). */
  | { status: 'not-allowed'; reason: string }
  /** The server refused this member or device. The answer is passed on unread, to be checked for its signature. */
  | { status: 'access-answer'; answer: { status: number; contentType: string; body: unknown } }
  /** The server answered with something this version does not understand: nothing of that answer was taken. */
  | { status: 'not-understood'; reason: string };

/** A position is kept and sent back as it is: the server's own are at most 200 characters. */
const CURSOR_MAX = 2_000;
/** Requests in one exchange; a longer one continues at the next. */
const MAX_REQUESTS = 2_000;
const NOT_ALL_TAKEN = 'The server has not taken every change yet; ResearchBase tries again by itself, so nothing needs doing.';

/**
 * What an answer says about access, for the caller to check and keep. `check` gives null when it cannot be understood;
 * otherwise `apply` is called in the transaction that takes the answer's records, and `after` once that is written.
 */
export interface AccessTold {
  /** The newest revocation epoch applied here, -1 for none. */
  applied(): number;
  check(scope: unknown): Promise<{ apply(): void; after(): void } | null>;
}

class Stop extends Error {
  constructor(readonly outcome: SyncOutcome) {
    super(outcome.status);
  }
}

interface Tally { sent: number; received: number; requests: number }

export class SyncEngine {
  private running: { send: boolean; outcome: Promise<SyncOutcome> } | null = null;
  /** Why the last answer asked to send again, when the other side said (a folder group's link). */
  private note: string | null = null;
  private readonly path: string;

  constructor(private readonly store: SyncStore, private readonly transport: SyncTransport, workspaceId: string, private readonly access?: AccessTold) {
    this.path = `/v1/workspaces/${encodeURIComponent(workspaceId)}/records`;
  }

  /**
   * Runs one exchange; a call while one runs gets that one's outcome. Without `send` nothing that waits is sent, only
   * what is new is asked for (review M25-05); a call that wants to send does so after it. What was sent before and got no
   * answer is asked about again, word for word: nothing can be taken before that is known (review M26-01).
   */
  run(send = true): Promise<SyncOutcome> {
    const now = this.running;
    if (now && send && !now.send) return now.outcome.then(() => this.run());
    if (now) return now.outcome;
    const outcome = this.exchange(send).finally(() => { this.running = null; });
    this.running = { send, outcome };
    return outcome;
  }

  private async exchange(send: boolean): Promise<SyncOutcome> {
    const n: Tally = { sent: 0, received: 0, requests: 0 };
    try {
      // Everything sent is answered before anything is pulled; `push` stops the exchange otherwise.
      // A server restored from a backup takes nothing before all it holds was asked for (ADR 0022).
      await this.push(n, send);
      await this.pull(n);
      if (send && !(await this.push(n))) throw new Stop({ status: 'later', reason: NOT_ALL_TAKEN, retryAfterMs: null });
      return { status: 'done', sent: n.sent, received: n.received };
    } catch (e) {
      if (e instanceof Stop) return e.outcome;
      throw e;
    }
  }

  /** False: the server was restored since, took nothing, and is to be asked what it holds first. */
  private async push(n: Tally, send = true): Promise<boolean> {
    while (send || this.store.inFlight()) {
      const ops = this.store.nextPush();
      if (!ops.length) return true;
      const answers = await this.sendOps(ops, n);
      if (!answers) {
        this.store.forgetSent();
        return false;
      }
      this.store.applyAnswers(answers);
      n.sent += answers.filter((a) => a.status === 'accepted' || a.status === 'duplicate').length;
      // A server takes as many as it can in one request, the first of them, and the rest goes to it at once (ADR 0038).
      // Asked to send again, or left without an answer in between: later, not in a circle now.
      const first = answers.length > 0 && answers.every((a, i) => a.opId === ops[i]!.opId);
      if (!first || answers.some((a) => a.status === 'retry')) throw new Stop({ status: 'later', reason: this.note ?? NOT_ALL_TAKEN, retryAfterMs: null });
    }
    return true;
  }

  private async sendOps(ops: PushOp[], n: Tally): Promise<ServerAnswer[] | null> {
    const restored = this.store.restoreTaken();
    const r = await this.ask('POST', this.path, n, { ops, ...(restored ? { restored } : {}) });
    if (r.status === 409 && isObject(r.json) && r.json.code === 'restored') return null;
    if (r.status === 400 || r.status === 413) {
      if (!isObject(r.json) || typeof r.json.code !== 'string') throw notUnderstood();
      // One operation the server cannot read refuses the whole request: each is then sent alone, unchanged.
      if (ops.length > 1) {
        const out: ServerAnswer[] = [];
        for (const op of ops) {
          const one = await this.sendOps([op], n);
          if (!one) return null;
          out.push(...one);
        }
        return out;
      }
      return [{ opId: ops[0]!.opId, status: 'invalid', reason: r.status === 413 ? 'This change is larger than the server takes.' : 'The server could not read this change.' }];
    }
    const answers = r.status === 200 ? readAnswers(r.json, ops) : null;
    if (!answers) throw notUnderstood();
    // A folder group's link says why it could not write yet (R6-4-10); a server sends no note, and its words stay ours.
    const note = isObject(r.json) && typeof r.json.note === 'string' ? r.json.note.slice(0, 500) : null;
    this.note = note && note.trim() ? note : null;
    return answers;
  }

  private async pull(n: Tally): Promise<void> {
    let restarted = false;
    for (;;) {
      const from = this.store.cursor();
      const query = [from ? `cursor=${encodeURIComponent(from)}` : '', this.access ? `applied=${this.access.applied()}` : ''].filter(Boolean).join('&');
      const r = await this.ask('GET', `${this.path}${query ? `?${query}` : ''}`, n);
      if (r.status === 400 && from && !restarted && isObject(r.json) && r.json.code === 'invalid-cursor') {
        restarted = true;
        this.store.resetCursor();
        continue;
      }
      const page = r.status === 200 ? readPage(r.json) : null;
      if (!page || (page.more && page.cursor === from)) throw notUnderstood();
      // What a restored server holds is taken in from its beginning.
      if (from && !restarted && page.restored && page.restored.floor > this.store.takingFloor()) {
        restarted = true;
        this.store.resetCursor();
        continue;
      }
      const told = await this.access?.check(page.scope);
      if (told === null) throw notUnderstood();
      const wentOn = this.store.applyPage(page.records, page.cursor, told && (() => told.apply()), page, from);
      told?.after();
      n.received += page.records.length;
      if (!page.more && wentOn) return;
    }
  }

  private async ask(method: 'GET' | 'POST', path: string, n: Tally, body?: unknown): Promise<Extract<SyncReply, { kind: 'answer' }>> {
    if (++n.requests > MAX_REQUESTS) throw new Stop({ status: 'later', reason: 'There is more to exchange; ResearchBase goes on by itself, so nothing needs doing.', retryAfterMs: 0 });
    const r = await this.transport.send(method, path, body);
    if (r.kind === 'unreachable') throw new Stop({ status: 'later', reason: r.reason, retryAfterMs: null });
    if (r.kind === 'not-allowed') throw new Stop({ status: 'not-allowed', reason: r.reason });
    if (r.status === 401) throw new Stop({ status: 'signed-out' });
    if (r.status === 403 || r.status === 404) throw new Stop({ status: 'access-answer', answer: { status: r.status, contentType: r.contentType, body: r.json } });
    if (r.status === 429 || r.status >= 500) throw new Stop({ status: 'later', reason: 'The server is busy; ResearchBase tries again by itself, so nothing needs doing.', retryAfterMs: r.retryAfterMs });
    return r;
  }
}

const notUnderstood = () => new Stop({ status: 'not-understood', reason: 'The server’s answer was not understood, and nothing of it was taken. Try again; if it stays, tell whoever runs the server.' });

// ---------------------------------------------------------------- what the server sends, checked before it is used

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
const idOrNull = (v: unknown) => v === null || isId(v);
const isVersion = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;
const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isText = (v: unknown) => typeof v === 'string';
const isFlag = (v: unknown) => typeof v === 'boolean';
const isDate = (v: unknown) => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));
const TEXT_FIELDS = ['venue', 'volume', 'number', 'pages', 'publisher', 'series', 'doi', 'arxiv', 'url', 'abstract', 'citationKey', 'entryType', 'keySource', 'status'];

const TALK_FIELDS: Record<TalkKind, Record<string, (v: unknown) => boolean>> = {
  'shared-annotation': { workId: isId, category: isText, text: isText, quote: isText, page: (v) => v === null || Number.isInteger(v) },
  page: { title: isText, text: isText, workId: idOrNull, handout: isFlag },
  discussion: { title: isText, workId: idOrNull, settled: isFlag },
  comment: { onKind: (v) => v === 'shared-annotation' || v === 'page' || v === 'discussion', on: isId, text: isText },
  session: { workId: isId, date: isText, presenterId: idOrNull, handoutPageId: idOrNull, archived: isFlag, questions: strings },
};

/** Shared work with its author and date, or only the news that it is gone, which then says nothing else. */
function readTalk(v: Record<string, unknown>, body: Record<string, unknown>): boolean {
  if (!isId(v.projectId)) return false;
  if (v.withheld !== undefined) return v.withheld === true && v.deleted === true && Object.keys(body).length === 0;
  return isId(v.authorId) && isText(v.createdAt) && (v.removedBy === undefined || isId(v.removedBy)) && Object.entries(TALK_FIELDS[v.kind as TalkKind]).every(([k, ok]) => Object.hasOwn(body, k) && ok(body[k]))
    // A page may hold an idea (D-148, ADR 0061). A page whose idea is not one fails this check, and with it the
    // answer that carried it, as any record of the wrong shape does; parts a later version adds to an idea are let by.
    && (v.kind !== 'page' || !Object.hasOwn(body, 'idea') || isSharedIdea(body.idea, isId, true));
}

/** A record the interface can show: the fields it reads have the types it expects. */
export function readView(v: unknown): ServerView | null {
  if (!isObject(v) || !isId(v.id) || !isVersion(v.version) || typeof v.deleted !== 'boolean' || !isObject(v.body) || !idOrNull(v.projectId)) return null;
  if (v.restoredFrom !== undefined && !isVersion(v.restoredFrom)) return null;
  if (v.restoredBody !== undefined && v.restoredBody !== null && !isObject(v.restoredBody)) return null;
  if (isTalkKind(String(v.kind))) return readTalk(v, v.body) ? (v as unknown as ServerView) : null;
  const b = v.body;
  const has = (k: string) => Object.hasOwn(b, k);
  const ok =
    v.kind === 'work'
      ? typeof b.title === 'string' && TEXT_FIELDS.every((k) => !has(k) || typeof b[k] === 'string') && (!has('year') || b.year === null || Number.isInteger(b.year)) &&
        (!has('keyAliases') || strings(b.keyAliases)) &&
        ['authors', 'editors'].every((k) => !has(k) || (Array.isArray(b[k]) && (b[k] as unknown[]).every((a) => isObject(a) && typeof a.given === 'string' && typeof a.family === 'string')))
      : v.kind === 'membership'
        ? isId(b.workId) && idOrNull(b.collectionId ?? null) && isId(v.projectId)
        : v.kind === 'collection' && typeof b.name === 'string' && idOrNull(b.parentId ?? null) && isId(v.projectId);
  return ok ? (v as unknown as ServerView) : null;
}

/** A page, or null if any of it is not understood. Kinds a later version added are passed over (`SyncStore.cursor`). */
export function readPage(v: unknown): { records: ServerView[]; cursor: string; more: boolean; scope: unknown; restored: RestoreTold | null } | null {
  if (!isObject(v) || !Array.isArray(v.records) || typeof v.cursor !== 'string' || !v.cursor || v.cursor.length > CURSOR_MAX || typeof v.more !== 'boolean') return null;
  const records: ServerView[] = [];
  for (const r of v.records) {
    if (isObject(r) && typeof r.kind === 'string' && !(SYNC_KINDS as readonly string[]).includes(r.kind)) continue;
    const view = readView(r);
    if (!view) return null;
    records.push(view);
  }
  const { restored } = v;
  if (restored !== undefined && !(isObject(restored) && isVersion(restored.floor) && isDate(restored.at) && isDate(restored.backupAt) && (restored.removed === undefined || (Array.isArray(restored.removed) && restored.removed.every(isId))))) return null;
  return { records, cursor: v.cursor, more: v.more, scope: v.scope, restored: (restored as RestoreTold | undefined) ?? null };
}

/** Words asked for by themselves, or null if any of it is not understood. `restored`: the restore this server has gone through. */
export function readSaid(v: unknown): { records: ServerView[]; next: number | null; restored: number } | null {
  if (!isObject(v) || !Array.isArray(v.records) || !(v.next === null || isVersion(v.next)) || !(v.restored === undefined || isVersion(v.restored))) return null;
  const records = v.records.map(readView);
  return records.every((r) => r !== null && isTalkKind(r.kind)) ? { records: records as ServerView[], next: v.next as number | null, restored: (v.restored as number | undefined) ?? 0 } : null;
}

/** The answers to the operations sent, or null if any is not one of them or not understood. */
export function readAnswers(v: unknown, ops: readonly PushOp[]): ServerAnswer[] | null {
  if (!isObject(v) || !Array.isArray(v.answers)) return null;
  const sent = new Map(ops.map((o) => [o.opId, o]));
  const out: ServerAnswer[] = [];
  for (const a of v.answers) {
    const op = isObject(a) && typeof a.opId === 'string' ? sent.get(a.opId) : undefined;
    if (!op || !isObject(a)) return null;
    const opId = op.opId;
    sent.delete(opId);
    if (a.status === 'accepted' || a.status === 'duplicate') {
      if (!isVersion(a.version)) return null;
      out.push({ opId, status: a.status, version: a.version });
    } else if (a.status === 'conflict') {
      const current = readView(a.current);
      if (!current || current.id !== op.id) return null;
      // The server has something of another kind under this identifier: no later exchange changes that, so the change
      // waits for the person instead of stopping every exchange (review M23-08).
      if (current.kind !== op.kind) {
        out.push({ opId, status: 'invalid', reason: 'Something else in the group already has this identifier. Tell whoever runs the server if it stays.' });
        continue;
      }
      out.push({ opId, status: 'conflict', current });
    } else if (a.status === 'forbidden' || a.status === 'invalid') {
      out.push({ opId, status: a.status, reason: typeof a.reason === 'string' ? a.reason.slice(0, 500) : 'The server refused this change.' });
    } else if (a.status === 'not-found' || a.status === 'retry') {
      out.push({ opId, status: a.status });
    } else return null;
  }
  return out;
}
