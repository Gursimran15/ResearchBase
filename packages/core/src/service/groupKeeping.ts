import type { GroupDirectory } from '@researchbase/domain/groupLibrary';
import type { SharedScope } from '@researchbase/domain/groupShared';
import { keeping, keepsCopies, keepScopeId, type KeepDefaults, type Keeping, type KeepScope, type KeepSetting } from '@researchbase/domain/groupKeeping';
import type { EffectiveSync } from '@researchbase/domain/sync/scope';
import { strictest } from '@researchbase/domain/ai/privacy';
import type { AiPrivacyMode, Id, SyncRule } from '@researchbase/domain/types';
import type { PaperRules } from './groupFiles';
import type { Db } from '../db/sqlite';

type Place = { projectId: Id; folderId: Id | null };
/** What a removal of words is remembered by: the paper they are about, or the project. */
type About = `paper:${Id}` | `words:${Id}`;

/** What applies now, over one read of the group's places and folders. */
export interface KeepNow {
  rules: Keeping;
  paper(workId: Id): EffectiveSync;
  /** Whether every place of the paper is in a project this member may use now: only then is anything concluded from it. */
  certain(workId: Id): boolean;
  file(workId: Id, kind: 'pdf' | 'supplement'): boolean;
  /** Whether what is said about a paper, or in a project, stays here after use. */
  words(workId: Id | null, projectId: Id): boolean;
  wordsOf(e: EffectiveSync): boolean;
  papers(): Iterable<Id>;
  places(workId: Id): readonly Place[];
}

/**
 * The settings of one group on this computer, and what follows from them (ADR 0024). The settings are in the group's own
 * copy; they are never sent. What was let go of is remembered by identifier, so that it is asked for again once it is wanted.
 */
export class GroupKeeping {
  constructor(private readonly db: Db, private readonly o: { workspaceId: Id; directory: () => GroupDirectory | null; defaults: () => KeepDefaults }) {}

  get rules(): SyncRule[] {
    return this.read<SyncRule[]>('keeping') ?? [];
  }
  /** Null: what is above the scope decides again. */
  set(scope: KeepScope, setting: KeepSetting | null): void {
    const id = keepScopeId(scope);
    const rest = this.rules.filter((r) => r.id !== id);
    this.write('keeping', setting === null ? rest : [...rest, { id, scope, residency: setting }]);
  }

  /**
   * What the server said, with the files of papers, of their projects: whether no computer keeps them, and where a model
   * may read them. Newer than the directory.
   */
  told(papers: readonly { workId: Id; rules: PaperRules }[]): void {
    // Looked up once, before anything is written: after a write the places are read again.
    const places = this.now()?.places;
    const byProject = new Map(this.o.directory()?.projects.map((p) => [p.id, p.aiRule ?? 'disabled'] as const));
    const was = this.read<Id[]>('online') ?? [];
    const online = new Set(was);
    for (const { workId, rules: { onlineOnly, aiRule } } of papers) {
      if (onlineOnly) online.add(workId);
      else online.delete(workId);
      // A row for each paper: one list of all was written again for every paper after every exchange (review M33-03).
      // Only where it is stricter than what the directory says of its projects, which is rare (review M34-03).
      const known = (places?.(workId) ?? []).flatMap((x) => byProject.get(x.projectId) ?? []);
      const stricter = !known.length || strictest([...known, aiRule]) !== strictest(known);
      const said = this.aiTold(workId);
      if (stricter && said !== aiRule) this.write(`ai-told:${workId}`, [aiRule]);
      else if (!stricter && said !== undefined) this.db.prepare('delete from meta where key = ?').run(`ai-told:${workId}`);
    }
    if (online.size !== was.length || was.some((x) => !online.has(x))) this.write('online', [...online]);
  }

  forgetTold(): void {
    if (this.read<Id[]>('online')?.length) this.write('online', []);
    this.db.prepare("delete from meta where key >= 'ai-told' and key < 'ai-told;'").run();
  }
  private aiTold(workId: Id): AiPrivacyMode | undefined {
    return this.read<[AiPrivacyMode]>(`ai-told:${workId}`)?.[0];
  }

  /**
   * Where a model may read a paper: by the strictest rule of its projects this member sees, and of what the server said
   * since (ADR 0026). `project`: the one that decides, when it is known. Not at all where nothing was said.
   */
  ai(workId: Id): { mode: AiPrivacyMode; project: string | null } {
    const directory = this.o.directory();
    const places = this.now()?.places(workId) ?? [];
    const projects = directory?.projects.filter((p) => places.some((x) => x.projectId === p.id)) ?? [];
    if (!projects.length) return { mode: 'disabled', project: null };
    const said = this.aiTold(workId);
    const of = (p: { aiRule?: AiPrivacyMode }) => p.aiRule ?? 'disabled';
    const mode = strictest([...projects.map(of), ...(said ? [said] : [])]);
    return { mode, project: projects.find((p) => of(p) === mode)?.name ?? null };
  }

