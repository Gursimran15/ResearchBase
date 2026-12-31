import { type DeletedThere, deferDependents, isTalkKind, localData, planPush, readAnswer, SYNC_KINDS, TALK_KINDS, takePulled, type LocalRecord, type PushOp, type QueuedChange, type ServerAnswer, type ServerView, type SyncKind } from '@researchbase/domain/sync/client';
import { sameValue, type FieldConflict } from '@researchbase/domain/sync/merge';
import { transaction, type Db } from '../db/sqlite';
import { uuidv7 } from '../ids';
import type { RecordStore } from './records';

/**
 * What a group workspace keeps on this computer to synchronize its records (V02_PLAN increment 9, ADR 0017), over the
 * workspace's own database. The rules are the domain's (`sync/client.ts`); this store applies them, each step in one
 * transaction, so an interruption repeats work and never loses or doubles a change:
 *
 * - **Sent exactly once.** Operations are written down before they are sent (`nextPush`). Until each is answered, the
 *   same operations are sent again, word for word: the server takes an identifier only for the same change, so a
 *   change merged or edited meanwhile must not go out under an identifier already used. Nothing is pulled while an
 *   operation waits for its answer (`inFlight`).
 * - **Nothing refused is dropped.** A refused change stays in the outbox, held with its reason, and the record keeps
 *   its text: what is pulled is merged under it. It goes again when the record is changed again or on request.
 * - **A deletion is not undone by an edit (D-42).** A record deleted on the server while it was changed here is
 *   marked; its changes are held until the person restores it or lets it go.
 * - **What is locked waits (ADR 0011).** Changes of records in projects this member cannot use now are set aside
 *   (`quarantined`): never sent, never shown, and back in the queue if the project is given back.
 * - **A restored server is asked first (ADR 0022).** Nothing is sent to it before all it holds was taken in. What is
 *   newer here than its backup is kept and held for the person; others' words it lacks leave, as only they can send them.
 */

/** Queued changes looked at for one push; widened only when none of them can be sent. */
const WINDOW = 2_000;
/** Enough to tell the person; a server that sends more of them is not worth a longer list. */
const PASSED_OVER_MAX = 100;
/** The conflicts a folder group's link found between a record's heads (R6-4c-01), by id. */
const HEAD_CONFLICTS = 'folder-head-conflicts';
const OPEN_CONFLICTS = 'sync_conflict c join record r on r.id = c.record_id where c.resolved_at is null and r.deleted_at is null';

/** A paper needs these to be shown; another program may leave them out of what it sends. */
const WORK_DEFAULTS = { entryType: 'misc', authors: [], year: null, venue: '', abstract: '', citationKey: '', keyAliases: [], keySource: 'researchbase', status: 'unknown' } as const;

export interface HeldChange {
  id: number;
  kind: 'refused' | 'deleted-there' | 'restored';
  reason: string;
  at: string;
  recordIds: string[];
}

export interface OpenConflict extends FieldConflict {
  id: number;
  recordId: string;
  at: string;
}

/** A paper that is on no server and in no project: it goes nowhere until it gets a place. */
const PLACELESS = `(outbox.type = 'work' and not exists (select 1 from sync_base b where b.record_id = outbox.record_id)
  and outbox.record_id not in (select json_extract(m.data, '$.workId') from record m where m.type = 'membership' and m.deleted_at is null))`;

/** What a restored server says of it: no number from before is above `floor`. */
export interface RestoreTold { at: string; backupAt: string; floor: number; removed?: string[] }

export interface SyncCounts {
  /** Records with a change to send. */
  waiting: number;
  held: number;
  conflicts: number;
}

interface OutboxRow { seq: number; op_id: string; record_id: string }

export class SyncStore {
  constructor(
    private readonly db: Db,
    private readonly records: RecordStore,
    /** `memberId`: recorded as the owner of records that first arrive from the server. */
    private readonly opts: { workspaceId: string; memberId: string; now?: () => string },
  ) {}

  private now(): string {
    return (this.opts.now ?? (() => new Date().toISOString()))();
  }

  // ---------------------------------------------------------------- reading

  /** A synchronized record with what it last agreed with the server, or null (also for records that never synchronize). */
  local(id: string): LocalRecord | null {
    const r = this.records.get<Record<string, unknown>>(id, { includeDeleted: true });
    if (!r || !isSyncKind(r.meta.type)) return null;
    const b = this.db.prepare('select body, deleted, deleted_there, floor from sync_base where record_id = ?').get(id) as { body: string; deleted: number; deleted_there: number; floor: number } | undefined;
    return {
      id, kind: r.meta.type, data: r.data, deleted: r.meta.deletedAt !== null,
      serverVersion: b ? r.meta.serverVersion : null, base: b ? (JSON.parse(b.body) as Record<string, unknown>) : null, baseDeleted: b?.deleted === 1, deletedThere: b?.deleted_there === 1,
      ...(b && b.floor < this.takingFloor() ? { beforeRestore: true } : {}),
    };
  }

