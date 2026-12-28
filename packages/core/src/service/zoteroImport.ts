import { isBelow } from '@researchbase/domain/biblio/zoteroFiles';
import type { ZoteroAllowed, ZoteroApplyOptions, ZoteroApplyResult, ZoteroDecision, ZoteroProgress } from '@researchbase/domain/biblio/zoteroView';
import type { Id, IsoDate } from '@researchbase/domain/types';
import type { FileStore } from '../store/files';
import type { FetchedPlan } from './zotero';
import { copyNamed, hashNamed, notCopied, type Named, type NotCopied } from './zoteroFiles';
import type { ZoteroReports } from './zoteroReports';
import { addCounts, firstLines, NO_COUNTS, ZoteroRun, type Step, type StoredFile, type ZoteroStore } from './zoteroRun';

/**
 * Runs an import in parts (ADR 0042): some items' files are copied while the library stays usable, then those items are
 * written in one change, together with their lines of the report. A part is there whole or not at all, so an import that
 * was stopped, or ended with the program, goes on where it was when it is started again.
 */
const ITEMS = 25;
const ITEMS_WITHOUT_FILES = 200;
const BYTES = 100 * 1024 * 1024;

export interface ImportHost {
  files: FileStore;
  reports: ZoteroReports;
  change<T>(fn: () => T): T;
  /** The records as they are now; asked again for each part. */
  store(): ZoteroStore;
  /** Whether any version, also of a paper in Trash, has this file. */
  used(hash: string): boolean;
  /** Named before their papers are written: should the program end in between, the next start removes them. */
  copied(hashes: readonly string[]): void;
  read(versionIds: readonly Id[]): void;
  now(): IsoDate;
  closed(): boolean;
  log(e: unknown): void;
}

const isFull = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOSPC';
const words = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Papers here that have the very file of an attachment, by its key. Only files of the same size are read. */
export async function filesAlreadyHere(f: FetchedPlan, allowed: ZoteroAllowed, bySize: ReadonlyMap<number, ReadonlyMap<string, readonly Id[]>>): Promise<Map<string, readonly Id[]>> {
  const out = new Map<string, readonly Id[]>();
  for (const it of f.plan.items) {
    if (it.kind !== 'new' && it.kind !== 'candidate') continue;
    for (const a of f.plan.attachments.get(it.itemKey) ?? []) {
      const { path } = a;
      const same = a.state === 'there' && a.size !== null ? bySize.get(a.size) : undefined;
      if (!same || !path) continue;
      const folder = a.kind === 'stored' ? (allowed.stored ? f.plan.folders.stored?.path : undefined) : allowed.linked.find((x) => isBelow(path, x));
      if (!folder) continue;
      const hash = await hashNamed({ path, folder, stored: a.kind === 'stored', pdf: a.isPdf });
      const papers = hash ? same.get(hash) : undefined;
      if (papers) out.set(a.key, papers);
    }
  }
  return out;
}

export class ZoteroImport {
  progress: ZoteroProgress;
  private stopped: string | null = null;

  constructor(private readonly host: ImportHost, private readonly f: FetchedPlan, readonly reportId: Id) {
    this.progress = { done: 0, total: f.plan.items.length, files: 0, title: '', stopping: false };
  }

  stop(): void {
    this.progress = { ...this.progress, stopping: true };
    this.stopped ??= 'You stopped the import. Import again to go on where it ended.';
  }

  /** Refuses decisions that do not fit the plan, before anything is written. */
  check(decisions: readonly ZoteroDecision[], opts: ZoteroApplyOptions): void { new ZoteroRun(this.f, decisions, opts, this.host.store()); }

