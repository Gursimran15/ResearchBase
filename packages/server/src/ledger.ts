import { KEY_ISSUER } from '@researchbase/domain/keyAccounts';
import { reads, type RecordDb, type SqlValue, type Statement } from './db';
import { newId } from './sessions';

/**
 * The access ledger and what a restore does with it (docs/V02_PLAN.md increment 8, ADR 0022).
 *
 * A backup holds the group as it was. Put back as it is, it would bring back who was removed since, roles and file
 * grants taken away, and numbers the computers have already seen. So the server keeps a second copy of its access
 * state outside the record database, written before the request that changed it is answered:
 *
 * - **Who may do what now:** accounts, devices, members, projects, file grants, and the ends of access the computers
 *   are told of. A restore takes content from the backup and access from the ledger.
 * - **What was taken back:** shared words that were removed, and papers, places and folders that were deleted. They do
 *   not return with a backup either; what was brought back since is there again.
 * - **Numbers that never go back:** the revocation epoch, and for records a number none has reached yet (`ceilings`,
 *   moved in steps, so an ordinary change of a record writes nothing here).
 *
 * The server does not start on a database older than its ledger: that is an older file put back by hand.
 */
export interface LedgerStore {
  read(): Promise<Kept | null>;
  /**
   * Replaces the whole text; after a failure or a power loss the old or the new one is there. `over` is what was read
   * before. Where the store is `shared`, false says that another place wrote since then, and nothing was written.
   */
  write(text: string, over: Kept | null): Promise<void | boolean>;
  /** Written from several places at once, as a hosted server's is (ADR 0038): read again before each writing. */
  readonly shared?: boolean;
}

/** What a store holds, and, where it is shared, the store's own name for this state of it (review M45-06). */
export interface Kept { text: string; version?: string }

type Row = Record<string, SqlValue>;

export interface Ledger {
  format: 'researchbase-access-ledger/1';
  schema: number;
  at: string;
  /** Per workspace, a number its records have not reached. */
  ceilings: Record<string, number>;
  /** Per workspace, the number its records had when this was written. */
  seen: Record<string, number>;
  /** How often files were shared so far. Before migration 20 every sharing was in `tables` itself. */
  grants?: number;
  /** How often the database had counted a change of access (migration 20). It never falls, so a lower count is that of an older database. */
  changes?: number;
  /** What the database said of its access then (`mark`): a server that starts and finds the same has nothing to write. */
  mark?: string;
  tables: Record<LedgerTable, Row[]>;
}

const REVOKED = 'SELECT id FROM device WHERE revoked_at IS NOT NULL';
/**
 * What is copied. Of sessions and tokens only those of removed computers: they open nothing, and let such a computer be
 * told, signed, that it was removed. `project_sight` is not needed: after a restore every project counts as given anew.
 * Of shared files only those withdrawn: what is still shared is in the backup, and a long-used group would have
 * thousands of them written again with each change of access (review M45-05).
 */
const TABLES = {
  account: 'SELECT * FROM account ORDER BY id',
  device: 'SELECT * FROM device ORDER BY id',
  session: `SELECT * FROM session WHERE device_id IN (${REVOKED}) ORDER BY id`,
  token: `SELECT * FROM token WHERE session_id IN (SELECT id FROM session WHERE device_id IN (${REVOKED})) ORDER BY hash`,
  workspace: 'SELECT id, name, created_at, created_by, revocation_epoch, policy_mark, sight_mark FROM workspace ORDER BY id',
  workspace_member: "SELECT * FROM workspace_member ORDER BY status = 'removed' DESC, id",
  project: 'SELECT * FROM project ORDER BY id',
  revocation: 'SELECT * FROM revocation ORDER BY seq',
  scope_reduction: 'SELECT * FROM scope_reduction ORDER BY seq',
  file_grant: 'SELECT * FROM file_grant WHERE withdrawn_at IS NOT NULL ORDER BY id',
  withdrawn: 'SELECT workspace_id, id, removed_by, at FROM sync_record INDEXED BY sync_deleted WHERE removed_by IS NOT NULL AND deleted = 1 ORDER BY workspace_id, id',
  // Key accounts (ADR 0052, review W5S1-02): an account made after the backup keeps its key, its check codes and the codes it used.
  account_key: 'SELECT account_id, public_key, NULL AS last_session, NULL AS last_device FROM account_key ORDER BY account_id',
  member_check: 'SELECT * FROM member_check ORDER BY member_id',
  code_use: 'SELECT * FROM code_use ORDER BY kind, code_hash',
  deleted: 'SELECT workspace_id, id, version, by_member, at FROM sync_record INDEXED BY sync_deleted WHERE deleted = 1 AND removed_by IS NULL ORDER BY workspace_id, id',
} as const;
type LedgerTable = keyof typeof TABLES;
/** Tables a ledger written before migration 21 does not have: read as empty. */
const SINCE_21: readonly LedgerTable[] = ['account_key', 'member_check', 'code_use'];