  /** Whether operations were sent whose answers never came. */
  inFlight(): boolean {
    return this.db.prepare('select 1 from sync_sent limit 1').get() !== undefined;
  }

  counts(): SyncCounts {
    const n = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    return {
      waiting: n(`select count(distinct record_id) n from outbox where state = 'pending' and type in (${KIND_LIST}) and not ${PLACELESS}`),
      held: this.held().length,
      conflicts: this.conflicts().length,
    };
  }

  held(): HeldChange[] {
    const ids = this.db.prepare('select distinct record_id from outbox where held_by = ? order by record_id');
    return (this.db.prepare("select id, case when restored then 'restored' else kind end kind, reason, at from sync_held order by id").all() as unknown as Omit<HeldChange, 'recordIds'>[])
      .map((h) => ({ ...h, recordIds: (ids.all(h.id) as { record_id: string }[]).map((r) => r.record_id) }))
      // What a restore left is one entry for the whole group: without what this member cannot use now.
      .map((h) => (h.kind === 'restored' ? { ...h, recordIds: h.recordIds.filter((id) => !this.hidden.has(id)) } : h))
      .filter((h) => h.recordIds.length > 0 && !h.recordIds.some((id) => this.hidden.has(id)));
  }

  /**
   * Fields changed both here and on the server: the server's value stands, and ours is kept until the person has seen
   * it. One of a record in Trash asks nothing until the record is restored. `theirs` is the field as it is now: later
   * values from the server replace it (`follow`), and a field the person has edited since asks nothing any more
   * (review M23-06).
   */
  conflicts(): OpenConflict[] {
    return (this.db.prepare(`select c.id, c.record_id, c.field, c.base, c.mine, c.theirs, c.at from ${OPEN_CONFLICTS} order by c.id`).all() as unknown as
      { id: number; record_id: string; field: string; base: string; mine: string; theirs: string; at: string }[])
      .map((c) => ({ id: c.id, recordId: c.record_id, field: c.field, at: c.at, base: unpack(c.base), mine: unpack(c.mine), theirs: unpack(c.theirs) }))
      .filter((c) => !this.hidden.has(c.recordId) && sameValue(this.records.get<Record<string, unknown>>(c.recordId)?.data[c.field], c.theirs));
  }

  // ---------------------------------------------------------------- sending

  /** The operations to send now: those still unanswered, unchanged; else the next ones, written down before they go. */
  nextPush(): PushOp[] {
    return transaction(this.db, () => {
      const sent = this.db.prepare('select op from sync_sent order by position').all() as { op: string }[];
      if (sent.length) return sent.map((s) => JSON.parse(s.op) as PushOp);
      this.agreeDeletions();
      this.wakeRefused();
      for (let window = WINDOW; ; window *= 4) {
        const rows = this.db.prepare(`select seq, op_id, record_id from outbox where state = 'pending' and type in (${KIND_LIST}) order by seq limit ?`).all(window) as unknown as OutboxRow[];
        const seen = new Map<string, LocalRecord | null>();
        const recordOf = (id: string) => {
          if (!seen.has(id)) seen.set(id, this.local(id));
          return seen.get(id)!;
        };
        const plan = planPush(rows.map((r): QueuedChange => ({ seq: r.seq, opId: r.op_id, recordId: r.record_id })), recordOf);
        this.dropChanges(plan.settled);
        for (const h of plan.held) this.holdRecord(h.recordId);
        for (const u of plan.unsendable) this.hold(u.changes, 'refused', u.reason);
        if (!plan.ops.length && rows.length === window) continue;
        const insert = this.db.prepare('insert into sync_sent(op_id, op, covers, sent_at) values (?, ?, ?, ?)');
        for (const op of plan.ops) insert.run(op.opId, JSON.stringify(op), JSON.stringify(plan.covers[op.opId]), this.now());
        return plan.ops;
      }
    });
  }

  /** The restore whose state was taken in whole, as every push tells the server; 0: none. */
  restoreTaken(): number {
    return Number(this.meta('sync_floor') ?? 0);
  }

  /** The restore whose state is being taken in, or was. */
  takingFloor(): number {
    return Number(this.meta('sync_floor_next') ?? this.restoreTaken());
  }

  /** The server was restored since these were sent: it knows none of them. They wait again, for a later push. */
  forgetSent(): void {
    this.db.prepare('delete from sync_sent').run();
  }

  /** Takes the server's answers to operations sent. Operations without an answer stay to be sent again. */
  applyAnswers(answers: readonly ServerAnswer[]): void {
    transaction(this.db, () => {
      const sent = (this.db.prepare('select op, covers from sync_sent order by position').all() as { op: string; covers: string }[])
        .map((s) => ({ op: JSON.parse(s.op) as PushOp, covers: JSON.parse(s.covers) as number[] }));
      const byId = new Map(sent.map((s) => [s.op.opId, s]));
      for (const a of deferDependents(sent.map((s) => s.op), answers)) {
        // To be sent again: exactly as it was.
        if (a.status === 'retry') continue;
        this.db.prepare('delete from sync_sent where op_id = ?').run(a.opId);
        const { op, covers } = byId.get(a.opId)!;
        this.take(a, op, covers);
      }
    });
  }

