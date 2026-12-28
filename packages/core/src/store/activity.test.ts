import path from 'node:path';
import { openDatabase, type Db } from '../db/sqlite';
import { migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { tempDir } from '../testing';
import { RecordStore } from './records';
import { ACTIVITY_MERGE_MS, ActivityLog, describeActivity, type ActivityNames, type ActivityRow } from './activity';

let t: ReturnType<typeof tempDir>;
let db: Db;
let clock = Date.parse('2026-12-18T09:00:00Z');
const now = () => new Date(clock).toISOString();
beforeEach(async () => {
  t = tempDir();
  db = openDatabase(path.join(t.dir, 'w.db'));
  await migrate(db, WORKSPACE_MIGRATIONS);
  clock = Date.parse('2026-12-18T09:00:00Z');
});
afterEach(() => { db.close(); t.cleanup(); });

const event = (o: Partial<Omit<ActivityRow, 'id' | 'at'>> = {}): Omit<ActivityRow, 'id' | 'at'> => ({
  actorId: 'me', projectId: null, kind: 'imported', target: { kind: 'work', id: 'w1' }, detail: '', ...o,
});

describe('the activity log (REQ-WS-04, REQ-WS-06)', () => {
  it('keeps events newest first, and merges the same event on the same target within ten minutes', () => {
    const log = new ActivityLog(db, { now });
    log.add(event());
    clock += 1000;
    log.add(event({ kind: 'reading-status', detail: 'Reading' }));
    clock += 60_000;
    log.add(event({ kind: 'reading-status', detail: 'Read' }));
    expect(log.recent().map((e) => [e.kind, e.detail])).toEqual([['reading-status', 'Read'], ['imported', '']]);
    expect(log.recent()[0]!.at).toBe(now());
    // Later than the merge window, or on another target, it is a new event.
    clock += ACTIVITY_MERGE_MS;
    log.add(event({ kind: 'reading-status', detail: 'Reading' }));
    log.add(event({ kind: 'reading-status', target: { kind: 'work', id: 'w2' }, detail: 'Reading' }));
    expect(log.recent()).toHaveLength(4);
    expect(log.recent(2).map((e) => e.target.id)).toEqual(['w2', 'w1']);
  });

  it('keeps a quiet project\u2019s latest events in reach after 201 others (review M20-07)', () => {
    const log = new ActivityLog(db, { now });
    log.add(event({ projectId: 'proj_quiet', kind: 'project-created', target: { kind: 'project', id: 'proj_quiet' } }));
    log.add(event({ projectId: 'proj_quiet', kind: 'added-to-project', target: { kind: 'work', id: 'w_quiet' } }));
    for (let i = 0; i < 201; i++) log.add(event({ projectId: i % 2 ? 'proj_busy' : null, target: { kind: 'work', id: `w${i}` } }));
    // The latest 200 alone no longer hold them.
    expect(log.recent(200).some((e) => e.projectId === 'proj_quiet')).toBe(false);
    const all = log.recentWithProjects(200, 50);
    expect(all.filter((e) => e.projectId === 'proj_quiet').map((e) => e.target.id)).toEqual(['w_quiet', 'proj_quiet']);
    // Newest first throughout, with no event twice; the busy project keeps at least its latest 50.
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
    expect(all.slice(0, 200).map((e) => e.id)).toEqual(log.recent(200).map((e) => e.id));
    expect(all.at(-1)!.target.id).toBe('proj_quiet');
    expect(all.filter((e) => e.projectId === 'proj_busy').length).toBeGreaterThanOrEqual(50);
    expect(all).toHaveLength(202);
  });

  it('keeps at most its cap, removing the oldest', () => {
    const log = new ActivityLog(db, { now, cap: 3 });
    for (let i = 0; i < 5; i++) log.add(event({ target: { kind: 'work', id: `w${i}` } }));
    expect(log.recent().map((e) => e.target.id)).toEqual(['w4', 'w3', 'w2']);
    expect((db.prepare('select count(*) n from activity').get() as { n: number }).n).toBe(3);
  });

  it('holds no content: a detail is cut to a short label', () => {
    const log = new ActivityLog(db, { now });
    log.add(event({ kind: 'reading-status', detail: 'x'.repeat(500) }));
    expect(log.recent()[0]!.detail).toHaveLength(80);
  });

  it('forgets the events of a record removed for good, and those of a project removed for good', () => {
    const records = new RecordStore(db, { workspaceId: 'ws', deviceId: 'd', synchronized: false });
    const w = records.put('work', { title: 'A' }, { ownerId: 'me' }).meta.id;
    const p = records.put('project', { name: 'P' }, { ownerId: 'me' }).meta.id;
    const log = new ActivityLog(db, { now });
    log.add(event({ target: { kind: 'work', id: w } }));
    log.add(event({ kind: 'idea-added', projectId: p, target: { kind: 'idea', id: 'i1' } }));
    log.add(event({ target: { kind: 'work', id: 'other' } }));
    // Moved to Trash (a tombstone): the events stay.
    records.remove(w);
    expect(log.recent()).toHaveLength(3);
    db.prepare('delete from record where id in (?, ?)').run(w, p);
    expect(log.recent().map((e) => e.target.id)).toEqual(['other']);
  });

  it('writes each sentence from the names as they are when shown', () => {
    const names: ActivityNames = {
      name: (kind, id) => (kind === 'work' && id === 'w1' ? 'Consensus under partition' : kind === 'wiki' && id === 'p1' ? 'Methods' : null),
      project: (id) => (id === 'pr' ? 'Replication study' : null),
    };
    const at = '2026-12-18T09:00:00Z';
    const say = (o: Partial<ActivityRow>) => describeActivity({ id: 'e', at, actorId: 'me', projectId: null, kind: 'imported', target: { kind: 'work', id: 'w1' }, detail: '', ...o }, names);
    expect(say({})).toBe('imported “Consensus under partition”');
    expect(say({ kind: 'added-to-project', projectId: 'pr' })).toBe('added “Consensus under partition” to Replication study');
    expect(say({ kind: 'reading-status', detail: 'Read' })).toBe('marked “Consensus under partition” as Read');
    expect(say({ kind: 'wiki-edited', projectId: 'pr', target: { kind: 'wiki', id: 'p1' } })).toBe('edited the page “Methods” in Replication study');
    // A target or project no longer known is named generically, never by a stale title.
    expect(say({ target: { kind: 'work', id: 'gone' } })).toBe('imported a paper');
    expect(say({ kind: 'added-to-project', projectId: 'gone' })).toBe('added “Consensus under partition” to a project');
  });
});