  async run(decisions: readonly ZoteroDecision[], opts: ZoteroApplyOptions): Promise<ZoteroApplyResult> {
    const { host, f, reportId } = this;
    const run = new ZoteroRun(f, decisions, opts, host.store());
    const { items } = f.plan;
    host.change(() => host.reports.begin(reportId, {
      library: { id: f.library.path, name: f.library.name }, startedAt: host.now(), finishedAt: null, state: 'running', entries: f.view.entries, asked: f.asked, notes: [],
    }, firstLines(f)));
    const counts = { ...NO_COUNTS };
    const most = opts.files ? ITEMS : ITEMS_WITHOUT_FILES;
    const taken = (steps: readonly Step[]) => {
      for (const s of steps) addCounts(counts, s.counts);
      host.read(steps.flatMap((s) => s.read));
    };
    for (let at = 0; at < items.length && !this.stopped;) {
      const got = new Map<string, StoredFile | NotCopied>();
      const from = at;
      const store = host.store();
      for (let bytes = 0; at < items.length && at - from < most && bytes < BYTES && !this.stopped && !host.closed(); at++) {
        const it = items[at]!;
        for (const { file, folder } of run.wantedFiles(it, store)) {
          this.progress = { ...this.progress, title: 'record' in it ? it.record.title : '', done: at };
          const c = await this.copy({ path: file.path!, folder, stored: file.kind === 'stored', pdf: file.isPdf }, file.name);
          got.set(file.key, c);
          if ('ok' in c) continue;
          host.copied([...got.values()].flatMap((g) => ('ok' in g ? [] : [g.hash])));
          bytes += c.size;
          this.progress = { ...this.progress, files: this.progress.files + 1 };
        }
      }
      if (host.closed()) break;
      const part = items.slice(from, at);
      const write = (some: typeof part) => host.change(() => {
        const s = host.store();
        const steps = some.map((it) => run.apply(it, s, got));
        host.reports.change(reportId, steps.flatMap((x) => x.lines));
        return steps;
      });
      try {
        taken(write(part));
      } catch (e) {
        host.log(e);
        // One that cannot be written does not keep the others out.
        for (const it of part) {
          try { taken(write([it])); } catch (one) {
            if (isFull(one)) { this.full(); break; }
            const failed = run.fail(it, `It could not be written here: ${words(one)}`);
            addCounts(counts, failed.counts);
            host.change(() => host.reports.change(reportId, failed.lines));
          }
        }
      }
      for (const g of got.values()) if (!('ok' in g) && !host.used(g.hash)) try { host.files.discard(g.hash); } catch (e) { host.log(e); }
      if (got.size) host.copied([]);
      this.progress = { ...this.progress, done: at };
      await new Promise<void>((ok) => { setImmediate(ok); });
      if (host.closed()) break;
    }
    if (host.closed()) return { ...counts, reportId, stopped: true };
    const { stopped } = this;
    const notes = stopped ? [stopped] : [];
    host.change(() => {
      if (!stopped) {
        const last = run.finish(host.store());
        addCounts(counts, last.counts);
        host.reports.change(reportId, last.lines);
      }
      if (counts.removed) notes.push(counts.removed === 1 ? '1 paper is no longer in Zotero. It stays here, marked so.' : `${counts.removed} papers are no longer in Zotero. They stay here, marked so.`);
      if (f.view.others.length) notes.push(`Not part of this import: ${f.view.others.join(', ')}. Each library of Zotero is imported by itself.`);
      host.reports.end(reportId, stopped ? 'stopped' : 'done', host.now(), [...notes, ...f.warnings]);
    });
    return { ...counts, reportId, ...(stopped ? { stopped: true as const } : {}) };
  }

  private full(): void { this.stopped = 'The disk is full. Make room, then import again to go on where it ended.'; }

  private async copy(file: Named, name: string): Promise<StoredFile | NotCopied> {
    if (this.stopped) return notCopied('unreadable', 'The import was stopped before it was copied. Import again.');
    try {
      const c = await copyNamed(file, () => this.host.files.begin());
      if (!c.ok) return c;
      const { hash, size } = await this.host.files.finishAsync(c.upload, { mediaType: file.pdf ? 'application/pdf' : 'application/octet-stream', originalName: name });
      return { hash, size };
    } catch (e) {
      if (isFull(e)) this.full();
      else this.host.log(e);
      return notCopied('unreadable', isFull(e) ? 'The disk is full.' : 'The file could not be stored here. Import again.');
    }
  }
}