  private take(raw: ServerAnswer, op: PushOp, covers: number[]): void {
    const local = this.local(op.id);
    if (!local) {
      this.dropChanges(covers);
      return;
    }
    const answer: ServerAnswer = raw.status === 'conflict' ? { ...raw, current: complete(raw.current) } : raw;
    const out = readAnswer(answer, op, local);
    switch (out.kind) {
      case 'later':
        return;
      case 'quarantined':
        this.hold(covers, 'refused', out.reason);
        return;
      case 'deleted-there':
        this.keepDeletedThere(op.id, local, out);
        return;
      case 'agreed':
        this.dropChanges(covers);
        this.setBase(op.id, out.serverVersion, out.base, out.baseDeleted, false);
        this.dropNewer(op.id);
        if (out.place) this.setBase(out.place.id, out.place.serverVersion, out.place.base, false, false);
        if (out.pending && !this.waiting(op.id)) this.records.queueAgain(op.id);
        return;
      case 'rebased':
        // The paper is there already, so its first place did not go with it: the place stays queued, to go alone.
        this.dropChanges(op.place ? covers.filter((seq) => this.recordOfChange(seq) !== op.place!.id) : covers);
        this.write(op.id, local, out.data, out.deleted, out.serverVersion);
        this.setBase(op.id, out.serverVersion, out.base, out.baseDeleted, false);
        this.noteConflicts(op.id, out.conflicts);
        if (out.pending) this.records.queueAgain(op.id);
        return;
    }
  }

  // ---------------------------------------------------------------- receiving

  /** Where the next pull starts; null for the beginning, also once this version synchronizes kinds an earlier one passed over. */
  cursor(): string | null {
    const c = this.meta('sync_cursor');
    return c !== null && this.meta('sync_kinds') === KINDS_KEY ? c : null;
  }

  resetCursor(): void {
    this.db.prepare("delete from meta where key = 'sync_cursor'").run();
  }

  /**
   * Takes one page of records and the position after it, together (SYNC_PROTOCOL "Pull"). `first`: what the same answer
   * said about access. It comes before the records, so a paper that is removed with one project and sent again for
   * another is here in the end. `from`: where this page was asked for. False when everything was asked for again while it
   * was on its way: the position is not moved, so that is not lost (review M30-02).
   */
  applyPage(views: readonly ServerView[], cursor: string, first?: () => void, page: { more: boolean; restored?: RestoreTold | null } = { more: true }, from: string | null = this.cursor()): boolean {
    const { hidden } = this;
    try {
      return transaction(this.db, () => {
        if (this.inFlight()) throw new Error('operations sent are still unanswered: nothing is pulled before they are');
        const goesOn = this.cursor() === from;
        first?.();
        const { restored } = page;
        if (restored && restored.floor > this.takingFloor()) {
          this.setMeta('sync_floor_next', String(restored.floor));
          // A computer that had nothing yet has nothing to be told (review M28-08).
          if (this.db.prepare('select 1 from sync_base limit 1').get()) this.setMeta('sync_restored', JSON.stringify({ at: restored.at, backupAt: restored.backupAt }));
        }
        for (const raw of views) this.takeView(complete(raw));
        if (!page.more) this.endRestore(restored?.removed ?? []);
        if (goesOn) {
          this.setMeta('sync_cursor', cursor);
          this.setMeta('sync_kinds', KINDS_KEY);
        }
        return goesOn;
      });
    } catch (e) {
      // Undone with the rest (review M26-07).
      this.hidden = hidden;
      throw e;
    }
  }

  private takeView(view: ServerView): void {
    const here = this.db.prepare('select type from record where id = ?').get(view.id) as { type: string } | undefined;
    if (here && here.type !== view.kind) {
      this.passOver(view);
      return;
    }
    const local = this.local(view.id);
    // What a program left out of the paper is filled in here as in the server's state, so it does not look like our change.
    if (local?.beforeRestore && local.kind === 'work') local.data = { ...WORK_DEFAULTS, ...local.data };
    const out = takePulled(view, local, this.waiting(view.id));
    switch (out.kind) {
      case 'ignore':
        return;
      case 'replace':
        if (view.withheld) {
          this.eraseCommentsOn(view.id);
          if (local) this.leavesDisk();
        }
        this.write(view.id, local ?? { kind: view.kind }, out.data, out.deleted, out.serverVersion);
        this.setBase(view.id, out.serverVersion, out.base, view.deleted, false);
        this.noteConflicts(view.id, out.conflicts);
        this.dropRecordChanges(view.id);
        return;
      case 'merge':
        this.write(view.id, local!, out.data, local!.deleted, out.serverVersion);
        this.setBase(view.id, out.serverVersion, out.base, false, false);
        this.noteConflicts(view.id, out.conflicts);
        if (!out.pending) this.dropRecordChanges(view.id);
        // It was marked as deleted on the server, and someone restored it there: ours may go again.
        else this.release(view.id, 'deleted-there');
        return;
      case 'deleted-there':
        if (view.withheld) this.eraseCommentsOn(view.id);
        // Agreed with the server before it was restored, so nothing of it was waiting.
        if (!this.waiting(view.id)) this.records.queueAgain(view.id);
        this.keepDeletedThere(view.id, local!, out);
        return;
      case 'newer-here':
        if (!this.maySendAgain(local!)) {
          this.write(view.id, local!, localData(view, local!.data), false, out.serverVersion);
          this.setBase(view.id, out.serverVersion, out.base, false, false);
          this.dropRecordChanges(view.id);
          return;
        }
        this.write(view.id, local!, out.data, local!.deleted, out.serverVersion);
        this.setBase(view.id, out.serverVersion, out.base, false, false);
        this.noteConflicts(view.id, out.conflicts);
        this.holdNewer(view.id);
        return;
    }
  }

