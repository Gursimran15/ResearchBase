import type { GroupDirectory } from '@researchbase/domain/groupLibrary';
import { CHANGEABLE, OVERVIEW_WORDS, SHARED_TITLE_MAX, sharedIdea, sharedQuote, type SharedIdea, type SharedChange, type SharedComment, type SharedItem, type SharedOverview, type SharedPatch, type SharedScope, type SharedSession, type SharedWord } from '@researchbase/domain/groupShared';
import type { PolicyWorld } from '@researchbase/domain/policy/access';
import { authorizeShared, type CommentOn, type SharedAction, type SharedKind, type SharedRecord } from '@researchbase/domain/policy/shared';
import { sameValue } from '@researchbase/domain/sync/merge';
import type { Id, Membership, Work } from '@researchbase/domain/types';
import { transaction, type Db } from '../db/sqlite';
import { uuidv7 } from '../ids';
import type { RecordStore, StoredRecord } from '../store/records';
import { GroupLibraryError } from './groupLibrary';

type Data = Record<string, unknown> & { projectId: Id; authorId: Id; createdAt: string; removedBy?: Id; withheld?: boolean; lost?: boolean };
type Row = { id: Id; kind: SharedKind; data: Data; deleted: boolean };
const ITEMS = ['shared-annotation', 'discussion', 'page', 'session'] as const;

/**
 * What a project's members say to each other, in this computer's copy of the group (ADR 0021). Every change is an
 * ordinary write to the group's own store, queued and sent like any other. What this member may read and do is decided
 * by the same rules as on the server, from what the server last said of the projects, to explain it at once.
 */
export class GroupShared {
  constructor(
    private readonly db: Db,
    private readonly records: RecordStore,
    private readonly o: { workspaceId: Id; memberId: Id; directory: () => GroupDirectory | null; now?: () => string; disk: { clear(): void; settle(): void } },
  ) {}