export const CEILING_STEP = 10_000;
/** After so many changes of records the ledger is written though no access changed, so an older database is noticed (review M45-02). */
export const SEEN_STEP = 200;
const FORMAT = 'researchbase-access-ledger/1';
const TRIES = 5;

export class LedgerError extends Error {}

const isNumbers = (v: unknown) => typeof v === 'object' && v !== null && Object.values(v).every((n) => Number.isSafeInteger(n));

export function parseLedger(text: string): Ledger {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new LedgerError('The access ledger cannot be read.');
  }
  const l = v as Ledger;
  if (typeof v === 'object' && v !== null && typeof l.tables === 'object' && l.tables !== null) for (const t of SINCE_21) l.tables[t] ??= [];
  if (typeof v !== 'object' || v === null || l.format !== FORMAT || !Number.isSafeInteger(l.schema) || !isNumbers(l.ceilings) || !isNumbers(l.seen) || (l.changes !== undefined && !Number.isSafeInteger(l.changes)) || (l.grants !== undefined && !Number.isSafeInteger(l.grants)) || typeof l.tables !== 'object' || l.tables === null
    || (Object.keys(TABLES) as LedgerTable[]).some((t) => !Array.isArray(l.tables[t]))) throw new LedgerError('The access ledger cannot be read.');
  return l;
}

interface Head { id: string; revocation_epoch: number; policy_mark: number; sync_seq: number }
type Reads = Pick<RecordDb, 'all' | 'many'>;
const HEADS = 'SELECT id, revocation_epoch, policy_mark, sync_seq FROM workspace ORDER BY id';
const heads = (db: Reads) => db.all<Head>(HEADS);
/** Grants are never deleted, so the last row's number is how many there were. */
const GRANTS = 'SELECT COALESCE(MAX(rowid), 0) AS n FROM file_grant';
const CHANGES = 'SELECT n FROM access_change';
/** Withdrawn, also where a ledger from before migration 20 has all grants. */
const withdrawnIn = (l: Ledger) => l.tables.file_grant.filter((g) => g.withdrawn_at !== null);

/** Whether the database knows of access this ledger does not: it is older, or of another server (review M28-03). */
export async function ledgerLacks(db: Reads, ledger: Ledger): Promise<boolean> {
  const t = ledger.tables;
  const known = new Map(t.workspace.map((w) => [w.id, w]));
  const ids = (rows: readonly Row[]) => new Set(rows.map((r) => r.id));
  const [members, projects] = [ids(t.workspace_member), ids(t.project)];
  const withdrawn = ids(withdrawnIn(ledger));
  const [here, memberRows, projectRows, [given], gone] = await reads<[Head[], { id: string }[], { id: string }[], { n: number }[], { id: string }[]]>(db, [
    { sql: HEADS }, { sql: 'SELECT id FROM workspace_member' }, { sql: 'SELECT id FROM project' }, { sql: GRANTS }, { sql: 'SELECT id FROM file_grant WHERE withdrawn_at IS NOT NULL' },
  ]);
  return here.some((h) => {
    const w = known.get(h.id);
    return !w || Number(w.revocation_epoch) < h.revocation_epoch || Number(w.policy_mark) < h.policy_mark;
  }) || memberRows.some((m) => !members.has(m.id))
    || projectRows.some((p) => !projects.has(p.id))
    || given!.n > (ledger.grants ?? t.file_grant.length)
    || gone.some((g) => !withdrawn.has(g.id));
}