  // ---------------------------------------------------------------- a restored server

  /** What others wrote under their name is theirs to send again; a removal that was not sent is this member's. */
  private maySendAgain(r: LocalRecord): boolean {
    return (r.kind !== 'comment' && r.kind !== 'shared-annotation') || r.data.authorId === this.opts.memberId || (r.deleted && this.waiting(r.id));
  }

  /**
   * All the restored server holds has come. What was agreed with it before and did not come, it does not have: made
   * after the backup. It is as if it had never been sent, and held. Others' words are theirs to send: they stay to be
   * read, marked as `lost`, and nothing can be done with them here but to let them go (review M28-04). What belongs to
   * a paper that was made and deleted since, or that the server has as deleted, has nothing to go with, and is let go.
   * Records of projects this member cannot use now are left until that is settled. `removed`: words that were taken back before the server was restored.
   */
  private endRestore(removed: readonly string[]): void {
    const floor = this.takingFloor();
    if (!floor) return;
    for (const id of this.meta('sync_floor_next') === null ? [] : removed) {
      const local = this.local(id);
      if (!local || local.deleted || !isTalkKind(local.kind)) continue;
      // Its author was changing it: their words are held for their decision below, as without a restore (review M29-02).
      if (local.data.authorId === this.opts.memberId && this.db.prepare('select 1 from outbox where record_id = ? limit 1').get(id)) continue;
      this.eraseCommentsOn(id);
      this.dropRecordChanges(id);
      this.records.erase([id]);
      this.leavesDisk();
    }
    const lacking: string[] = [];
    const rows = this.db.prepare('select record_id id from sync_base where floor < ?').all(floor) as { id: string }[];
    for (const { id } of rows) {
      if (this.hidden.has(id)) continue;
      const local = this.local(id)!;
      if (!local.deleted && isTalkKind(local.kind) && local.data.authorId !== this.opts.memberId) {
        this.dropRecordChanges(id);
        this.db.prepare('delete from sync_base where record_id = ?').run(id);
        this.db.prepare("update record set server_version = null, base_server_version = null, data = json_set(data, '$.lost', json('true')) where id = ?").run(id);
        continue;
      }
      this.db.prepare('delete from sync_base where record_id = ?').run(id);
      this.db.prepare('update record set server_version = null, base_server_version = null where id = ?').run(id);
      lacking.push(id);
    }
    for (const id of lacking) {
      const local = this.local(id)!;
      const paper = typeof local.data.workId === 'string' ? this.local(local.data.workId) : undefined;
      if (local.deleted) this.dropRecordChanges(id);
      else if (paper === null || paper?.baseDeleted || (paper?.deleted && paper.serverVersion === null)) this.letGo(id);
      else this.holdNewer(id);
    }
    this.dropEmptyGroups();
    this.setMeta('sync_floor', String(floor));
    this.db.prepare("delete from meta where key = 'sync_floor_next'").run();
  }

  /** The restore the person has not been told of yet, or null; `waits` and `lost` as they are now. */
  restoredTold(): { at: string; backupAt: string; waits: boolean; lost: number } | null {
    const told = JSON.parse(this.meta('sync_restored') ?? 'null') as { at: string; backupAt: string } | null;
    if (!told) return null;
    const marked = this.db.prepare(`select id from record where type in (${TALK_KINDS.map((k) => `'${k}'`).join(', ')}) and json_extract(data, '$.lost') = 1`).all() as { id: string }[];
    const lost = marked.filter((r) => !this.hidden.has(r.id)).length;
    return { at: told.at, backupAt: told.backupAt, waits: this.db.prepare('select 1 from outbox o join sync_held h on h.id = o.held_by where h.restored = 1 limit 1').get() !== undefined, lost };
  }

  seenRestored(): void {
    this.db.prepare("delete from meta where key = 'sync_restored'").run();
  }

