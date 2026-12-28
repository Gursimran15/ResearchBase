import { backup } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { transaction, type Db } from './sqlite';

/** Ordered schema migrations of a workspace database (DATA_MODEL, D-51). Never edit a released step; add one. */
export const WORKSPACE_MIGRATIONS: string[] = [
  `create table meta(key text primary key, value text not null) strict;
   create table record(
     id text primary key,
     type text not null,
     workspace_id text not null,
     owner_id text not null,
     visibility text not null default 'private' check (visibility in ('private', 'selected', 'group')),
     rev integer not null default 1,
     base_rev integer,
     server_seq integer,
     op_id text not null,
     server_version integer,
     base_server_version integer,
     device_id text not null,
     created_at text not null,
     changed_at text not null,
     deleted_at text,
     origin text not null default 'user',
     data text not null check (json_valid(data))
   ) strict;
   create index record_by_type on record(type, deleted_at);
   create unique index record_by_op on record(op_id);
   create table file(
     hash text primary key check (length(hash) = 64),
     size integer not null,
     media_type text not null,
     original_name text,
     created_at text not null
   ) strict;
   create virtual table work_fts using fts5(work_id unindexed, title, authors, abstract, venue, keys, fulltext,
     tokenize = 'unicode61 remove_diacritics 2');
   create table outbox(
     seq integer primary key autoincrement,
     op_id text not null unique,
     record_id text not null,
     type text not null,
     kind text not null check (kind in ('put', 'delete')),
     payload text not null check (json_valid(payload)),
     created_at text not null,
     state text not null default 'pending'
   ) strict;`,
  // 2: the page text map of each PDF version (D-24, E1), gzip-compressed JSON, rebuilt from the file if lost.
  `create table text_map(
     version_id text primary key,
     file_hash text not null check (length(file_hash) = 64),
     extractor text not null,
     page_count integer not null,
     map blob not null,
     created_at text not null
   ) strict;`,
  // 3: records of a type in identifier order without a sort (TC-PERF-02: listing 50,000 annotations took 630 ms
  // with a temporary B-tree, 250 ms with this index).
  `drop index record_by_type;
   create index record_by_type on record(type, deleted_at, id);`,
  // 4: the search index holds only live papers, so a search ranks without joining the record table (review M2-02);
  // papers already in Trash leave it, and restoring a paper indexes it again.
  `delete from work_fts where work_id in (select id from record where type = 'work' and deleted_at is not null);`,
  // 5: each paper's row in the search index (review M3-01): FTS5 finds rows only by rowid or MATCH, so a condition on
  // work_id read the whole index, full text included, on every write. Extra rows of one paper (none expected) are
  // dropped, keeping the newest.
  `create table work_fts_row(work_id text primary key, row integer not null unique) strict;
   insert into work_fts_row(work_id, row) select work_id, max(rowid) from work_fts group by work_id;
   delete from work_fts where rowid not in (select row from work_fts_row);`,
  // 6: search over the user's own writing on a paper (REQ-LIB-06): annotation bodies and replies, reading notes
  // (nuggets), paper notes, and the writing in reading state (the five Cs, what was considered, the plan, the rebuild).
  // One row per record, kept by triggers on every insert, update and removal of those records, so no write path can
  // forget it; a record in Trash has no row. As for work_fts, rows are addressed through a mapping by rowid.
  `create virtual table note_fts using fts5(text, tokenize = 'unicode61 remove_diacritics 2');
   create table note_fts_row(record_id text primary key, row integer not null unique, work_id text not null) strict;
   create index note_fts_row_by_work on note_fts_row(work_id);
   create trigger note_fts_insert after insert on record when new.type in ('annotation', 'nugget', 'note', 'reader') and new.deleted_at is null begin
     insert into note_fts(text) values (case new.type when 'annotation' then coalesce(json_extract(new.data, '$.body'), '') || ' ' || coalesce((select group_concat(json_extract(value, '$.body'), ' ') from json_each(new.data, '$.replies')), '') when 'nugget' then coalesce(json_extract(new.data, '$.text'), '') when 'note' then coalesce(json_extract(new.data, '$.body'), '') else coalesce(json_extract(new.data, '$.pass1.fiveCs.category.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.context.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.correctness.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.contributions.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.clarity.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.credentials'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.audience'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.overt'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.covert'), '') || ' ' || coalesce((select group_concat(value, ' ') from json_each(new.data, '$.pass1.plan')), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.rebuild'), '') end);
     insert into note_fts_row(record_id, row, work_id) values (new.id, last_insert_rowid(), coalesce(json_extract(new.data, '$.workId'), ''));
   end;
   create trigger note_fts_update after update on record when new.type in ('annotation', 'nugget', 'note', 'reader') begin
     delete from note_fts where rowid = (select row from note_fts_row where record_id = old.id);
     delete from note_fts_row where record_id = old.id;
     insert into note_fts(text) select case new.type when 'annotation' then coalesce(json_extract(new.data, '$.body'), '') || ' ' || coalesce((select group_concat(json_extract(value, '$.body'), ' ') from json_each(new.data, '$.replies')), '') when 'nugget' then coalesce(json_extract(new.data, '$.text'), '') when 'note' then coalesce(json_extract(new.data, '$.body'), '') else coalesce(json_extract(new.data, '$.pass1.fiveCs.category.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.context.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.correctness.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.contributions.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.clarity.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.credentials'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.audience'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.overt'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.covert'), '') || ' ' || coalesce((select group_concat(value, ' ') from json_each(new.data, '$.pass1.plan')), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.rebuild'), '') end where new.deleted_at is null;
     insert into note_fts_row(record_id, row, work_id) select new.id, last_insert_rowid(), coalesce(json_extract(new.data, '$.workId'), '') where new.deleted_at is null;
   end;
   create trigger note_fts_delete after delete on record when old.type in ('annotation', 'nugget', 'note', 'reader') begin
     delete from note_fts where rowid = (select row from note_fts_row where record_id = old.id);
     delete from note_fts_row where record_id = old.id;
   end;
   create temp table note_fts_fill as select id, data, type from record where type in ('annotation', 'nugget', 'note', 'reader') and deleted_at is null;
   insert into note_fts(rowid, text) select f.rowid, case f.type when 'annotation' then coalesce(json_extract(f.data, '$.body'), '') || ' ' || coalesce((select group_concat(json_extract(value, '$.body'), ' ') from json_each(f.data, '$.replies')), '') when 'nugget' then coalesce(json_extract(f.data, '$.text'), '') when 'note' then coalesce(json_extract(f.data, '$.body'), '') else coalesce(json_extract(f.data, '$.pass1.fiveCs.category.text'), '') || ' ' || coalesce(json_extract(f.data, '$.pass1.fiveCs.context.text'), '') || ' ' || coalesce(json_extract(f.data, '$.pass1.fiveCs.correctness.text'), '') || ' ' || coalesce(json_extract(f.data, '$.pass1.fiveCs.contributions.text'), '') || ' ' || coalesce(json_extract(f.data, '$.pass1.fiveCs.clarity.text'), '') || ' ' || coalesce(json_extract(f.data, '$.pass1.considered.credentials'), '') || ' ' || coalesce(json_extract(f.data, '$.pass1.considered.audience'), '') || ' ' || coalesce(json_extract(f.data, '$.pass1.considered.overt'), '') || ' ' || coalesce(json_extract(f.data, '$.pass1.considered.covert'), '') || ' ' || coalesce((select group_concat(value, ' ') from json_each(f.data, '$.pass1.plan')), '') || ' ' || coalesce(json_extract(f.data, '$.pass3.rebuild'), '') end from note_fts_fill f;
   insert into note_fts_row(record_id, row, work_id) select f.id, f.rowid, coalesce(json_extract(f.data, '$.workId'), '') from note_fts_fill f;
   drop table note_fts_fill;`,
  // 7: the notes index is rewritten only when indexed text, the paper or the removal changes (review M13-06): moving
  // through a paper rewrites its reading state on each change of page, which re-indexed the same text each time.
  `drop trigger note_fts_update;
   create trigger note_fts_update after update on record when new.type in ('annotation', 'nugget', 'note', 'reader') and (old.deleted_at is not new.deleted_at or json_extract(old.data, '$.workId') is not json_extract(new.data, '$.workId') or (case new.type when 'annotation' then json_extract(old.data, '$.body') is not json_extract(new.data, '$.body') or json_extract(old.data, '$.replies') is not json_extract(new.data, '$.replies') when 'nugget' then json_extract(old.data, '$.text') is not json_extract(new.data, '$.text') when 'note' then json_extract(old.data, '$.body') is not json_extract(new.data, '$.body') else json_extract(old.data, '$.pass1') is not json_extract(new.data, '$.pass1') or json_extract(old.data, '$.pass3.rebuild') is not json_extract(new.data, '$.pass3.rebuild') end)) begin
     delete from note_fts where rowid = (select row from note_fts_row where record_id = old.id);
     delete from note_fts_row where record_id = old.id;
     insert into note_fts(text) select case new.type when 'annotation' then coalesce(json_extract(new.data, '$.body'), '') || ' ' || coalesce((select group_concat(json_extract(value, '$.body'), ' ') from json_each(new.data, '$.replies')), '') when 'nugget' then coalesce(json_extract(new.data, '$.text'), '') when 'note' then coalesce(json_extract(new.data, '$.body'), '') else coalesce(json_extract(new.data, '$.pass1.fiveCs.category.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.context.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.correctness.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.contributions.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.clarity.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.credentials'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.audience'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.overt'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.covert'), '') || ' ' || coalesce((select group_concat(value, ' ') from json_each(new.data, '$.pass1.plan')), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.rebuild'), '') end where new.deleted_at is null;
     insert into note_fts_row(record_id, row, work_id) select new.id, last_insert_rowid(), coalesce(json_extract(new.data, '$.workId'), '') where new.deleted_at is null;
   end;`,
  // 8: recent activity in this workspace (REQ-WS-04, REQ-WS-06): what was done, to what and in which project, never a
  // copy of the content; its text is written when shown, from the names as they are then (store/activity.ts). Kept
  // to the latest 5,000 events. A record removed for good takes its events with it.
  `create table activity(
     seq integer primary key autoincrement,
     id text not null unique,
     at text not null,
     actor_id text not null,
     project_id text,
     kind text not null,
     target_kind text not null,
     target_id text not null,
     detail text not null default ''
   ) strict;
   create index activity_project on activity(project_id, seq);
   create index activity_target on activity(target_id);
   create trigger activity_forget after delete on record begin
     delete from activity where target_id = old.id or project_id = old.id;
   end;`,
  // 9: what a group workspace keeps to synchronize its records (ADR 0017, store/syncStore.ts); empty in the personal
  // workspace. Per record: the server body its version holds (a merge starts from it), whether that version is
  // deleted, and whether a local edit met that deletion. Operations are stored before they are sent, and sent again
  // exactly as they were until answered. Changes held back keep their rows in the outbox. All of it copies content,
  // so it goes with the records when access ends.
  `create table sync_base(
     record_id text primary key references record(id) on delete cascade,
     body text not null check (json_valid(body)),
     deleted integer not null default 0 check (deleted in (0, 1)),
     deleted_there integer not null default 0 check (deleted_there in (0, 1))
   ) strict;
   create table sync_sent(
     position integer primary key autoincrement,
     op_id text not null unique,
     op text not null check (json_valid(op)),
     covers text not null check (json_valid(covers)),
     sent_at text not null
   ) strict;
   create table sync_held(
     id integer primary key autoincrement,
     kind text not null check (kind in ('refused', 'deleted-there')),
     reason text not null,
     at text not null
   ) strict;
   create table sync_conflict(
     id integer primary key autoincrement,
     record_id text not null references record(id) on delete cascade,
     field text not null,
     base text not null check (json_valid(base)),
     mine text not null check (json_valid(mine)),
     theirs text not null check (json_valid(theirs)),
     at text not null,
     resolved_at text
   ) strict;
   create index sync_conflict_open on sync_conflict(record_id) where resolved_at is null;
   create index sync_base_marked on sync_base(record_id) where deleted_there = 1;
   alter table outbox add column held_by integer references sync_held(id);
   create index outbox_by_record on outbox(record_id);
   create index outbox_by_holder on outbox(held_by) where held_by is not null;
   create index outbox_pending on outbox(state, seq);`,
  // 10: a group's server restored from a backup (ADR 0022): which restore each record was last agreed under, and
  // which held changes are states newer than the backup.
  `alter table sync_base add column floor integer not null default 0;
   create index sync_base_floor on sync_base(floor);
   alter table sync_held add column restored integer not null default 0 check (restored in (0, 1));`,
  // What a person deletes from a note leaves the search index too: without this its words stay in the index's older
  // segments until these are merged (found with ADR 0023). 6 ms instead of 1 ms per note with 50,000 notes. The
  // index of papers stays as it is: with whole texts in it an edit would take more than a second.
  `insert into note_fts(note_fts, rank) values ('secure-delete', 1);
   insert into note_fts(note_fts) values ('optimize');`,
  // 12: the reader's own comparison of a rebuild with the paper is searched like the rebuild (READ-PTHR-03). No record had one before.
  `drop trigger note_fts_insert;
   drop trigger note_fts_update;
   create trigger note_fts_insert after insert on record when new.type in ('annotation', 'nugget', 'note', 'reader') and new.deleted_at is null begin
     insert into note_fts(text) values (case new.type when 'annotation' then coalesce(json_extract(new.data, '$.body'), '') || ' ' || coalesce((select group_concat(json_extract(value, '$.body'), ' ') from json_each(new.data, '$.replies')), '') when 'nugget' then coalesce(json_extract(new.data, '$.text'), '') when 'note' then coalesce(json_extract(new.data, '$.body'), '') else coalesce(json_extract(new.data, '$.pass1.fiveCs.category.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.context.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.correctness.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.contributions.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.clarity.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.credentials'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.audience'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.overt'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.covert'), '') || ' ' || coalesce((select group_concat(value, ' ') from json_each(new.data, '$.pass1.plan')), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.rebuild'), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.own.leftOut'), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.own.added'), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.own.notChallenged'), '') end);
     insert into note_fts_row(record_id, row, work_id) values (new.id, last_insert_rowid(), coalesce(json_extract(new.data, '$.workId'), ''));
   end;
   create trigger note_fts_update after update on record when new.type in ('annotation', 'nugget', 'note', 'reader') and (old.deleted_at is not new.deleted_at or json_extract(old.data, '$.workId') is not json_extract(new.data, '$.workId') or (case new.type when 'annotation' then json_extract(old.data, '$.body') is not json_extract(new.data, '$.body') or json_extract(old.data, '$.replies') is not json_extract(new.data, '$.replies') when 'nugget' then json_extract(old.data, '$.text') is not json_extract(new.data, '$.text') when 'note' then json_extract(old.data, '$.body') is not json_extract(new.data, '$.body') else json_extract(old.data, '$.pass1') is not json_extract(new.data, '$.pass1') or json_extract(old.data, '$.pass3.rebuild') is not json_extract(new.data, '$.pass3.rebuild') or json_extract(old.data, '$.pass3.own') is not json_extract(new.data, '$.pass3.own') end)) begin
     delete from note_fts where rowid = (select row from note_fts_row where record_id = old.id);
     delete from note_fts_row where record_id = old.id;
     insert into note_fts(text) select case new.type when 'annotation' then coalesce(json_extract(new.data, '$.body'), '') || ' ' || coalesce((select group_concat(json_extract(value, '$.body'), ' ') from json_each(new.data, '$.replies')), '') when 'nugget' then coalesce(json_extract(new.data, '$.text'), '') when 'note' then coalesce(json_extract(new.data, '$.body'), '') else coalesce(json_extract(new.data, '$.pass1.fiveCs.category.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.context.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.correctness.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.contributions.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.fiveCs.clarity.text'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.credentials'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.audience'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.overt'), '') || ' ' || coalesce(json_extract(new.data, '$.pass1.considered.covert'), '') || ' ' || coalesce((select group_concat(value, ' ') from json_each(new.data, '$.pass1.plan')), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.rebuild'), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.own.leftOut'), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.own.added'), '') || ' ' || coalesce(json_extract(new.data, '$.pass3.own.notChallenged'), '') end where new.deleted_at is null;
     insert into note_fts_row(record_id, row, work_id) select new.id, last_insert_rowid(), coalesce(json_extract(new.data, '$.workId'), '') where new.deleted_at is null;
   end;`,
  // 13: citations found in the papers' own reference lists (service/citations.ts), all derived from the texts: each
  // list folded to letters and digits, the papers found in it, and what was last looked for of each paper.
  `create table reference_list(
     version_id text primary key,
     rule integer not null,
     recognised integer not null check (recognised in (0, 1)),
     folded text not null
   ) strict;
   create table citation(
     version_id text not null,
     to_work text not null,
     by text not null check (by in ('doi', 'arxiv', 'title')),
     page integer not null,
     primary key (version_id, to_work)
   ) strict, without rowid;
   create index citation_to on citation(to_work);
   create table citable(work_id text primary key, looked_for text not null) strict;
   create trigger citation_forget after delete on record when old.type in ('version', 'work') begin
     delete from reference_list where version_id = old.id;
     delete from citation where version_id = old.id or to_work = old.id;
     delete from citable where work_id = old.id;
   end;`,
  // 14: libraries of 1.0.0-rc.1 (ADR 0040). Nothing is rewritten here: the mark has the service settle the citation
  // keys that version only wrote into exports, once, and from this schema on an older version refuses the library,
  // which it would open with papers sent to the cloud that nobody confirmed as public.
  `insert into meta(key, value) values ('rc1-keys', 'pending') on conflict(key) do nothing;`,
  // 15: papers get more kinds and details (ADR 0041), which an older version would drop or refuse. What a PDF says of
  // itself is kept beside its text, so that its details can be read again without opening the file.
  `alter table text_map add column info text;`,
  // 16: the reports of Zotero imports (REQ-ZOT-09, ADR 0042), one line for each entry of Zotero. Papers, notes and files
  // remember the entry they came from, which an older version would drop, so it refuses the library.
  `create table zotero_report(id text primary key, head text not null) strict;
   create table zotero_line(
     report_id text not null,
     key text not null,
     n integer not null,
     work_id text,
     line text not null,
     primary key (report_id, key)
   ) strict, without rowid;
   create index zotero_line_work on zotero_line(work_id);`,
];

