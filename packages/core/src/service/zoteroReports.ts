import { isMissing, sumsOf, type ZoteroLine, type ZoteroReport, type ZoteroReportHead } from '@researchbase/domain/biblio/zoteroReport';
import type { Id, IsoDate } from '@researchbase/domain/types';
import type { Db } from '../db/sqlite';
import type { LineChange } from './zoteroRun';

/** The kept reports of Zotero imports (REQ-ZOT-09): every entry of Zotero has one line, written before anything is done. */
const KEPT = 10;

type Head = Pick<ZoteroReportHead, 'library' | 'startedAt' | 'finishedAt' | 'state' | 'entries' | 'asked'> & { notes: string[] };

export class ZoteroReports {
  constructor(private readonly db: Db) {}

  begin(id: Id, head: Head, lines: readonly ZoteroLine[]): void {
    this.db.prepare('insert into zotero_report(id, head) values (?, ?)').run(id, JSON.stringify(head));
    const put = this.db.prepare('insert into zotero_line(report_id, key, n, work_id, line) values (?, ?, ?, null, ?)');
    lines.forEach((l, n) => put.run(id, l.key, n, JSON.stringify(l)));
    const old = 'select id from zotero_report order by id desc limit -1 offset ?';
    this.db.prepare(`delete from zotero_line where report_id in (${old})`).run(KEPT);
    this.db.prepare(`delete from zotero_report where id in (${old})`).run(KEPT);
  }

  change(id: Id, lines: readonly LineChange[]): void {
    const put = this.db.prepare('update zotero_line set work_id = coalesce(?, work_id), line = json_patch(line, ?) where report_id = ? and key = ?');
    for (const { workId, ...l } of lines) put.run(workId ?? null, JSON.stringify(l), id, l.key);
  }

  /** An annotation found its place, or not, some time after the import. */
  later(library: string, lines: readonly LineChange[]): void {
    const r = this.db.prepare("select id from zotero_report where json_extract(head, '$.library.id') = ? order by id desc limit 1").get(library) as { id: Id } | undefined;
    if (r) this.change(r.id, lines);
  }

  end(id: Id, state: 'done' | 'stopped', at: IsoDate, notes: readonly string[]): void {
    this.db.prepare("update zotero_report set head = json_set(head, '$.state', ?, '$.finishedAt', ?, '$.notes', json(?)) where id = ?").run(state, at, JSON.stringify(notes), id);
  }

  /** At the start of the program no import is running. */
  broken(): void {
    this.db.prepare("update zotero_report set head = json_set(head, '$.state', 'broken') where json_extract(head, '$.state') = 'running'").run();
  }

  /** Papers deleted for good leave no words in a report. */
  forget(workIds: readonly Id[]): void {
    this.db.prepare("update zotero_line set work_id = null, line = json_set(json_remove(line, '$.folders'), '$.title', '', '$.reason', 'Its paper was deleted for good here.') where work_id in (select value from json_each(?))").run(JSON.stringify(workIds));
  }

  /** `here`: the paper in the library that an id means now, or null. */
  get(id: Id, here: (workId: Id) => Id | null): ZoteroReport | null {
    const r = this.db.prepare('select head from zotero_report where id = ?').get(id) as { head: string } | undefined;
    if (!r) return null;
    const rows = (this.db.prepare('select line, work_id w from zotero_line where report_id = ? order by n').all(id) as { line: string; w: Id | null }[]).map(({ line, w }) => {
      const at = w && here(w);
      return { ...(JSON.parse(line) as ZoteroLine), ...(at ? { workId: at } : {}) };
    });
    return { id, ...(JSON.parse(r.head) as Head), rows, lines: rows.length, sums: sumsOf(rows), missing: rows.filter(isMissing).length };
  }

  heads(): ZoteroReportHead[] {
    return (this.db.prepare('select id from zotero_report order by id desc').all() as { id: Id }[]).map(({ id }) => {
      const { rows: _rows, notes: _notes, ...head } = this.get(id, () => null)!;
      return head;
    });
  }
}