  /** Holds a record with something the backup does not have, with all others of them: one decision for all. */
  private holdNewer(id: string): void {
    this.records.queueAgain(id);
    const open = this.db.prepare('select id from sync_held where restored = 1').get() as { id: number } | undefined;
    const group = open?.id ?? Number(this.db.prepare("insert into sync_held(kind, reason, at, restored) values ('refused', ?, ?, 1)")
      .run('The group’s server was restored from a backup that does not have this.', this.now()).lastInsertRowid);
    this.db.prepare("update outbox set state = 'held', held_by = ? where record_id = ?").run(group, id);
  }

  /** A record the server has taken since has nothing newer to decide. */
  private dropNewer(id: string): void {
    this.db.prepare('delete from outbox where record_id = ? and held_by in (select id from sync_held where restored = 1)').run(id);
    this.dropEmptyGroups();
  }

  /**
   * What was said about words that were removed leaves with them (review M27-01); the server sends it again when they
   * come back. A comment of this person's that was not sent stays.
   */
  private eraseCommentsOn(id: string): void {
    const rows = this.db.prepare("select id from record where type = 'comment' and json_extract(data, '$.on') = ? and id not in (select record_id from outbox)").all(id) as { id: string }[];
    if (!rows.length) return;
    this.records.erase(rows.map((r) => r.id));
    this.leavesDisk();
  }

  /**
   * Words that were taken back are gone from the database, and the journal still holds them: it is emptied after this
   * step, or at the next start when that does not come (`GroupWorkspace.settle`).
   */
  private leavesDisk(): void {
    this.setMeta('clear-disk', 'true');
  }

  /** Ours stays, merged with what others changed before they deleted it, and is held for the person's decision. */
  private keepDeletedThere(id: string, local: LocalRecord, out: DeletedThere): void {
    this.write(id, local, out.data, false, out.serverVersion);
    this.setBase(id, out.serverVersion, out.base, true, true);
    this.noteConflicts(id, out.conflicts);
    this.holdRecord(id);
  }

  /**
   * A record of the server whose identifier something else has here. Neither may be written over the other, and one
   * such record must not stop every later one: it is left out, and noted (review M22-02).
   */
  private passOver(view: ServerView): void {
    const list = this.passedOver().filter((p) => p.id !== view.id);
    if (list.length < PASSED_OVER_MAX) list.push({ id: view.id, kind: view.kind });
    this.setMeta('sync_passed_over', JSON.stringify(list.sort((a, b) => (a.id < b.id ? -1 : 1))));
  }

  /** Records of the server that are not shown here because something else has their identifier. */
  passedOver(): { id: string; kind: string }[] {
    return JSON.parse(this.meta('sync_passed_over') ?? '[]') as { id: string; kind: string }[];
  }

  // ---------------------------------------------------------------- access

  /** Records in projects this member cannot use now, and papers with no place in another. */
  private hidden: ReadonlySet<string> = new Set();

  private placed(): { id: string; project: string; work: string | null; live: number }[] {
    // Only a place keeps a paper here; what was said about it belongs to its project alone.
    return this.db.prepare(`select id, json_extract(data, '$.projectId') project, case type when 'membership' then json_extract(data, '$.workId') end work, deleted_at is null live
      from record where type in (${PLACED})`).all() as unknown as { id: string; project: string; work: string | null; live: number }[];
  }

  /** Sets aside what waits to be sent for projects that are not `usable`, and puts back what waited for one that is again. */
  lock(usable: (projectId: string) => boolean): void {
    transaction(this.db, () => {
      const away = new Set<string>();
      const stays = new Set<string>();
      const papers = new Set<string>();
      for (const p of this.placed()) {
        const ok = usable(p.project);
        if (!ok) away.add(p.id);
        if (p.work && p.live) (ok ? stays : papers).add(p.work);
      }
      for (const w of papers) if (!stays.has(w)) away.add(w);
      this.hidden = away;
      const set = this.db.prepare('update outbox set state = ? where record_id = ? and state = ?');
      for (const { id, state } of this.db.prepare("select distinct record_id id, state from outbox where state in ('pending', 'quarantined')").all() as { id: string; state: string }[]) {
        const to = away.has(id) ? 'quarantined' : 'pending';
        if (to !== state) set.run(to, id, state);
      }
    });
  }

  /**
   * Removes the records of projects whose end the server confirmed: their places, folders and shared work, and the papers that are in
   * no project that `stays`. Returns, per project, how many records had changes that were not sent. `papers` is told
   * which papers go.
   */
  purge(projects: ReadonlySet<string>, stays: (projectId: string) => boolean, papers?: (ids: string[]) => void): Map<string, number> {
    return transaction(this.db, () => {
      const placed = this.placed();
      const elsewhere = new Set(placed.flatMap((p) => (p.work && p.live && !projects.has(p.project) && stays(p.project) ? [p.work] : [])));
      const gone = new Map<string, string>();
      const works = new Set<string>();
      for (const p of placed) {
        if (!projects.has(p.project)) continue;
        gone.set(p.id, p.project);
        if (!p.work || elsewhere.has(p.work)) continue;
        gone.set(p.work, p.project);
        works.add(p.work);
      }
      if (works.size) papers?.([...works]);
      const unsent = new Map([...projects].map((p) => [p, 0]));
      for (const { id } of this.db.prepare('select distinct record_id id from outbox').all() as { id: string }[]) {
        const project = gone.get(id);
        if (project !== undefined) unsent.set(project, unsent.get(project)! + 1);
      }
      this.records.erase([...gone.keys()]);
      this.dropEmptyGroups();
      return unsent;
    });
  }