/** Whether the database is older than this ledger of it. */
export async function olderThan(db: Reads, kept: Ledger): Promise<boolean> {
  // Withdrawing a file moves none of the numbers.
  const [now, given, [counted]] = await reads<[Head[], unknown[], { n: number }[]]>(db, [
    { sql: HEADS }, { sql: 'SELECT id FROM file_grant WHERE withdrawn_at IS NULL AND id IN (SELECT value FROM json_each(?)) LIMIT 1', params: [JSON.stringify(withdrawnIn(kept).map((g) => g.id!))] }, { sql: CHANGES },
  ]);
  const here = new Map(now.map((h) => [h.id, h]));
  const behind = kept.tables.workspace.some((w) => {
    const h = here.get(String(w.id));
    return !h || h.revocation_epoch < Number(w.revocation_epoch) || h.policy_mark < Number(w.policy_mark) || h.sync_seq < (kept.seen[String(w.id)] ?? 0);
  });
  return behind || given.length > 0 || counted!.n < (kept.changes ?? 0);
}

/** Keeps the ledger beside a running server. */
export class AccessLedger {
  private constructor(
    private readonly db: RecordDb,
    private readonly store: LedgerStore,
    private readonly now: () => string,
    private readonly schema: number,
  ) {}

  private written = '';
  private ceilings = new Map<string, number>();
  /** The numbers of records the kept ledger knows. */
  private seen = new Map<string, number>();
  /** Set once the database was found older than its ledger: it was taken back while this server ran, which must not go on with it. */
  older = false;
  /** The highest numbers of each group this place has itself read, also those the ledger has not seen yet: none of them ever falls, except where the database was taken back (review M46-A03). */
  private top = new Map<string, Head>();
  private turn: Promise<void> = Promise.resolve();

  /** Opens the ledger of a database, making it when there is none, and refuses a database that is older than it. */
  static async open(db: RecordDb, store: LedgerStore, o: { now: () => string; schema: number; log: (line: string) => void }): Promise<AccessLedger> {
    const ledger = new AccessLedger(db, store, o.now, o.schema);
    const there = await store.read();
    if (there === null) {
      if ((await heads(db)).length) o.log('the access ledger was missing and is made anew from the database');
    } else {
      const kept = parseLedger(there.text);
      if (await olderThan(db, kept)) {
        throw new LedgerError('The database is older than the access ledger: an earlier copy of it was put back. Members removed since would return. Restore a backup with the “restore” command instead, or put the newer database back. After a restore, RB_SERVER_LEDGER must not name the ledger of the old server.');
      }
      ledger.ceilings = new Map(Object.entries(kept.ceilings));
      ledger.took(kept);
    }
    await ledger.follow();
    return ledger;
  }

  /** Writes the ledger if access changed or a record's number comes near its ceiling. One at a time. */
  follow(): Promise<void> {
    return this.inTurn(SEEN_STEP);
  }
  private inTurn(step: number): Promise<void> {
    // A hosted server's requests never wait for one another: one that is given up would hold up all that follow. The
    // store itself says when another was quicker.
    if (this.store.shared) return this.catchUp(step);
    const mine = this.turn.then(() => this.catchUp(step));
    this.turn = mine.catch(() => undefined);
    return mine;
  }

  /** Writes the ledger if anything changed, also only a record, so that an older copy put back later is noticed to the last change of a record: once a day, and when a server stops. */
  close(): Promise<void> {
    return this.inTurn(1);
  }

