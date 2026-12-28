import type { Work } from '@researchbase/domain/types';
import type { Db } from '../db/sqlite';

/** Text as indexed: never the snippet's match delimiters, which a search result would otherwise mistake for matches. */
export const indexable = (s: string) => s.replace(/[\uE000\uE001]/g, '');

/** The indexed details of a paper; the one place that decides them (the core, and the measurement's seed). */
export function indexedFields(work: Work): IndexedFields {
  return {
    title: indexable(work.title), authors: indexable(work.authors.map((a) => `${a.given} ${a.family}`).join('; ')), abstract: indexable(work.abstract), venue: indexable(work.venue),
    keys: [work.citationKey, ...work.keyAliases, work.doi ?? '', work.arxiv ?? ''].join(' '),
  };
}

/** The indexed fields of a paper, already made indexable by the caller. */
export interface IndexedFields {
  title: string;
  authors: string;
  abstract: string;
  venue: string;
  keys: string;
}

/**
 * The full-text search index of one workspace (`work_fts`, FTS5): one row per paper, live or in Trash.
 *
 * FTS5 finds a row only by `rowid` or by `MATCH`: a condition on the `work_id` column reads every row, full text
 * included (review M3-01: each such statement scanned hundreds of megabytes in a large library). `work_fts_row` maps
 * a paper to its row, so every write addresses the row directly. Both tables are written in the caller's transaction.
 *
 * A paper in Trash keeps its row (searches skip it), because deleting a row tokenizes its stored text again. Rows
 * are removed for a paper merged into another; deleting papers for good, when it is built, must remove theirs.
 */
export class SearchIndex {
  private readonly statements = new Map<string, ReturnType<Db['prepare']>>();

  constructor(private readonly db: Db) {}

  private sql(text: string): ReturnType<Db['prepare']> {
    let s = this.statements.get(text);
    if (!s) this.statements.set(text, (s = this.db.prepare(text)));
    return s;
  }

  /** The row of a paper, if it is indexed. */
  rowOf(workId: string): number | undefined {
    return (this.sql('select row from work_fts_row where work_id = ?').get(workId) as { row: number } | undefined)?.row;
  }

  /** Writes a paper's details; its full text is kept (it is written by `setFulltext` when a file has been read). */
  put(workId: string, f: IndexedFields, fulltext?: string): void {
    const row = this.rowOf(workId);
    const now = row === undefined ? undefined : (this.sql('select title, authors, abstract, venue, keys from work_fts where rowid = ?').get(row) as IndexedFields | undefined);
    // A mapping whose row is gone (review M4-09) is dropped, and the paper is indexed again below.
    if (row !== undefined && !now) this.sql('delete from work_fts_row where work_id = ?').run(workId);
    if (row !== undefined && now) {
      if (fulltext === undefined) {
        // FTS5 rewrites a row by tokenizing all of it again, full text included: a change to details the index does
        // not hold (tags, reading state, status) leaves the row alone.
        if (now.title === f.title && now.authors === f.authors && now.abstract === f.abstract && now.venue === f.venue && now.keys === f.keys) return;
        this.sql('update work_fts set title = ?, authors = ?, abstract = ?, venue = ?, keys = ? where rowid = ?').run(f.title, f.authors, f.abstract, f.venue, f.keys, row);
      } else {
        this.sql('update work_fts set title = ?, authors = ?, abstract = ?, venue = ?, keys = ?, fulltext = ? where rowid = ?').run(f.title, f.authors, f.abstract, f.venue, f.keys, fulltext, row);
      }
      return;
    }
    const r = this.sql('insert into work_fts(work_id, title, authors, abstract, venue, keys, fulltext) values (?, ?, ?, ?, ?, ?, ?)')
      .run(workId, f.title, f.authors, f.abstract, f.venue, f.keys, fulltext ?? '');
    this.sql('insert or replace into work_fts_row(work_id, row) values (?, ?)').run(workId, Number(r.lastInsertRowid));
  }

  /** Replaces a paper's full text; does nothing for a paper that is not indexed (merged away, or put in Trash under schema 4). */
  setFulltext(workId: string, fulltext: string): void {
    const row = this.rowOf(workId);
    if (row !== undefined) this.sql('update work_fts set fulltext = ? where rowid = ?').run(fulltext, row);
  }

  /** Takes a paper out of the index (a paper merged into another). */
  remove(workId: string): void {
    const row = this.rowOf(workId);
    if (row === undefined) return;
    this.sql('delete from work_fts where rowid = ?').run(row);
    this.sql('delete from work_fts_row where work_id = ?').run(workId);
  }
}
