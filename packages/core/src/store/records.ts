import { uuidv7 } from '../ids';
import { transaction, type Db } from '../db/sqlite';

export type Visibility = 'private' | 'selected' | 'group';

/** The common fields every record carries from the first schema (DATA_MODEL, REQ-DATA-01). */
export interface RecordMeta {
  id: string;
  type: string;
  workspaceId: string;
  ownerId: string;
  visibility: Visibility;
  rev: number;
  baseRev: number | null;
  serverSeq: number | null;
  opId: string;
  serverVersion: number | null;
  baseServerVersion: number | null;
  deviceId: string;
  createdAt: string;
  changedAt: string;
  deletedAt: string | null;
  origin: string;
}

export interface StoredRecord<T> {
  meta: RecordMeta;
  data: T;
}

interface Row {
  id: string; type: string; workspace_id: string; owner_id: string; visibility: Visibility; rev: number; base_rev: number | null;
  server_seq: number | null; op_id: string; server_version: number | null; base_server_version: number | null; device_id: string;
  created_at: string; changed_at: string; deleted_at: string | null; origin: string; data: string;
}

const toRecord = <T,>(r: Row): StoredRecord<T> => ({
  meta: {
    id: r.id, type: r.type, workspaceId: r.workspace_id, ownerId: r.owner_id, visibility: r.visibility, rev: r.rev,
    baseRev: r.base_rev, serverSeq: r.server_seq, opId: r.op_id, serverVersion: r.server_version,
    baseServerVersion: r.base_server_version, deviceId: r.device_id, createdAt: r.created_at, changedAt: r.changed_at,
    deletedAt: r.deleted_at, origin: r.origin,
  },
  data: JSON.parse(r.data) as T,
});

export interface RecordContext {
  workspaceId: string;
  deviceId: string;
  /** Group workspaces record each change in the outbox for synchronization; the personal workspace never does. */
  synchronized: boolean;
  now?: () => string;
  /** Told of every record written or deleted (the core's projection cache); called inside the write's transaction. */
  onWrite?: (type: string, id: string) => void;
}

/**
 * All records of one workspace database. Every change gets a new immutable operation ID and a local revision;
 * deletion leaves a tombstone. In a synchronized workspace each change is also queued in the outbox, in the same
 * transaction, so a crash can never separate a change from its queued operation.
 */
/** A write to a record that was deleted meanwhile. */
export class DeletedRecordError extends Error {
  constructor() {
    super('This was deleted meanwhile.');
  }
}

export class RecordStore {
  constructor(private readonly db: Db, private readonly ctx: RecordContext) {}

  /** Compiled statements, reused: node:sqlite compiles on every prepare (review M2-02, bulk commands). */
  private readonly statements = new Map<string, ReturnType<Db['prepare']>>();
  private sql(text: string): ReturnType<Db['prepare']> {
    let s = this.statements.get(text);
    if (!s) this.statements.set(text, (s = this.db.prepare(text)));
    return s;
  }

  private now(): string { return (this.ctx.now ?? (() => new Date().toISOString()))(); }

  get<T>(id: string, opts: { includeDeleted?: boolean } = {}): StoredRecord<T> | null {
    const row = this.sql('select * from record where id = ?').get(id) as Row | undefined;
    if (!row || (row.deleted_at && !opts.includeDeleted)) return null;
    return toRecord<T>(row);
  }

  /** The live records of a type, identifier and document only, in identifier order (the projection's bulk read). */
  listData<T>(type: string): { id: string; data: T }[] {
    return (this.sql('select id, data from record where type = ? and deleted_at is null order by id').all(type) as { id: string; data: string }[])
      .map((r) => ({ id: r.id, data: JSON.parse(r.data) as T }));
  }

  list<T>(type: string, opts: { includeDeleted?: boolean; onlyDeleted?: boolean } = {}): StoredRecord<T>[] {
    const sql = opts.onlyDeleted
      ? 'select * from record where type = ? and deleted_at is not null order by id'
      : opts.includeDeleted ? 'select * from record where type = ? order by id' : 'select * from record where type = ? and deleted_at is null order by id';
    return (this.sql(sql).all(type) as unknown as Row[]).map((r) => toRecord<T>(r));
  }

  count(type: string): number {
    return (this.sql('select count(*) n from record where type = ? and deleted_at is null').get(type) as { n: number }).n;
  }

  /** Creates or updates a record. `data.id` is ignored; the record ID is `id` or a new UUIDv7. */
  /**
   * Writes a record. Writing a deleted record restores it, unless keepDeleted (background work on a paper in Trash).
   * In a synchronized workspace only `restore` does: someone else may have deleted it a moment ago, and a write from a
   * window still open would bring it back for everyone (review M22-05).
   */
  put<T extends object>(type: string, data: T, opts: { id?: string; ownerId: string; visibility?: Visibility; origin?: string; keepDeleted?: boolean; restore?: boolean }): StoredRecord<T> {
    return transaction(this.db, () => {
      const now = this.now();
      const opId = uuidv7();
      const existing = opts.id ? (this.sql('select * from record where id = ?').get(opts.id) as Row | undefined) : undefined;
      if (existing && existing.type !== type) throw new Error(`record ${opts.id} has type ${existing.type}, not ${type}`);
      if (existing?.deleted_at && this.ctx.synchronized && !opts.restore && !opts.keepDeleted) throw new DeletedRecordError();
      const id = opts.id ?? uuidv7();
      const json = JSON.stringify(data);
      if (existing) {
        this.sql(`update record set rev = rev + 1, base_rev = rev, op_id = ?, device_id = ?, changed_at = ?, deleted_at = case when ? then deleted_at else null end,
          visibility = coalesce(?, visibility), data = ? where id = ?`).run(opId, this.ctx.deviceId, now, opts.keepDeleted ? 1 : 0, opts.visibility ?? null, json, id);
      } else {
        this.sql(`insert into record(id, type, workspace_id, owner_id, visibility, rev, base_rev, op_id, device_id, created_at,
          changed_at, origin, data) values (?, ?, ?, ?, ?, 1, null, ?, ?, ?, ?, ?, ?)`)
          .run(id, type, this.ctx.workspaceId, opts.ownerId, opts.visibility ?? 'private', opId, this.ctx.deviceId, now, now, opts.origin ?? 'user', json);
      }
      if (this.ctx.synchronized) this.queue(opId, id, type, 'put', json, now);
      this.ctx.onWrite?.(type, id);
      return this.get<T>(id, { includeDeleted: true })!;
    });
  }