  /**
   * What changes whenever anything copied here does: asked after every change of a record, so it reads a few rows
   * however much there is. `access_change` is counted by the database itself (migration 20): accounts and projects
   * made, names, deletions and returns of records, files withdrawn.
   */
  private async mark(): Promise<{ mark: string; now: Head[]; changes: number }> {
    // What was known before this is read: a request that read earlier and gets its answer later has lower numbers too.
    const known = [...this.top.values()];
    const [now, grants, last] = await reads<[Head[], { n: number }[], { n: number; r: number | null; s: number | null }[]]>(this.db, [
      HEADS, GRANTS, `SELECT (${CHANGES}) AS n, (SELECT MAX(seq) FROM revocation) AS r, (SELECT MAX(seq) FROM scope_reduction) AS s`,
    ].map((sql) => ({ sql })));
    const changes = last[0]!.n;
    const here = new Map(now.map((h) => [h.id, h]));
    if (known.some((k) => {
      const h = here.get(k.id);
      return !h || h.sync_seq < k.sync_seq || h.revocation_epoch < k.revocation_epoch || h.policy_mark < k.policy_mark;
    })) this.tookBack();
    for (const h of now) {
      const k = this.top.get(h.id);
      this.top.set(h.id, k ? { id: h.id, sync_seq: Math.max(h.sync_seq, k.sync_seq), revocation_epoch: Math.max(h.revocation_epoch, k.revocation_epoch), policy_mark: Math.max(h.policy_mark, k.policy_mark) } : h);
    }
    return { mark: JSON.stringify([now.map((h) => [h.id, h.revocation_epoch, h.policy_mark]), grants, last]), now, changes };
  }

  private tookBack(): never {
    this.older = true;
    throw new LedgerError('The database is older than the access ledger.');
  }

  private took(kept: Ledger): void {
    this.seen = new Map(Object.entries(kept.seen));
    this.written = (kept.schema === this.schema && kept.mark) || '';
  }

  private async catchUp(step: number): Promise<void> {
    for (let i = 0; ; i++) {
      const { mark, now, changes } = await this.mark();
      const known = () => mark === this.written && now.every((h) => {
        const seen = this.seen.get(h.id);
        return h.sync_seq <= (this.ceilings.get(h.id) ?? 0) && seen !== undefined && h.sync_seq >= seen && h.sync_seq < seen + step;
      });
      if (known()) return;
      let over: Kept | null = null;
      if (this.store.shared) {
        over = await this.store.read();
        const kept = over && parseLedger(over.text);
        if (kept && await olderThan(this.db, kept)) this.tookBack();
        for (const [id, n] of Object.entries(kept?.ceilings ?? {})) this.ceilings.set(id, Math.max(n, this.ceilings.get(id) ?? 0));
        if (kept) this.took(kept);
        // Another place wrote it since.
        if (known()) return;
      }
      const names = Object.keys(TABLES) as LedgerTable[];
      const [heads, [given], ...rows] = await reads<[Head[], { n: number }[], ...Row[][]]>(this.db, [HEADS, GRANTS, ...names.map((t) => TABLES[t])].map((sql) => ({ sql })));
      const tables = Object.fromEntries(names.map((t, i) => [t, rows[i]!])) as Record<LedgerTable, Row[]>;
      const next = new Map(this.ceilings);
      for (const h of heads) if (h.sync_seq > (next.get(h.id) ?? 0)) next.set(h.id, h.sync_seq + CEILING_STEP);
      const seen = new Map(heads.map((h) => [h.id, h.sync_seq]));
      const ledger: Ledger = { format: FORMAT, schema: this.schema, at: this.now(), ceilings: Object.fromEntries(next), seen: Object.fromEntries(seen), grants: given!.n, changes, mark, tables };
      if ((await this.store.write(JSON.stringify(ledger), over)) === false) {
        if (i >= TRIES) throw new LedgerError('The access ledger kept being written from another place.');
        continue;
      }
      [this.ceilings, this.seen] = [next, seen];
      // Something changed while it was read or written, here or in a second server: once more, so that the last one
      // written is whole and no older state stands over a newer one.
      if ((await this.mark()).mark === mark) {
        this.written = mark;
        return;
      }
      this.written = '';
      if (i >= TRIES) return;
    }
  }
}

