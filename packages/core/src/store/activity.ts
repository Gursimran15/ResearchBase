import { uuidv7 } from '../ids';
import type { Db } from '../db/sqlite';

/**
 * Recent activity in one workspace (REQ-WS-04, REQ-WS-06; workspace migration 8). An event says what was done, to
 * what, and in which project; it holds no content. Its sentence is written when it is shown (`describeActivity`), from
 * the names the records have then, so a renamed paper is shown by its new title, and a record removed for good takes
 * its events with it (a trigger).
 */
export type ActivityKind =
  | 'imported'
  | 'added-to-project'
  | 'reading-status'
  | 'noted'
  | 'wiki-edited'
  | 'idea-added'
  | 'project-created'
  | 'moved-to-trash'
  | 'restored';

export type ActivityTargetKind = 'work' | 'wiki' | 'idea' | 'project';

export interface ActivityRow {
  id: string;
  at: string;
  actorId: string;
  projectId: string | null;
  kind: ActivityKind;
  target: { kind: ActivityTargetKind; id: string };
  /** A short label the sentence needs (a reading status), never content. */
  detail: string;
}

/** The most events kept; older ones are removed as new ones come. */
export const ACTIVITY_CAP = 5000;
/** The same kind of event on the same target within this time is one event, brought up to date (moving through a paper). */
export const ACTIVITY_MERGE_MS = 10 * 60_000;
const DETAIL_MAX = 80;

interface Row { seq: number; id: string; at: string; actor_id: string; project_id: string | null; kind: ActivityKind; target_kind: ActivityTargetKind; target_id: string; detail: string }

export class ActivityLog {
  constructor(private readonly db: Db, private readonly opts: { now?: () => string; cap?: number } = {}) {}

  private now(): string {
    return (this.opts.now ?? (() => new Date().toISOString()))();
  }

  /** Records an event, or brings up to date the latest one of the same kind, actor and target if it is recent. */
  add(e: Omit<ActivityRow, 'id' | 'at'>): void {
    const at = this.now();
    const detail = e.detail.slice(0, DETAIL_MAX);
    const last = this.db.prepare('select * from activity order by seq desc limit 1').get() as Row | undefined;
    if (
      last && last.kind === e.kind && last.actor_id === e.actorId && last.target_id === e.target.id && last.target_kind === e.target.kind &&
      last.project_id === e.projectId && Date.parse(at) - Date.parse(last.at) < ACTIVITY_MERGE_MS
    ) {
      this.db.prepare('update activity set at = ?, detail = ? where seq = ?').run(at, detail, last.seq);
      return;
    }
    this.db.prepare('insert into activity(id, at, actor_id, project_id, kind, target_kind, target_id, detail) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(uuidv7(), at, e.actorId, e.projectId, e.kind, e.target.kind, e.target.id, detail);
    const cap = this.opts.cap ?? ACTIVITY_CAP;
    this.db.prepare('delete from activity where seq <= (select max(seq) from activity) - ?').run(cap);
  }

  /** The latest events, newest first. */
  recent(limit = 200): ActivityRow[] {
    return (this.db.prepare('select * from activity order by seq desc limit ?').all(limit) as unknown as Row[]).map(toRow);
  }

  /**
   * The latest events, and the latest of each project however long ago they were, newest first (review M20-07): a
   * quiet project's activity is not pushed out of its own page by busy ones. Read through `activity_project`.
   */
  recentWithProjects(limit = 200, perProject = 50): ActivityRow[] {
    const projects = this.db.prepare('select distinct project_id as p from activity where project_id is not null').all() as unknown as { p: string }[];
    const latest = this.db.prepare('select * from activity where project_id = ? order by seq desc limit ?');
    const rows = new Map<number, Row>();
    for (const r of this.db.prepare('select * from activity order by seq desc limit ?').all(limit) as unknown as Row[]) rows.set(r.seq, r);
    for (const { p } of projects) for (const r of latest.all(p, perProject) as unknown as Row[]) rows.set(r.seq, r);
    return [...rows.values()].sort((a, b) => b.seq - a.seq).map(toRow);
  }
}

function toRow(r: Row): ActivityRow {
  return { id: r.id, at: r.at, actorId: r.actor_id, projectId: r.project_id, kind: r.kind, target: { kind: r.target_kind, id: r.target_id }, detail: r.detail };
}

/** What `describeActivity` needs to name things: the current name of a target, or null if there is none. */
export interface ActivityNames {
  name(kind: ActivityTargetKind, id: string): string | null;
  project(id: string): string | null;
}

/** The sentence shown after the actor's name ("Ada imported …"), from the names as they are now. */
export function describeActivity(e: ActivityRow, names: ActivityNames): string {
  const fallback: Record<ActivityTargetKind, string> = { work: 'a paper', wiki: 'a page', idea: 'an idea', project: 'a project' };
  const what = names.name(e.target.kind, e.target.id);
  const target = what ? `“${what}”` : fallback[e.target.kind];
  const project = e.projectId ? names.project(e.projectId) : null;
  const inProject = project ? ` in ${project}` : '';
  switch (e.kind) {
    case 'imported': return `imported ${target}`;
    case 'added-to-project': return `added ${target} to ${project ?? 'a project'}`;
    case 'reading-status': return `marked ${target} as ${e.detail || 'changed'}`;
    case 'noted': return `wrote a note on ${target}`;
    case 'wiki-edited': return `edited the page ${target}${inProject}`;
    case 'idea-added': return `added the idea ${target}${inProject}`;
    case 'project-created': return `created the project ${target}`;
    case 'moved-to-trash': return `moved ${target} to Trash`;
    case 'restored': return `restored ${target} from Trash`;
  }
}
