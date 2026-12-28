// Citations between papers of the library, from their own reference lists (REQ-GRF-01, REQ-GRF-02): found on this
// computer, without any network. Everything here is derived from the texts and can be made again at any time.
//
// Two things can be new: a text that was read, and a paper whose title, authors, year or identifiers are new. A text is
// looked through for every paper; a new paper is looked for in every reference list. Both go in short steps between
// other work, so that a library of 10,000 papers is never held by it.
import { gunzipSync } from 'node:zlib';
import { CitableIndex, referenceList, type CitableWork, type Citation } from '@researchbase/domain/graph/references';
import type { PageTextMap } from '@researchbase/domain/pdftext';
import type { CitationEdge, Id } from '@researchbase/domain/types';
import { transaction, type Db } from '../db/sqlite';

/** Raised when lists are recognised differently: then every text is looked through again. */
const RULE = 3;
const STEP_MS = 12;

export class Citations {
  /** What was last looked for of each paper. */
  private readonly known: Map<Id, string>;
  private readonly same = new WeakSet<CitableWork>();
  private all: { of: readonly CitableWork[]; index: CitableIndex } | null = null;

  private unread: Id[] | null = null;
  private pass: { works: CitableWork[]; index: CitableIndex; after: Id } | null = null;
  /** Goes up when what is found has changed. */
  rev = 0;

  constructor(private readonly db: Db) {
    this.known = new Map((db.prepare('select work_id id, looked_for sig from citable').all() as { id: Id; sig: string }[]).map((r) => [r.id, r.sig]));
  }

  /** A text was read, or read again. */
  textRead(versionId: Id): void {
    this.db.prepare('delete from reference_list where version_id = ?').run(versionId);
    this.unread = null;
  }

  /** Does a little of what is left, for the live papers; false when nothing is left. */
  step(works: readonly CitableWork[]): boolean {
    const until = Date.now() + STEP_MS;
    return transaction(this.db, () => {
      this.unread ??= (this.db.prepare('select t.version_id id from text_map t left join reference_list r on r.version_id = t.version_id and r.rule = ? where r.version_id is null').all(RULE) as { id: Id }[]).map((r) => r.id);
      for (let id = this.unread.pop(); id; id = this.unread.pop()) {
        this.readList(id, works);
        if (Date.now() >= until) return true;
      }
      this.pass ??= this.nextPass(works);
      if (!this.pass) return false;
      const { index, after } = this.pass;
      const next = this.db.prepare('select version_id id, folded from reference_list where version_id > ? order by version_id limit 1');
      for (let at = after; ; this.pass.after = at) {
        const row = next.get(at) as { id: Id; folded: string } | undefined;
        if (!row) break;
        at = row.id;
        if (index.perhapsIn(row.folded)) {
          const list = this.listOf(at);
          if (list) this.keep(at, index.citedIn(list, null));
          else if (this.db.prepare("update reference_list set recognised = 0, folded = '' where version_id = ?").run(at).changes) this.rev++;
        }
        if (Date.now() >= until) { this.pass.after = at; return true; }
      }
      const put = this.db.prepare('insert or replace into citable(work_id, looked_for) values (?, ?)');
      for (const w of this.pass.works) { const sig = signature(w); put.run(w.id, sig); this.known.set(w.id, sig); this.same.add(w); }
      this.pass = null;
      return true;
    });
  }

  /** The papers to look for; what is found of papers that are gone or have changed is taken away. */
  private nextPass(works: readonly CitableWork[]): { works: CitableWork[]; index: CitableIndex; after: Id } | null {
    const changed = works.filter((w) => {
      if (this.same.has(w)) return false;
      if (this.known.get(w.id) !== signature(w)) return true;
      this.same.add(w);
      return false;
    });
    const forget = this.db.prepare('delete from citation where to_work = ?');
    const drop = (id: Id) => { if (forget.run(id).changes) this.rev++; };
    if (this.known.size) {
      const live = new Set(works.map((w) => w.id));
      for (const id of this.known.keys()) if (!live.has(id)) { drop(id); this.db.prepare('delete from citable where work_id = ?').run(id); this.known.delete(id); }
      for (const w of changed) if (this.known.has(w.id)) drop(w.id);
    }
    return changed.length ? { works: changed, index: new CitableIndex(changed), after: '' } : null;
  }

  /** Null also where the stored text cannot be read any more: one such text does not end the search in the others. */
  private listOf(versionId: Id) {
    const row = this.db.prepare('select map from text_map where version_id = ?').get(versionId) as { map: Uint8Array } | undefined;
    try {
      return row ? referenceList(JSON.parse(gunzipSync(row.map).toString('utf8')) as PageTextMap) : null;
    } catch {
      return null;
    }
  }

  private readList(versionId: Id, works: readonly CitableWork[]): void {
    const list = this.listOf(versionId);
    if (this.db.prepare('delete from citation where version_id = ?').run(versionId).changes) this.rev++;
    this.db.prepare('insert or replace into reference_list(version_id, rule, recognised, folded) values (?, ?, ?, ?)').run(versionId, RULE, list ? 1 : 0, list ? CitableIndex.folded(list) : '');
    if (!list) return;
    this.rev++;
    if (this.all?.of !== works) this.all = { of: works, index: this.all ? this.all.index.now(works) : new CitableIndex(works) };
    this.keep(versionId, this.all.index.citedIn(list, null));
  }

  private keep(versionId: Id, found: readonly Citation[]): void {
    const put = this.db.prepare('insert or replace into citation(version_id, to_work, by, page) values (?, ?, ?, ?)');
    for (const c of found) put.run(versionId, c.to, c.by, c.page);
    if (found.length) this.rev++;
  }

  /**
   * Each citation from or to one of these papers once, and which of them have a reference list that was recognised.
   * `of` names the paper of each version; only live papers are in it and in `live`. `into` names where a merged one is now.
   */
  around(asked: ReadonlySet<Id>, { of, live, into }: { of: ReadonlyMap<Id, Id>; live: ReadonlySet<Id>; into: ReadonlyMap<Id, Id> }): { edges: CitationEdge[]; listed: Id[] } {
    const edges = new Map<string, CitationEdge>();
    const take = (rows: unknown[]) => {
      for (const c of rows as { v: Id; t: Id; by: Citation['by']; page: number }[]) {
        const from = of.get(c.v);
        const to = into.get(c.t) ?? c.t;
        const id = `cites:${from}:${to}`;
        if (from && from !== to && live.has(to) && !edges.has(id)) edges.set(id, { id, from, to, kind: 'cites', source: 'its own reference list', evidence: 'reference-matched', by: c.by, page: c.page });
      }
    };
    const texts = JSON.stringify([...of].flatMap(([v, w]) => (asked.has(w) ? [v] : [])));
    const COLUMNS = 'select version_id v, to_work t, by, page from citation';
    take(this.db.prepare(`${COLUMNS} where version_id in (select value from json_each(?)) order by version_id, to_work`).all(texts));
    take(this.db.prepare(`${COLUMNS} where to_work in (select value from json_each(?)) order by version_id, to_work`).all(JSON.stringify([...asked, ...[...into].flatMap(([from, to]) => (asked.has(to) ? [from] : []))])));
    const listed = (this.db.prepare('select version_id id from reference_list where recognised = 1 and version_id in (select value from json_each(?)) order by version_id').all(texts) as { id: Id }[]).map((r) => of.get(r.id)!);
    return { edges: [...edges.values()], listed };
  }
}

const signature = (w: CitableWork) => JSON.stringify([w.title, w.year, w.doi ?? '', w.arxiv ?? '', w.authors[0]?.family ?? '']);