// ---------------------------------------------------------------- after a restore

/** Room above numbers a crash may have kept out of the ledger. */
const EPOCH_ROOM = 1_000;

const NAME = /^[a-z_0-9]+$/;
const AT_ONCE = 500;
/** Rows as one text for `json_each`, so that a group of any size is a few statements and not one for each row (review M45-05). */
function given(rows: readonly Row[]): { columns: string[]; column: (c: string) => string; texts: string[] } {
  const columns = Object.keys(rows[0] ?? {});
  if (columns.some((c) => !NAME.test(c)) || rows.some((r) => Object.keys(r).length !== columns.length || columns.some((c) => r[c] === undefined))) throw new LedgerError('The access ledger cannot be read.');
  const texts: string[] = [];
  for (let i = 0; i < rows.length; i += AT_ONCE) texts.push(JSON.stringify(rows.slice(i, i + AT_ONCE).map((r) => columns.map((c) => r[c]))));
  return { columns, column: (c) => `json_extract(given.value, '$[${columns.indexOf(c)}]')`, texts };
}
/** Rows of one table in their order, written over those with the same key. */
function put(table: LedgerTable, rows: readonly Row[], key: string | null, where: (column: (c: string) => string) => string = () => '1'): Statement[] {
  const { columns, column, texts } = given(rows);
  const over = key ? ` ON CONFLICT (${key}) DO UPDATE SET ${columns.filter((c) => c !== key).map((c) => `${c} = excluded.${c}`).join(', ')}` : '';
  return texts.map((t) => ({ sql: `INSERT INTO ${table} (${columns.join(', ')}) SELECT ${columns.map(column).join(', ')} FROM json_each(?) AS given WHERE ${where(column)}${over}`, params: [t] }));
}
/** Deletes the records that these rows name, where they are not deleted. `set` gives the columns. */
function end(rows: readonly Row[], set: (column: (c: string) => string) => string): Statement[] {
  const { column, texts } = given(rows);
  return texts.map((t) => ({
    sql: `UPDATE sync_record SET deleted = 1, ${set(column)} FROM json_each(?) AS given WHERE sync_record.workspace_id = ${column('workspace_id')} AND sync_record.id = ${column('id')} AND sync_record.deleted = 0`, params: [t],
  }));
}

/**
 * An owner named by whoever restores: by the email their provider verified, or, for a key account, by its key's
 * fingerprint, `key:<fingerprint>`, compared exactly (ADR 0052 §3, review W5S1-05). Two parameters: emails, fingerprints.
 */
const IS_OWNER = `m.role = 'owner' AND m.status = 'active' AND EXISTS (SELECT 1 FROM account a WHERE a.id = m.account_id AND (
  (a.email_verified = 1 AND lower(a.email) IN (SELECT value FROM json_each(?))) OR (a.issuer = '${KEY_ISSUER}' AND a.subject IN (SELECT value FROM json_each(?)))))`;
/** The key form of an owner given to a restore. */
export const KEY_OWNER = 'key:';

export interface RestoredReport {
  /** Members whose access has to be confirmed again by an owner, because what happened after the backup is not known. */
  toConfirm: number;
  workspaces: number;
}

/**
 * Makes a database taken from a backup ready to answer, all in one batch. `ledger`: the access state of the server
 * that is replaced. Without it nobody knows who lost access since the backup, so whoever restores names the owner
 * (`owners`, by the email their provider verified), and everyone else waits for an owner's approval.
 *
 * Numbers are raised above the clock as well as above the ledger's: milliseconds run ahead of every count of changes, so
 * a later restore has higher ones than an earlier, whatever ledger and backup either was given (review M28-02).
 *
 * Every session ends, open invitations are void, and half-finished uploads are dropped. Records get versions and
 * numbers above any a computer has seen, and remember the version they had in the backup, so a computer can tell what
 * it holds that is newer. The computers' positions are no longer valid: each pulls from the start.
 *
 * `once` names a restore that is done only once, however many places begin it: a second batch fails whole (review M45-03).
 */