  /**
   * Takes papers and words off this computer that it does not keep (ADR 0024): the server has them, and is not told. One
   * with a change or a decision still open stays, and so does its paper; and what others wrote that the restored server
   * lacks. Returns what went. Nothing while the state of a restored server is being taken in.
   */
  letGoOf(works: ReadonlySet<string>, words: ReadonlySet<string>): string[] {
    if (this.inFlight() || this.takingFloor() > this.restoreTaken()) return [];
    return transaction(this.db, () => {
      const open = new Set((this.db.prepare(`select record_id id from outbox union select record_id from sync_conflict where resolved_at is null union select record_id from sync_base where deleted_there = 1
        union select id from record where json_extract(data, '$.lost')`).all() as { id: string }[]).map((r) => r.id));
      const of = this.db.prepare("select id, json_extract(data, '$.workId') work, json_extract(data, '$.on') \"on\" from record where id in (select value from json_each(?))");
      // What still waits needs the paper it is about, and the words it answers.
      for (let more = [...open]; more.length; ) {
        more = (of.all(JSON.stringify(more)) as { id: string; work: string | null; on: string | null }[]).flatMap((r) => [r.work, r.on].filter((x): x is string => x !== null && !open.has(x)));
        for (const id of more) open.add(id);
      }
      const here = (this.db.prepare('select id from record where id in (select value from json_each(?))').all(JSON.stringify([...works, ...words])) as { id: string }[]).map((r) => r.id);
      const gone = here.filter((id) => !open.has(id));
      if (gone.length) this.records.erase(gone);
      return gone;
    });
  }

  /** Takes in words asked for by themselves, outside the order in which changes come: the position stays where it is. */
  takeSaid(views: readonly ServerView[]): void {
    transaction(this.db, () => {
      if (this.inFlight()) throw new Error('operations sent are still unanswered: nothing is taken in before they are');
      for (const raw of views) this.takeView(complete(raw));
    });
  }

  /** How many records have changes that were not sent, whatever they wait for. */
  unsent(): number {
    return (this.db.prepare('select count(distinct record_id) n from outbox').get() as { n: number }).n;
  }

  // ---------------------------------------------------------------- the person's decisions

  /** Sends a refused change again, as it is now. */
  retry(heldId: number): void {
    transaction(this.db, () => {
      const h = this.db.prepare('select kind from sync_held where id = ?').get(heldId) as { kind: string } | undefined;
      if (h?.kind !== 'refused') throw new Error('only a refused change is sent again');
      this.releaseGroup(heldId);
    });
  }

  /** Lets held changes go: the records take the server's state; one the server never had goes to Trash. */
  discard(heldId: number): void {
    transaction(this.db, () => {
      const ids = (this.db.prepare('select distinct record_id from outbox where held_by = ?').all(heldId) as { record_id: string }[]).map((r) => r.record_id);
      for (const id of ids) {
        if (this.hidden.has(id)) continue;
        const local = this.local(id);
        if (local && (local.serverVersion === null || !local.base)) {
          this.letGo(id);
        } else if (local?.data.gone) {
          // Removed by its author or a moderator: nothing it said is kept here, as if it had not been changed.
          const { authorId, createdAt, projectId } = local.data;
          this.write(id, local, { authorId, createdAt, projectId, withheld: true }, true, local.serverVersion!);
          this.setBase(id, local.serverVersion!, {}, true, false);
          this.leavesDisk();
        } else if (local) {
          const projectId = typeof local.data.projectId === 'string' ? local.data.projectId : null;
          const data = localData({ kind: local.kind, id, projectId, version: local.serverVersion!, deleted: local.baseDeleted, body: { ...local.base } }, local.data);
          this.write(id, local, data, local.baseDeleted, local.serverVersion!);
          this.setBase(id, local.serverVersion!, local.base!, local.baseDeleted, false);
        }
        this.dropRecordChanges(id);
      }
    });
  }

  /** Trashes a record the server never had, and what was said under it, which waited for it and could never be sent (review M27-05). */
  private letGo(id: string): void {
    const local = this.local(id);
    if (!local || local.serverVersion !== null) return;
    if (!local.deleted) this.records.remove(id);
    this.dropRecordChanges(id);
    const under = this.db.prepare(`select distinct r.id, r.type, r.data from outbox o join record r on r.id = o.record_id
      where r.deleted_at is null and (json_extract(r.data, '$.on') = ? or json_extract(r.data, '$.handoutPageId') = ?)`).all(id, id) as { id: string; type: string; data: string }[];
    for (const u of under) {
      if (u.type === 'comment') this.letGo(u.id);
      // A reading session goes without the page that was to be its handout.
      else if (u.type === 'session') this.records.put(u.type, { ...(JSON.parse(u.data) as object), handoutPageId: null }, { id: u.id, ownerId: this.opts.memberId });
    }
  }

