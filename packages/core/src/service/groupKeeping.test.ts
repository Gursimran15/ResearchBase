import path from 'node:path';
import { KEEP_DEFAULTS, type KeepDefaults } from '@researchbase/domain/groupKeeping';
import type { GroupDirectory } from '@researchbase/domain/groupLibrary';
import type { AiPrivacyMode } from '@researchbase/domain/types';
import { migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { openDatabase, type Db } from '../db/sqlite';
import { RecordStore } from '../store/records';
import { tempDir } from '../testing';
import { GroupKeeping, InUse } from './groupKeeping';

let t: ReturnType<typeof tempDir>;
let db: Db;
let records: RecordStore;
let directory: GroupDirectory | null;
let defaults: KeepDefaults;
let keeps: GroupKeeping;

const project = (id: string) => ({ id, name: `Project ${id}`, visibility: 'group' as const, ownerId: 'm-ada', role: 'researcher' as const });
const place = (workId: string, projectId: string) => records.applyRemote('membership', `${workId}-in-${projectId}`, { workId, projectId, collectionId: null }, { ownerId: 'm-ada', deleted: false, serverVersion: 1 });

beforeEach(async () => {
  t = tempDir();
  db = openDatabase(path.join(t.dir, 'w.db'));
  await migrate(db, WORKSPACE_MIGRATIONS);
  records = new RecordStore(db, { workspaceId: 'ws-g', deviceId: 'dev-1', synchronized: true });
  directory = { projects: [project('open')], people: [{ id: 'm-ada', name: 'Ada', role: 'owner' }] };
  defaults = KEEP_DEFAULTS;
  keeps = new GroupKeeping(db, { workspaceId: 'ws-g', directory: () => directory, defaults: () => defaults });
});
afterEach(() => { db.close(); t.cleanup(); });

describe('what this computer keeps of a group', () => {
  it('nothing is concluded for a paper that also lies where this member cannot look now, or lies nowhere', () => {
    place('both', 'open');
    place('both', 'locked');
    place('only', 'open');
    keeps.set({ kind: 'project', projectId: 'open' }, 'online-only');
    const now = keeps.now()!;
    expect([now.certain('only'), now.certain('both'), now.certain('nowhere')]).toEqual([true, false, false]);
    expect([now.file('only', 'pdf'), now.file('both', 'pdf'), now.file('nowhere', 'pdf')]).toEqual([false, true, true]);
  });

  it('a model may read a paper by the strictest of what was said of its projects, and not at all where nothing was said (ADR 0026)', () => {
    const rule = (id: string, aiRule?: AiPrivacyMode) => ({ ...project(id), ...(aiRule ? { aiRule } : {}) });
    const told = (aiRule: AiPrivacyMode) => keeps.told([{ workId: 'paper', rules: { onlineOnly: false, aiRule } }]);
    directory!.projects = [rule('open', 'cloud-allowed'), rule('strict', 'lab-only'), rule('silent')];
    // In no project this member sees.
    expect(keeps.ai('paper')).toEqual({ mode: 'disabled', project: null });
    place('paper', 'elsewhere');
    expect(keeps.ai('paper')).toEqual({ mode: 'disabled', project: null });
    place('paper', 'open');
    expect(keeps.ai('paper')).toEqual({ mode: 'cloud-allowed', project: 'Project open' });
    // Said since with the paper's files: stricter counts at once, and by whom is not known.
    told('local-only');
    expect(keeps.ai('paper')).toEqual({ mode: 'local-only', project: null });
    told('cloud-allowed');
    expect(keeps.ai('paper')).toEqual({ mode: 'cloud-allowed', project: 'Project open' });
    // Filed here into a stricter project since: what was said before is no leave.
    place('paper', 'strict');
    expect(keeps.ai('paper')).toEqual({ mode: 'lab-only', project: 'Project strict' });
    place('paper', 'silent');
    expect(keeps.ai('paper')).toEqual({ mode: 'disabled', project: 'Project silent' });
    directory = null;
    expect(keeps.ai('paper')).toEqual({ mode: 'disabled', project: null });
  });

  it('what was said of one paper is written for that paper alone, and all of it is forgotten together (review M33-03)', () => {
    const written = () => (db.prepare('select total(length(value)) n from meta').get() as { n: number }).n;
    directory!.projects = [{ ...project('open'), aiRule: 'cloud-allowed' }];
    const ids = Array.from({ length: 500 }, (_, i) => `paper-${i}`);
    for (const id of ids) place(id, 'open');
    keeps.told(ids.map((workId) => ({ workId, rules: { onlineOnly: false, aiRule: 'lab-only' as const } })));
    const rows = db.prepare("select length(value) n from meta where key like 'ai-told%'").all() as unknown as { n: number }[];
    expect([rows.length, Math.max(...rows.map((r) => r.n)) < 20]).toEqual([500, true]);
    expect(keeps.ai('paper-7').mode).toBe('lab-only');
    // An earlier version kept one list of all.
    db.prepare("insert into meta(key, value) values ('ai-told', '[]')").run();
    const before = written();
    keeps.forgetTold();
    expect(written()).toBeLessThan(before);
    expect(db.prepare("select key from meta where key like 'ai-told%'").all()).toEqual([]);
    expect(keeps.ai('paper-7').mode).toBe('cloud-allowed');
  });

  it('what the directory says already is not written again for each paper after every exchange (review M34-03)', () => {
    directory!.projects = [{ ...project('open'), aiRule: 'lab-only' }];
    const ids = Array.from({ length: 3_000 }, (_, i) => `paper-${i}`);
    for (const id of ids) place(id, 'open');
    const exchange = (aiRule: AiPrivacyMode, online: readonly string[] = []) => {
      const { n } = db.prepare('select total_changes() n').get() as { n: number };
      for (let i = 0; i < ids.length; i += 200) keeps.told(ids.slice(i, i + 200).map((workId) => ({ workId, rules: { onlineOnly: online.includes(workId), aiRule } })));
      return (db.prepare('select total_changes() n').get() as { n: number }).n - n;
    };
    const from = Date.now();
    expect([exchange('lab-only'), exchange('cloud-allowed')]).toEqual([0, 0]);
    expect(Date.now() - from).toBeLessThan(1_000);
    // Stricter than that, it is one row for each; said again it is none, and no longer said it goes.
    expect([exchange('disabled'), exchange('disabled')]).toEqual([3_000, 0]);
    expect(keeps.ai('paper-9').mode).toBe('disabled');
    expect(exchange('lab-only')).toBe(3_000);
    expect(keeps.ai('paper-9').mode).toBe('lab-only');
    // Which papers no computer keeps is one list, written when it changed.
    expect([exchange('lab-only', ['paper-1', 'paper-2']), exchange('lab-only', ['paper-1', 'paper-2']), exchange('lab-only', ['paper-2'])]).toEqual([1, 0, 1]);
    expect([keeps.now()!.paper('paper-1').residency, keeps.now()!.paper('paper-2').residency].map((r) => r === 'online-only')).toEqual([false, true]);
    keeps.forgetTold();
    expect(keeps.now()!.paper('paper-2').residency).not.toBe('online-only');
  });

  it('PDFs, supplements and words are kept or not each by itself', () => {
    place('only', 'open');
    const of = (over: Partial<KeepDefaults>) => {
      defaults = { ...KEEP_DEFAULTS, ...over };
      const now = keeps.now()!;
      return [now.file('only', 'pdf'), now.file('only', 'supplement'), now.words('only', 'open'), now.words(null, 'open')];
    };
    expect(of({})).toEqual([true, true, true, true]);
    expect(of({ pdfs: false })).toEqual([false, true, true, true]);
    expect(of({ supplements: false })).toEqual([true, false, true, true]);
    expect(of({ words: false })).toEqual([true, true, false, false]);
  });

  it('before the server has named the projects there is no answer', () => {
    directory = null;
    expect(keeps.now()).toBeNull();
  });

  it('what is shown in two places is in use until both are closed', () => {
    const use = new InUse();
    const covers = () => [use.covers('w1', 'p1'), use.covers('w2', 'p1'), use.covers(null, 'p1')];
    use.take({ workId: 'w1' });
    use.take({ workId: 'w1' });
    use.giveBack({ workId: 'w1' });
    expect(covers()).toEqual([true, false, false]);
    use.giveBack({ workId: 'w1' });
    use.giveBack({ workId: 'w1' });
    expect(covers()).toEqual([false, false, false]);
    use.take({ projectId: 'p1' });
    expect(covers()).toEqual([true, true, true]);
  });
});