export async function reconcileRestored(db: RecordDb, from: { ledger: Ledger } | { owners: readonly string[] }, o: { now: string; backupAt: string; schema: number; once?: string }): Promise<RestoredReport> {
  const here = await heads(db);
  const ledger = 'ledger' in from ? from.ledger : null;
  const named = 'owners' in from ? from.owners.map((e) => e.trim()) : [];
  const owners = JSON.stringify(named.filter((e) => !e.startsWith(KEY_OWNER)).map((e) => e.toLowerCase()));
  const keys = JSON.stringify(named.filter((e) => e.startsWith(KEY_OWNER)).map((e) => e.slice(KEY_OWNER.length)));
  if (!ledger) {
    const without = await db.all(`SELECT 1 FROM workspace w WHERE NOT EXISTS (SELECT 1 FROM workspace_member m WHERE m.workspace_id = w.id AND ${IS_OWNER})`, [owners, keys]);
    if (without.length) throw new LedgerError('In the backup, those named do not include an owner of every group on this server. Name an owner of each: by the email their provider verified, or key:<fingerprint> for one who joined with a computer’s key.');
  }
  if (ledger) {
    if (ledger.schema > o.schema) throw new LedgerError('The access ledger was written by a later version of this server.');
    if (await ledgerLacks(db, ledger)) throw new LedgerError('This access ledger is not the one of the server the backup was made of, or it is older than the backup.');
  }
  const s: Statement[] = [
    // Rows that name each other are written in any order; all is checked at the end of the batch.
    { sql: 'PRAGMA defer_foreign_keys = ON' },
    ...['token', 'session', 'sign_in_challenge', 'sync_op', 'project_sight', 'file_upload'].map((t) => ({ sql: `DELETE FROM ${t}` })),
  ];
  if (ledger) {
    const t = ledger.tables;
    s.push(
      { sql: 'DELETE FROM revocation' }, { sql: 'DELETE FROM scope_reduction' },
      ...put('account', t.account, 'id'), ...put('device', t.device, 'id'), ...put('session', t.session, null), ...put('token', t.token, null),
      ...put('workspace', t.workspace, 'id'),
      // Those removed first: an account that left and joined again has one membership that counts.
      ...put('workspace_member', [...t.workspace_member].sort((a, b) => Number(b.status === 'removed') - Number(a.status === 'removed')), 'id'),
      ...put('project', t.project, 'id'), ...put('revocation', t.revocation, null), ...put('scope_reduction', t.scope_reduction, null),
      // After the accounts and memberships they name; the backup's own rows of the same keys are written over.
      ...put('account_key', t.account_key, 'account_id'), ...put('member_check', t.member_check, 'member_id'), ...put('code_use', t.code_use, 'kind, code_hash'),
      // Withdrawn since. A file shared after the backup is not here, so neither is its grant; one of the backup that was
      // shared with a further project since is shared with it again by hand.
      ...put('file_grant', withdrawnIn(ledger), 'id', (c) => `EXISTS (SELECT 1 FROM file_version v WHERE v.workspace_id = ${c('workspace_id')} AND v.id = ${c('version_id')})`),
    );
  } else {
    s.push({ sql: `UPDATE workspace_member AS m SET status = 'pending' WHERE status = 'active' AND NOT (${IS_OWNER})`, params: [owners, keys] });
  }
  s.push(
    { sql: 'UPDATE invitation SET revoked_at = ? WHERE consumed_at IS NULL AND revoked_at IS NULL', params: [o.now] },
    { sql: 'UPDATE device SET signed_out_at = COALESCE(signed_out_at, ?)', params: [o.now] },
    { sql: "UPDATE server_secret SET value = randomblob(32) WHERE name = 'cursor'" },
    { sql: 'UPDATE access_change SET n = MAX(n, ?) + 1', params: [ledger?.changes ?? 0] },
  );
  const numbers = new Map(here.map((h) => [h.id, h.sync_seq]));
  // Whatever this machine's clock says, it is not before the backup and the ledger were written (review M29-02).
  const clock = Math.max(Date.parse(o.now), Date.parse(o.backupAt), ledger ? Date.parse(ledger.at) : 0);
  for (const id of new Set([...here.map((h) => h.id), ...(ledger?.tables.workspace.map((w) => String(w.id)) ?? [])])) {
    const seq = numbers.get(id) ?? 0;
    const floor = Math.max(seq, ledger?.ceilings[id] ?? 0, clock) + 1;
    const gone = JSON.stringify(ledger?.tables.withdrawn.flatMap((w) => (w.workspace_id === id ? [w.id] : [])) ?? []);
    const unknown = await db.all<{ id: string }>('SELECT value AS id FROM json_each(?) WHERE value NOT IN (SELECT id FROM sync_record WHERE workspace_id = ?)', [gone, id]);
    s.push(
      { sql: 'UPDATE sync_record SET restored_from = version, restored_version = version + ?, version = version + ?, seq = seq + ? WHERE workspace_id = ?', params: [floor, floor, floor, id] },
      { sql: 'UPDATE sync_revision SET version = version + ? WHERE workspace_id = ?', params: [floor, id] },
      {
        sql: `UPDATE workspace SET sync_seq = sync_seq + ?, revocation_epoch = MAX(revocation_epoch, ?) + ${EPOCH_ROOM}, policy_mark = policy_mark + 1, sight_mark = sight_mark + 1,
              storage_bytes = (SELECT COALESCE(SUM(size), 0) FROM file_object WHERE workspace_id = workspace.id) WHERE id = ?`,
        params: [floor, clock, id],
      },
      { sql: 'INSERT INTO server_restore (id, workspace_id, at, backup_at, floor, removed) VALUES (?, ?, ?, ?, ?, ?)', params: [o.once ? `${o.once}:${id}` : newId(), id, o.now, o.backupAt, floor, JSON.stringify(unknown.map((u) => u.id))] },
      { sql: "INSERT INTO audit (at, workspace_id, actor, action, target, outcome) VALUES (?, ?, NULL, 'restore-backup', NULL, ?)", params: [o.now, id, ledger ? 'ok' : 'ok:without-ledger'] },
    );
  }
  // Deleted and brought back since the backup, as the ledger has it (review M28-05). One written before the backup says
  // nothing the backup does not. For a database that was taken back the operator typed the time, so what the ledger has
  // seen counts too: it is the newer of the two where it knows as many changes of every group (review M46-A01).
  const newer = ledger !== null && (ledger.at > o.backupAt || (o.once !== undefined && here.every((h) => (ledger.seen[h.id] ?? -1) >= h.sync_seq)));
  if (ledger && newer) {
    for (const h of here) {
      const still = [...ledger.tables.deleted, ...ledger.tables.withdrawn].flatMap((d) => (d.workspace_id === h.id ? [d.id] : []));
      s.push({ sql: 'UPDATE sync_record SET deleted = 0, removed_by = NULL WHERE workspace_id = ? AND deleted = 1 AND id NOT IN (SELECT value FROM json_each(?))', params: [h.id, JSON.stringify(still)] });
    }
    // The state is that of the deletion's version: a computer with an earlier one has nothing newer.
    s.push(...end(ledger.tables.deleted, (c) => `restored_from = ${c('version')}, by_member = ${c('by_member')}, at = ${c('at')}`));
  }
  if (ledger) s.push(...end(ledger.tables.withdrawn, (c) => `removed_by = ${c('removed_by')}, by_member = ${c('removed_by')}, at = ${c('at')}`));
  await db.batch(s);
  const waiting = await db.all<{ n: number }>("SELECT COUNT(*) AS n FROM workspace_member WHERE status = 'pending'");
  return { toConfirm: waiting[0]!.n, workspaces: (await heads(db)).length };
}