  view(scope: SharedScope): SharedItem[] {
    const about = 'workId' in scope ? (d: Data) => d.workId === scope.workId : (d: Data) => d.projectId === scope.projectId;
    const rows = ITEMS.filter((k) => 'workId' in scope || k !== 'shared-annotation').flatMap((k) => this.rows(k).filter((r) => about(r.data)));
    const world = rows.length ? this.world(rows.map((r) => r.data.workId)) : null;
    if (!world) return [];
    const unsent = new Set(this.records.pendingOutbox().map((p) => p.recordId));
    const under = new Map<Id, Row[]>();
    for (const c of this.rows('comment')) {
      const list = under.get(c.data.on as Id);
      if (list) list.push(c);
      else under.set(c.data.on as Id, [c]);
    }
    const said = (r: Row) => {
      const by = this.removedBy(r);
      const may = (a: SharedAction) => !r.data.lost && this.allows(world, a, r);
      const answer = { ...facts(r, by), id: '', kind: 'comment' as const, authorId: this.o.memberId, on: { kind: r.kind, id: r.id } as CommentOn };
      delete answer.removedBy;
      return {
        id: r.id, projectId: r.data.projectId, authorId: r.data.authorId, createdAt: r.data.createdAt, unsent: unsent.has(r.id), ...(r.data.lost ? { lost: true as const } : {}), ...(by ? { removedBy: by } : {}),
        may: {
          edit: may('edit'), remove: may('remove'), restore: may('restore'),
          comment: !r.data.lost && r.kind !== 'comment' && r.kind !== 'session' && this.decide(world, 'create', { ...answer, workId: null }).allow,
        },
      };
    };
    const byTime = (a: { createdAt: string; id: Id }, b: { createdAt: string; id: Id }) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1);
    return rows.filter((r) => this.allows(world, 'read', r)).map((r): SharedItem => {
      const comments: SharedComment[] = (under.get(r.id) ?? []).filter((c) => this.allows(world, 'read', c)).map((c) => ({ ...said(c), text: c.data.text as string })).sort(byTime);
      const { projectId: _p, authorId: _a, createdAt: _c, removedBy: _r, gone: _g, lost: _l, ...own } = r.data;
      return { ...own, ...said(r), kind: r.kind, comments } as unknown as SharedItem;
    }).sort(byTime);
  }

  /** What is there across all projects, without what was removed: whole pages are read only where they are opened. */
  overview(): SharedOverview {
    const rows = ITEMS.flatMap((k) => this.rows(k));
    const world = rows.length ? this.world(rows.map((r) => r.data.workId)) : null;
    if (!world) return { words: [], sessions: [] };
    const there = (r: Row) => !this.removedBy(r) && this.allows(world, 'read', r);
    const items = new Map(rows.filter(there).map((r) => [r.id, r]));
    const words: SharedWord[] = [];
    for (const r of [...items.values(), ...this.rows('comment').filter(there)]) {
      const about = r.kind === 'comment' ? items.get(r.data.on as Id) : r;
      if (!about || r.kind === 'session' || r.data.authorId === this.o.memberId) continue;
      const d = r.data as Data & { title?: string; text?: string; quote?: string };
      words.push({
        id: r.id, kind: r.kind, projectId: about.data.projectId, workId: (about.data.workId as Id | null | undefined) ?? null, authorId: d.authorId, createdAt: d.createdAt,
        words: Array.from((r.kind === 'discussion' || r.kind === 'page' ? d.title : d.text || d.quote) ?? '').slice(0, 200).join(''),
        ...(r.kind === 'comment' ? { on: about.id } : {}), ...(d.lost ? { lost: true as const } : {}), ...(r.kind === 'page' && d.idea ? { idea: true as const } : {}),
      });
    }
    const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return {
      words: words.sort((a, b) => order(b.createdAt, a.createdAt) || order(b.id, a.id)).slice(0, OVERVIEW_WORDS),
      sessions: [...items.values()].filter((r) => r.kind === 'session').map(({ id, data }) => {
        const { projectId, workId, date, presenterId, archived, questions: asked } = data as Data & SharedSession;
        return { id, projectId, workId, date, presenterId, archived, questions: asked };
      }).sort((a, b) => order(a.date, b.date) || order(a.id, b.id)),
    };
  }

  /** Carries out a change; what it made is named, so the interface can show it. */
  change(c: SharedChange): Id | null {
    const made = transaction(this.db, () => {
      switch (c.do) {
        case 'share-annotation': return this.add('shared-annotation', c.projectId, { workId: c.workId, category: c.category, text: c.text.trim(), quote: sharedQuote(c.quote), page: c.page });
        case 'start-discussion': {
          const id = this.add('discussion', c.projectId, { title: title(c.title), workId: c.workId, settled: false });
          if (c.text.trim()) this.comment(id, c.text);
          return id;
        }
        case 'write-page': return this.add('page', c.projectId, { title: title(c.title), text: c.text, workId: c.workId, handout: c.handout });
        // An idea is a page of the project that holds the idea's template (D-148, ADR 0061).
        case 'write-idea': return this.add('page', c.projectId, { title: title(c.title), text: '', workId: null, handout: false, idea: this.idea(c.projectId, c.idea) });
        case 'plan-session':
          this.handout(c.projectId, c.handoutPageId);
          return this.add('session', c.projectId, { workId: c.workId, date: c.date, presenterId: c.presenterId, handoutPageId: c.handoutPageId, archived: false, questions: questions(c.questions) });
        case 'comment': return this.comment(c.on, c.text);
        case 'edit': this.edit(c.id, c.patch, c.seen); return null;
        case 'remove': {
          this.records.remove(this.found(c.id, 'remove').id);
          return null;
        }
        case 'restore': {
          const r = this.found(c.id, 'restore');
          const { removedBy: _by, ...data } = r.data;
          this.records.put(r.kind, data, { id: r.id, ownerId: r.data.authorId, restore: true });
          return null;
        }
        case 'let-go': {
          if (!this.row(c.id)?.data.lost) throw new GroupLibraryError(GONE);
          this.records.erase([c.id, ...this.rows('comment').flatMap((x) => (x.data.on === c.id ? [x.id] : []))]);
          this.o.disk.clear();
          return null;
        }
      }
    });
    if (c.do === 'let-go') this.o.disk.settle();
    return made;
  }

  // ---------------------------------------------------------------- inside

  private add(kind: SharedKind, projectId: Id, fields: Record<string, unknown>): Id {
    const id = uuidv7();
    const data: Data = { ...fields, projectId, authorId: this.o.memberId, createdAt: (this.o.now ?? (() => new Date().toISOString()))() };
    this.must('create', { id, kind, data, deleted: false });
    this.records.put(kind, data, { id, ownerId: this.o.memberId, visibility: 'group' });
    return id;
  }

  private comment(on: Id, text: string): Id {
    const about = this.row(on);
    if (!about || about.kind === 'comment' || about.kind === 'session') throw new GroupLibraryError(GONE);
    if (about.data.lost) throw new GroupLibraryError(LOST);
    if (!text.trim()) throw new GroupLibraryError('Write something first.');
    return this.add('comment', about.data.projectId, { onKind: about.kind, on, text: text.trim() });
  }

  private edit(id: Id, patch: SharedPatch, seen: SharedPatch): void {
    const r = this.found(id, 'edit');
    const fields = (Object.keys(patch) as (keyof SharedPatch)[]).filter((f) => !sameValue(patch[f], seen[f]));
    if (fields.some((f) => !CHANGEABLE[r.kind].includes(f))) throw new GroupLibraryError('That cannot be changed here. Open the paper in its group’s library.');
    if (fields.some((f) => !sameValue(r.data[f], seen[f]) && !sameValue(r.data[f], patch[f]))) {
      throw new GroupLibraryError('Someone else changed this while you did. Copy what you want to keep, then close this and open it again.');
    }
    // A page becomes an idea, or stops being one, only by being written again.
    if (fields.includes('idea') && !r.data.idea) throw new GroupLibraryError('That cannot be changed here. Open the paper in its group’s library.');
    const next: Data = { ...r.data };
    for (const f of fields) next[f] = f === 'title' ? title(patch.title!) : f === 'questions' ? questions(patch.questions!) : f === 'idea' ? this.idea(r.data.projectId, patch.idea!) : patch[f];
    if (r.kind === 'comment' && !String(next.text).trim()) throw new GroupLibraryError('Write something first.');
    if (fields.includes('handoutPageId')) this.handout(r.data.projectId, next.handoutPageId as Id | null);
    if (fields.length) this.records.put(r.kind, next, { id, ownerId: r.data.authorId });
  }

  private handout(projectId: Id, pageId: Id | null): void {
    const p = pageId === null ? null : this.row(pageId);
    if (pageId !== null && (!p || p.kind !== 'page' || p.deleted || p.data.lost || p.data.projectId !== projectId)) throw new GroupLibraryError('The handout is not a page of this project. Choose a page of this project.');
    if (p?.data.idea) throw new GroupLibraryError('An idea is not a handout. Choose a page of this project.');
  }

  /** The idea as it is kept: only papers placed in its project on this computer, each once (D-148). */
  private idea(projectId: Id, i: SharedIdea): SharedIdea {
    const idea = sharedIdea(i);
    if (!idea.workIds.length) return idea;
    const here = new Set((this.db.prepare(`select json_extract(data, '$.workId') workId from record where type = 'membership' and deleted_at is null
      and json_extract(data, '$.projectId') = ? and json_extract(data, '$.workId') in (select value from json_each(?))`).all(projectId, JSON.stringify(idea.workIds)) as { workId: Id }[]).map((m) => m.workId));
    if (idea.workIds.some((w) => !here.has(w))) throw new GroupLibraryError('A paper the idea builds on is not in this project. Choose papers of this project.');
    return idea;
  }

  private found(id: Id, action: SharedAction): Row {
    const r = this.row(id);
    if (!r) throw new GroupLibraryError(GONE);
    if (r.data.lost) throw new GroupLibraryError(LOST);
    this.must(action, r);
    return r;
  }
  private must(action: SharedAction, r: Row): void {
    const about = r.kind === 'comment' ? this.row(r.data.on as Id)?.data.workId : r.data.workId;
    const world = this.world([about]);
    const d = world ? this.decide(world, action, facts(r, this.removedBy(r))) : null;
    if (!d?.allow) throw new GroupLibraryError(d?.code === 'forbidden' ? d.reason : GONE);
  }

  private allows(world: PolicyWorld, action: SharedAction, r: Row): boolean {
    return this.decide(world, action, facts(r, this.removedBy(r))).allow;
  }
  private decide(world: PolicyWorld, action: SharedAction, r: SharedRecord) {
    return authorizeShared(world, { memberId: this.o.memberId, deviceId: HERE }, action, r, (id) => {
      const o = this.row(id);
      return o && facts(o, this.removedBy(o));
    });
  }
  /** Who removed it decides who may bring it back. The server says who; not yet heard of there, it was this member. */
  private removedBy(r: Row): Id | null {
    return r.deleted ? (r.data.removedBy ?? this.o.memberId) : null;
  }

  private rows(kind: SharedKind): Row[] {
    return this.records.list<Data>(kind, { includeDeleted: true }).filter((r) => !r.data.withheld).map(row);
  }
  private row(id: Id): Row | null {
    const r = this.records.get<Data>(id, { includeDeleted: true });
    return r && KINDS.includes(r.meta.type) && !r.data.withheld ? row(r) : null;
  }

  /**
   * What the rules read, as this computer knows it: the projects this member reads with their role there, and where the
   * papers concerned are. Not every place of the group: each decision looks through those given.
   */
  private world(about: readonly unknown[]): PolicyWorld | null {
    const d = this.o.directory();
    if (!d) return null;
    const { workspaceId, memberId } = this.o;
    const works = JSON.stringify([...new Set(about.filter((w) => typeof w === 'string'))]);
    return {
      workspaces: [{ id: workspaceId, name: '', kind: 'group', authority: 'group-server', revocationEpoch: 0 }],
      members: [{ id: memberId, name: '', initials: '', role: 'viewer', email: '', status: 'active', devices: [{ id: HERE, label: '', state: 'active', lastSeen: '' }] }],
      workspaceMembers: { [memberId]: [workspaceId] },
      projects: d.projects.map((p) => ({
        id: p.id, workspaceId, name: p.name, description: '', goal: '', ownerId: p.ownerId, visibility: 'group', selectedMemberIds: [], roleOverrides: { [memberId]: p.role }, aiPolicy: 'disabled', onlineOnly: false, createdAt: '', color: '',
      })),
      collections: [], versions: [], grants: [], annotations: [],
      memberships: (this.db.prepare(`select json_extract(data, '$.workId') workId, json_extract(data, '$.projectId') projectId from record
        where type = 'membership' and deleted_at is null and json_extract(data, '$.workId') in (select value from json_each(?))`).all(works) as { workId: Id; projectId: Id }[]).map((m): Membership => ({ ...m, collectionId: null, addedBy: '', addedAt: '' })),
      works: (this.db.prepare("select id from record where type = 'work' and id in (select value from json_each(?))").all(works) as { id: Id }[]).map(({ id }) => ({ id, workspaceId }) as Work),
    };
  }
}

const HERE = 'this-computer';
const KINDS: readonly string[] = ['shared-annotation', 'page', 'discussion', 'comment', 'session'];
const GONE = 'That is no longer here. Open the list again.';
const LOST = 'The group’s server does not have this since it was restored. Ask its author to send it again.';

const row = (r: StoredRecord<Data>): Row => ({ id: r.meta.id, kind: r.meta.type as SharedKind, data: r.data, deleted: r.meta.deletedAt !== null });
const facts = ({ id, kind, data }: Row, removedBy: Id | null): SharedRecord => ({
  id, kind, projectId: data.projectId, authorId: data.authorId, workId: typeof data.workId === 'string' ? data.workId : null,
  ...(kind === 'comment' ? { on: { kind: data.onKind, id: data.on } as CommentOn } : {}), ...(removedBy ? { removedBy } : {}),
});

function title(t: string): string {
  const s = t.replace(/\s+/g, ' ').trim().slice(0, SHARED_TITLE_MAX);
  if (!s) throw new GroupLibraryError('Give it a title.');
  return s;
}
const questions = (qs: readonly string[]) => qs.map((q) => q.trim()).filter(Boolean);