  private last: { at: number; directory: GroupDirectory; defaults: KeepDefaults; now: KeepNow } | null = null;
  /** Null until the server has said which projects there are: nothing is concluded before. Read again only after something was written. */
  now(): KeepNow | null {
    const directory = this.o.directory();
    if (!directory) return null;
    const { at } = this.db.prepare('select total_changes() at').get() as { at: number };
    const defaults = this.o.defaults();
    if (this.last?.at !== at || this.last.directory !== directory || this.last.defaults !== defaults) this.last = { at, directory, defaults, now: this.look(directory, defaults) };
    return this.last.now;
  }

  private look(d: GroupDirectory, defaults: KeepDefaults): KeepNow {
    const places = new Map<Id, Place[]>();
    for (const m of this.db.prepare(`select json_extract(data, '$.workId') workId, json_extract(data, '$.projectId') projectId, json_extract(data, '$.collectionId') folderId
      from record where type = 'membership' and deleted_at is null`).all() as unknown as (Place & { workId: Id })[]) {
      const list = places.get(m.workId);
      if (list) list.push(m);
      else places.set(m.workId, [m]);
    }
    const folders = this.db.prepare(`select id, json_extract(data, '$.projectId') projectId, json_extract(data, '$.parentId') parentId, json_extract(data, '$.name') name
      from record where type = 'collection' and deleted_at is null`).all() as unknown as { id: Id; projectId: Id; parentId: Id | null; name: string }[];
    const { pdfs, supplements, words, all } = defaults;
    const rules = keeping({ workspaceId: this.o.workspaceId, projects: d.projects, folders, rules: this.rules, all });
    const online = new Set(this.read<Id[]>('online') ?? []);
    const usable = new Set(d.projects.map((p) => p.id));
    const paper = (workId: Id): EffectiveSync => {
      const e = rules.paper(workId, places.get(workId) ?? []);
      return online.has(workId) && keepsCopies(e.residency) ? { ...e, residency: 'online-only', cappedByPolicy: true, because: `${e.because} (limited by a project's online-only policy)` } : e;
    };
    const certain = (workId: Id) => (places.get(workId) ?? []).length > 0 && places.get(workId)!.every((p) => usable.has(p.projectId));
    return {
      rules, paper, certain, places: (workId) => places.get(workId) ?? [],
      // Left alone while a place of the paper is locked, unless no computer may keep it: the server has it (review M30-10, M31-04).
      file: (workId, kind) => (!certain(workId) && !online.has(workId) && !paper(workId).cappedByPolicy) || ((kind === 'pdf' ? pdfs : supplements) && keepsCopies(paper(workId).residency)),
      words: (workId, projectId) => words && keepsCopies((workId === null ? rules.place(projectId) : paper(workId)).residency),
      wordsOf: (e) => words && keepsCopies(e.residency),
      papers: () => places.keys(),
    };
  }

  // ---------------------------------------------------------------- what was let go of

  letGo(of: Iterable<About>): void {
    const was = new Set(this.read<About[]>('let-go') ?? []);
    const { size } = was;
    for (const x of of) was.add(x);
    if (was.size !== size) this.write('let-go', [...was]);
  }
  /** Whether something let go of before is wanted here now. It is then asked for once. */
  wantsBack(now: KeepNow): boolean {
    const was = this.read<About[]>('let-go') ?? [];
    const wanted = (x: About) => {
      const id = x.slice(x.indexOf(':') + 1);
      // Words are remembered by their paper, or their project when they are about none.
      return x.startsWith('paper:') ? now.paper(id).residency !== 'not-synced' : now.rules.known(id) ? now.words(null, id) : now.words(id, '');
    };
    const rest = was.filter((x) => !wanted(x));
    if (rest.length === was.length) return false;
    this.write('let-go', rest);
    return true;
  }
  /** Whether words were let go of. */
  get wordsAway(): boolean {
    return this.away().length > 0;
  }
  /** Whether some of them are in a project this member may use: those of one whose access ended are missed no more. */
  wordsMissing(now: KeepNow): boolean {
    return this.away().some((id) => now.rules.known(id) || now.places(id).some((p) => now.rules.known(p.projectId)));
  }
  private away(): Id[] {
    return (this.read<About[]>('let-go') ?? []).flatMap((x) => (x.startsWith('words:') ? [x.slice('words:'.length)] : []));
  }

  private read<T>(key: string): T | null {
    const r = this.db.prepare('select value from meta where key = ?').get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : null;
  }
  private write(key: string, value: readonly unknown[]): void {
    if (!value.length) this.db.prepare('delete from meta where key = ?').run(key);
    else this.db.prepare('insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, JSON.stringify(value));
  }
}

/** Counts what is being read that does not stay here: it goes when the last place showing it is closed. */
export class InUse {
  private readonly by = new Map<string, { scope: SharedScope; n: number }>();
  private key = (s: SharedScope) => ('workId' in s ? `w:${s.workId}` : `p:${s.projectId}`);
  take(scope: SharedScope): void {
    const was = this.by.get(this.key(scope));
    if (was) was.n++;
    else this.by.set(this.key(scope), { scope, n: 1 });
  }
  giveBack(scope: SharedScope): void {
    const was = this.by.get(this.key(scope));
    if (was && --was.n === 0) this.by.delete(this.key(scope));
  }
  covers(workId: Id | null, projectId: Id): boolean {
    return (workId !== null && this.by.has(`w:${workId}`)) || this.by.has(`p:${projectId}`);
  }
}