/** Ordered schema migrations of the catalog database app.db. */
export const APP_MIGRATIONS: string[] = [
  `create table meta(key text primary key, value text not null) strict;
   create table workspace(
     id text primary key,
     name text not null,
     kind text not null check (kind in ('personal', 'group')),
     created_at text not null,
     data text not null default '{}' check (json_valid(data))
   ) strict;
   create table setting(key text primary key, value text not null check (json_valid(value))) strict;`,
];

export class NewerSchemaError extends Error {
  constructor(readonly found: number, readonly known: number) {
    super(`database schema ${found} is newer than this version of ResearchBase understands (${known})`);
  }
}

/** A migration step failed; the database stays at the version before the step, and `backup` names the copy made first. */
export class MigrationError extends Error {
  constructor(readonly step: number, readonly backup: string | null, cause: unknown) {
    super(`migration to schema ${step} failed`, { cause });
  }
}

export function schemaVersion(db: Db): number {
  return (db.prepare('pragma user_version').get() as { user_version: number }).user_version;
}

/**
 * Brings a database to the latest schema. Before changing an existing database it makes a consistent copy with
 * SQLite's backup interface into backupDir. Each step runs in its own transaction; a failing step leaves the
 * database at the previous version. A database newer than the known steps is refused.
 */
export async function migrate(db: Db, steps: string[], opts: { backupDir?: string; label?: string } = {}): Promise<{ from: number; to: number; backup: string | null }> {
  const from = schemaVersion(db);
  if (from > steps.length) throw new NewerSchemaError(from, steps.length);
  if (from === steps.length) return { from, to: from, backup: null };
  let copy: string | null = null;
  if (from > 0 && opts.backupDir) {
    fs.mkdirSync(opts.backupDir, { recursive: true });
    copy = path.join(opts.backupDir, `${opts.label ?? 'db'}-schema${from}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    await backup(db, copy);
  }
  for (let i = from; i < steps.length; i++) {
    try {
      transaction(db, () => {
        db.exec(steps[i]!);
        db.exec(`pragma user_version = ${i + 1}`);
      });
    } catch (e) {
      throw new MigrationError(i + 1, copy, e);
    }
  }
  return { from, to: steps.length, backup: copy };
}