  /** Marks a record deleted (tombstone). Returns false when it does not exist or is already deleted. */
  remove(id: string): boolean {
    return transaction(this.db, () => {
      const row = this.sql('select * from record where id = ? and deleted_at is null').get(id) as Row | undefined;
      if (!row) return false;
      const now = this.now();
      const opId = uuidv7();
      this.sql('update record set rev = rev + 1, base_rev = rev, op_id = ?, device_id = ?, changed_at = ?, deleted_at = ? where id = ?')
        .run(opId, this.ctx.deviceId, now, now, id);
      if (this.ctx.synchronized) this.queue(opId, id, row.type, 'delete', '{}', now);
      this.ctx.onWrite?.(row.type, id);
      return true;
    });
  }

  /**
   * Writes a record as synchronization leaves it: the server's state, or the merge of it with ours. Never queued: what
   * is still to be sent stays in the outbox as it is, or is queued by `queueAgain`.
   */
  applyRemote(type: string, id: string, data: object, opts: { ownerId: string; deleted: boolean; serverVersion: number }): void {
    transaction(this.db, () => {
      const now = this.now();
      const json = JSON.stringify(data);
      const existing = this.sql('select type from record where id = ?').get(id) as { type: string } | undefined;
      if (existing && existing.type !== type) throw new Error(`record ${id} has type ${existing.type}, not ${type}`);
      if (existing) {
        this.sql(`update record set rev = rev + 1, base_rev = rev, op_id = ?, device_id = ?, changed_at = ?, deleted_at = case when ? then coalesce(deleted_at, ?) else null end,
          server_version = ?, base_server_version = ?, data = ? where id = ?`)
          .run(uuidv7(), this.ctx.deviceId, now, opts.deleted ? 1 : 0, now, opts.serverVersion, opts.serverVersion, json, id);
      } else {
        this.sql(`insert into record(id, type, workspace_id, owner_id, visibility, rev, base_rev, op_id, server_version, base_server_version, device_id, created_at,
          changed_at, deleted_at, origin, data) values (?, ?, ?, ?, 'group', 1, null, ?, ?, ?, ?, ?, ?, ?, 'sync', ?)`)
          .run(id, type, this.ctx.workspaceId, opts.ownerId, uuidv7(), opts.serverVersion, opts.serverVersion, this.ctx.deviceId, now, now, opts.deleted ? now : null, json);
      }
      this.ctx.onWrite?.(type, id);
    });
  }

  /**
   * Removes records from this computer, with their tombstones and what waits to be sent: only when access to them ended.
   * All in one statement: one by one, a large project holds the core for seconds.
   */
  erase(ids: readonly string[]): void {
    const these = JSON.stringify(ids);
    transaction(this.db, () => {
      const rows = this.sql('select id, type from record where id in (select value from json_each(?))').all(these) as unknown as { id: string; type: string }[];
      this.sql('delete from outbox where record_id in (select value from json_each(?))').run(these);
      this.sql('delete from record where id in (select value from json_each(?))').run(these);
      for (const r of rows) this.ctx.onWrite?.(r.type, r.id);
    });
  }

  /** Queues a record's present state under a new operation identifier, without changing the record. */
  queueAgain(id: string): void {
    const row = this.sql('select type, data, deleted_at from record where id = ?').get(id) as { type: string; data: string; deleted_at: string | null } | undefined;
    if (!row || !this.ctx.synchronized) return;
    this.queue(uuidv7(), id, row.type, row.deleted_at ? 'delete' : 'put', row.deleted_at ? '{}' : row.data, this.now());
  }

  /** Clears a tombstone (restore from Trash). */
  restore(id: string): boolean {
    const row = this.sql('select * from record where id = ? and deleted_at is not null').get(id) as Row | undefined;
    if (!row) return false;
    this.put(row.type, JSON.parse(row.data) as object, { id, ownerId: row.owner_id, restore: true });
    return true;
  }

  pendingOutbox(): { seq: number; opId: string; recordId: string; type: string; kind: string }[] {
    return (this.sql("select seq, op_id opId, record_id recordId, type, kind from outbox where state = 'pending' order by seq").all() as unknown as
      { seq: number; opId: string; recordId: string; type: string; kind: string }[]);
  }

  private queue(opId: string, recordId: string, type: string, kind: 'put' | 'delete', payload: string, now: string): void {
    this.sql('insert into outbox(op_id, record_id, type, kind, payload, created_at) values (?, ?, ?, ?, ?, ?)').run(opId, recordId, type, kind, payload, now);
  }
}