  /** Restores a record that was deleted on the server while it was changed here; our changes follow as an edit. */
  restoreThere(id: string): void {
    transaction(this.db, () => {
      const b = this.db.prepare('select deleted_there from sync_base where record_id = ?').get(id) as { deleted_there: number } | undefined;
      if (!b?.deleted_there) throw new Error('this record was not deleted on the server');
      this.db.prepare('update sync_base set deleted_there = 0 where record_id = ?').run(id);
      // A new identifier: the one held was already answered.
      this.dropRecordChanges(id);
      this.records.queueAgain(id);
    });
  }

  /** The person has seen a conflict. To take their own value they change the record, like any edit. */
  /**
   * Conflicts a folder group's link found between heads (D-181): noted once for each record, as a merge's are; a record
   * whose heads became one again has its open ones closed, as the change that joined them settled them.
   */
  noteHeads(found: { open: ReadonlyMap<string, readonly FieldConflict[]>; settled: ReadonlySet<string> }): void {
    if (!found.open.size && !found.settled.size) return;
    transaction(this.db, () => {
      // Only conflicts found between heads are settled when the heads become one, or replaced by those found anew. A
      // change refused as out of date, or merged under one still to be sent, is the person's to decide whatever the
      // record's heads do (R6-4c-01). Kept by id in `meta`, so the database's schema is unchanged.
      const heads = new Set((JSON.parse(this.meta(HEAD_CONFLICTS) ?? '[]') as number[]).filter(Number.isSafeInteger));
      const close = (id: string) => {
        for (const c of this.db.prepare('select id from sync_conflict where record_id = ? and resolved_at is null').all(id) as { id: number }[]) if (heads.has(c.id)) this.resolveConflict(c.id);
      };
      for (const id of found.settled) close(id);
      for (const [id, conflicts] of found.open) {
        if (!this.local(id)) continue;
        close(id);
        for (const n of this.noteConflicts(id, conflicts)) heads.add(n);
      }
      const open = new Set((this.db.prepare('select id from sync_conflict where resolved_at is null').all() as { id: number }[]).map((c) => c.id));
      this.setMeta(HEAD_CONFLICTS, JSON.stringify([...heads].filter((n) => open.has(n)).sort((x, y) => x - y)));
    });
  }

  resolveConflict(conflictId: number): void {
    this.db.prepare('update sync_conflict set resolved_at = ? where id = ? and resolved_at is null').run(this.now(), conflictId);
  }

  // ---------------------------------------------------------------- inside

  private write(id: string, local: Pick<LocalRecord, 'kind'> & Partial<LocalRecord>, data: Record<string, unknown>, deleted: boolean, serverVersion: number): void {
    // What does not travel is filled in once, when the record first arrives.
    if (local.data) this.follow(id, local.data, data);
    const full = local.data ? data : { ...homeFields(local.kind, this.opts.workspaceId, this.now()), ...data };
    this.records.applyRemote(local.kind, id, full, { ownerId: this.opts.memberId, deleted, serverVersion });
  }

  private setBase(id: string, version: number, body: object, deleted: boolean, deletedThere: boolean): void {
    this.db.prepare('update record set server_version = ?, base_server_version = ? where id = ?').run(version, version, id);
    this.db.prepare(`insert into sync_base(record_id, body, deleted, deleted_there, floor) values (?, ?, ?, ?, ?)
      on conflict(record_id) do update set body = excluded.body, deleted = excluded.deleted, deleted_there = excluded.deleted_there, floor = excluded.floor`)
      .run(id, JSON.stringify(body), deleted ? 1 : 0, deletedThere ? 1 : 0, this.takingFloor());
  }

  /** Whether a change of this record is still to be sent, held ones included: its text is never replaced by a pull. */
  private waiting(id: string): boolean {
    return this.db.prepare('select 1 from outbox where record_id = ? limit 1').get(id) !== undefined;
  }

  private recordOfChange(seq: number): string | null {
    return (this.db.prepare('select record_id from outbox where seq = ?').get(seq) as { record_id: string } | undefined)?.record_id ?? null;
  }

  private dropChanges(seqs: readonly number[]): void {
    const del = this.db.prepare('delete from outbox where seq = ?');
    for (const s of seqs) del.run(s);
    this.dropEmptyGroups();
  }

  private dropRecordChanges(id: string): void {
    this.db.prepare('delete from outbox where record_id = ?').run(id);
    this.dropEmptyGroups();
  }

  private dropEmptyGroups(): void {
    this.db.prepare('delete from sync_held where not exists (select 1 from outbox where held_by = sync_held.id)').run();
  }

  private hold(seqs: readonly number[], kind: HeldChange['kind'], reason: string): void {
    const group = Number(this.db.prepare('insert into sync_held(kind, reason, at) values (?, ?, ?)').run(kind, reason, this.now()).lastInsertRowid);
    const set = this.db.prepare("update outbox set state = 'held', held_by = ? where seq = ?");
    for (const s of seqs) set.run(group, s);
    this.dropEmptyGroups();
  }

  /** Holds every change of a record deleted on the server. */
  private holdRecord(id: string): void {
    const seqs = (this.db.prepare('select seq from outbox where record_id = ?').all(id) as { seq: number }[]).map((r) => r.seq);
    this.hold(seqs, 'deleted-there', 'This was deleted for everyone while you changed it.');
  }

  /**
   * Held changes may go again, under new identifiers: the server may have answered the old ones and kept its answer
   * (a conflict), and refuses them for a change made against another version.
   */
  private releaseGroup(heldId: number): void {
    const free = this.db.prepare("update outbox set state = 'pending', held_by = null, op_id = ? where seq = ?");
    for (const { seq, id } of this.db.prepare('select seq, record_id id from outbox where held_by = ? order by seq').all(heldId) as { seq: number; id: string }[]) if (!this.hidden.has(id)) free.run(uuidv7(), seq);
    this.dropEmptyGroups();
  }

  private release(id: string, kind: HeldChange['kind']): void {
    const groups = this.db.prepare('select distinct h.id from sync_held h join outbox o on o.held_by = h.id where o.record_id = ? and h.kind = ? and h.restored = 0').all(id, kind) as { id: number }[];
    for (const g of groups) this.releaseGroup(g.id);
  }

  /** A refused change goes again once one of its records was changed again: the new change may be what it needed. */
  private wakeRefused(): void {
    const groups = this.db.prepare(`select distinct h.id from sync_held h join outbox o on o.held_by = h.id
      where h.kind = 'refused' and h.restored = 0 and exists (select 1 from outbox n where n.record_id = o.record_id and n.state = 'pending')`).all() as { id: number }[];
    for (const g of groups) this.releaseGroup(g.id);
  }

  /** A record marked as deleted there, and deleted here since: both agree, and nothing of it is held any more. */
  private agreeDeletions(): void {
    const ids = this.db.prepare('select b.record_id id from sync_base b join record r on r.id = b.record_id where b.deleted_there = 1 and r.deleted_at is not null').all() as { id: string }[];
    for (const { id } of ids) {
      this.dropRecordChanges(id);
      this.db.prepare('update sync_base set deleted_there = 0 where record_id = ?').run(id);
    }
  }

  /**
   * Open conflicts of a record the server's state is about to be written to: the value shown as the other's follows it.
   * One the person has edited past is settled by that edit, and one whose field now holds the person's value has
   * nothing left to decide.
   */
  private follow(id: string, before: Record<string, unknown>, after: Record<string, unknown>): void {
    const open = this.db.prepare('select id, field, mine, theirs from sync_conflict where record_id = ? and resolved_at is null').all(id) as { id: number; field: string; mine: string; theirs: string }[];
    for (const c of open) {
      const now = after[c.field];
      if (!sameValue(before[c.field], unpack(c.theirs)) || sameValue(now, unpack(c.mine))) this.resolveConflict(c.id);
      else if (!sameValue(now, unpack(c.theirs))) this.db.prepare('update sync_conflict set theirs = ? where id = ?').run(pack(now), c.id);
    }
  }

  private noteConflicts(id: string, conflicts: readonly FieldConflict[]): number[] {
    const add = this.db.prepare('insert into sync_conflict(record_id, field, base, mine, theirs, at) values (?, ?, ?, ?, ?, ?)');
    return conflicts.map((c) => Number(add.run(id, c.field, pack(c.base), pack(c.mine), pack(c.theirs), this.now()).lastInsertRowid));
  }

  private meta(key: string): string | null {
    return (this.db.prepare('select value from meta where key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.db.prepare('insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, value);
  }
}

const KIND_LIST = SYNC_KINDS.map((k) => `'${k}'`).join(', ');
const PLACED = SYNC_KINDS.filter((k) => k !== 'work').map((k) => `'${k}'`).join(', ');
const KINDS_KEY = [...SYNC_KINDS].sort().join(',');
const isSyncKind = (t: string): t is SyncKind => (SYNC_KINDS as readonly string[]).includes(t);

/** A value as JSON in an array, so an absent one (`[]`) differs from null. */
const pack = (v: unknown): string => JSON.stringify(v === undefined ? [] : [v]);
const unpack = (s: string): unknown => (JSON.parse(s) as unknown[])[0];

/** A paper from the server with the fields it needs to be shown; filled in the base too, so they never look like our change. */
function complete(view: ServerView): ServerView {
  return view.kind === 'work' ? { ...view, body: { ...WORK_DEFAULTS, ...view.body } } : view;
}

/** The fields that stay on this computer, for a record that first arrives from the server. */
function homeFields(kind: SyncKind, workspaceId: string, now: string): Record<string, unknown> {
  if (kind === 'work') return { workspaceId, tags: [], addedAt: now, addedBy: '', importedFrom: 'shared', hasBody: false, citationCount: null, topics: [] };
  if (kind === 'membership') return { addedBy: '', addedAt: now };
  return {};
}
