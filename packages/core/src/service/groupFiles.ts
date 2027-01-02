import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { internalOnly, type GroupFileVersion, type GroupFilesView, type GroupShareResult, type GroupUsage, type ShareFileInput } from '@researchbase/domain/groupFiles';
import type { PageTextMap } from '@researchbase/domain/pdftext';
import { isAiMode } from '@researchbase/domain/ai/privacy';
import type { AiPrivacyMode, Id } from '@researchbase/domain/types';
import type { Db } from '../db/sqlite';
import { FileIntegrityError, type FileStore } from '../store/files';
import type { ExtractResult } from '../pdf/extract';
import type { StoredFile } from '../pdf/storedFile';

/**
 * The files of one group on this computer (V02_PLAN increment 5, the desktop's side; ADR 0015). The server decides
 * what may be shared and opened, each time. A file is sent and fetched in parts; what was received before an
 * interruption is not sent again. A fetched file is used only once its whole content has the digest the server listed
 * for it, and is kept in the group's own folder, apart from the personal library's files.
 */

/**
 * Said when listing and fetching files: this client keeps a file shared for internal reading inside ResearchBase. A
 * server lists and serves such a file only to a client that says so, so an older one is not given it (D-235, R7-1-01).
 */
export const READS = '?reading=internal';
export interface FileAnswer {
  status: number;
  /** The answer as JSON, or null when it is none. */
  json: Record<string, unknown> | null;
  bytes: Uint8Array;
}
export interface FileTransport {
  /** Throws what the person is told when the server cannot be reached, is busy, or wants a new sign-in. */
  send(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: { json: unknown } | { bytes: Uint8Array }, signal?: AbortSignal): Promise<FileAnswer>;
}

export class GroupFileError extends Error {
  constructor(readonly code: 'not-understood' | 'refused' | 'damaged' | 'not-here', message: string) {
    super(message);
  }
}

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const UPLOAD = /^[0-9a-f]{32}$/;
/** The server's own limits (files.ts); an answer beyond them is none of its. A hosted server takes a file in one part (ADR 0038). */
const PART_MAX = 95 * 1000 * 1000;
const FILE_MAX = 2 * 1024 * 1024 * 1024;
/** Given to the interface whole, as a PDF of the personal library is: the same limit as there (rpc.ts). */
const OPEN_MAX = 512 * 1024 * 1024;

/** Papers asked about at a time: the server's limit. */
const LISTED_MAX = 200;
/** How long a copy that does not stay waits for the reader to open it, and how many texts are in memory. */
const FOR_NOW_MS = 60_000;
const MAPS_MAX = 4;
/** How long a copy that is here waits for the server to say whether it is still shared. */
const LOOK_MS = 5_000;
const NOT_LISTED = 'This file is not listed for this paper. Look at its files again.';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const line = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, max) : '');
/**
 * A file's name as it is shown and offered when a copy is saved: a name, never a path; without characters that turn the
 * reading direction or cannot be seen, which can make an ending look like another (the two joiners some scripts need
 * stay); and a file listed as a PDF is offered as one (review M25-09).
 */
const nameOf = (v: unknown, kind: unknown): string => {
  const name = line(v, 255).replace(/(?![\u200C\u200D])\p{Cf}/gu, '').replace(/[\\/:*?"<>|]/g, '_').trim() || 'file';
  return kind === 'pdf' && !/\.pdf$/i.test(name) ? `${name.slice(0, 251)}.pdf` : name;
};
const notUnderstood = () => new GroupFileError('not-understood', 'The server’s answer was not understood. Try again; if it stays, tell whoever runs the server.');
const need = (ok: boolean): void => { if (!ok) throw notUnderstood(); };
const count = (v: unknown, max: number): number => { need(Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max); return v as number; };

function readUsage(v: unknown): GroupUsage {
  need(isObject(v));
  const u = v as Record<string, unknown>;
  const n = (x: unknown) => count(x, Number.MAX_SAFE_INTEGER);
  return { usedBytes: n(u.usedBytes), reservedBytes: n(u.reservedBytes), quotaBytes: n(u.quotaBytes), warning: u.warning === true };
}

function readVersion(v: unknown, workId: Id): GroupFileVersion {
  need(isObject(v));
  const x = v as Record<string, unknown>;
  need(ID.test(String(x.id)) && x.workId === workId && SHA256.test(String(x.sha256)) && (x.kind === 'pdf' || x.kind === 'supplement') && Array.isArray(x.grants));
  const size = count(x.size, FILE_MAX);
  const partSize = count(x.partSize, PART_MAX);
  need(size > 0 && partSize > 0 && x.parts === Math.ceil(size / partSize));
  return {
    id: String(x.id), workId, sha256: String(x.sha256), size, partSize, parts: x.parts as number, kind: x.kind as GroupFileVersion['kind'], label: line(x.label, 200),
    fileName: nameOf(x.fileName, x.kind),
    grants: (x.grants as unknown[]).map((g) => {
      need(isObject(g) && ID.test(String(g.id)) && ID.test(String(g.projectId)) && typeof g.canWithdraw === 'boolean');
      const y = g as Record<string, unknown>;
      return { id: String(y.id), projectId: String(y.projectId), approvedBy: line(y.approvedBy, 100), approvedAt: line(y.approvedAt, 40), canWithdraw: y.canWithdraw as boolean, ...(y.reading === 'internal' ? { reading: 'internal' as const } : {}) };
    }),
  };
}

/** A paper's files, and the rules of its projects; a server of an earlier version says none. */
export interface PaperRules { onlineOnly: boolean; aiRule: AiPrivacyMode }
function readPaper(v: Record<string, unknown> | null, workId: Id): { workId: Id; versions: GroupFileVersion[]; rules: PaperRules } {
  need(Array.isArray(v?.versions));
  return { workId, versions: (v!.versions as unknown[]).map((x) => readVersion(x, workId)), rules: { onlineOnly: v!.onlineOnly === true, aiRule: isAiMode(v!.aiRule) ? v!.aiRule : 'disabled' } };
}

export class GroupFiles {
  private readonly closing = new AbortController();
  constructor(private readonly db: Db, private readonly store: FileStore, private readonly transport: FileTransport, private readonly workspaceId: Id,
    /** Whether this member may use a project now: a file shared only with others is not given out (ADR 0011). */
    private readonly usable: (projectId: Id) => boolean = () => true,
    /** Which files stay here after use, and what the server said of a paper's (ADR 0024). */
    private readonly keep: { stays: (workId: Id, kind: GroupFileVersion['kind']) => boolean; told: (papers: readonly { workId: Id; rules: PaperRules }[]) => void } = { stays: () => true, told: () => undefined }) {}

  /** ResearchBase closes, or the group leaves this computer: what is on its way stops. An upload can go on later. */
  stop(): void {
    this.closing.abort();
  }

  private at(rest: string): string {
    return `/v1/workspaces/${encodeURIComponent(this.workspaceId)}${rest}`;
  }

  private async ask(method: 'GET' | 'POST' | 'PUT' | 'DELETE', rest: string, expected: number, body?: { json: unknown } | { bytes: Uint8Array }, signal?: AbortSignal): Promise<FileAnswer> {
    this.closing.signal.throwIfAborted();
    const r = await this.transport.send(method, this.at(rest), body, signal ? AbortSignal.any([signal, this.closing.signal]) : this.closing.signal);
    // Stopped while the answer was on its way: the database may be closed.
    this.closing.signal.throwIfAborted();
    if (r.status !== expected) {
      const code = r.json?.code === 'damaged' ? 'damaged' : 'refused';
      throw new GroupFileError(code, line(r.json?.message, 300) || 'The server refused this. Try again; if it stays, ask whoever runs the server.');
    }
    return r;
  }

  /**
   * The files of a paper this member may open, asked of the server. What is kept here of a file that is no longer
   * listed is deleted: its grant was withdrawn or suspended (D-46).
   */
  async versions(workId: Id): Promise<GroupFilesView> {
    const r = await this.ask('GET', `/works/${encodeURIComponent(workId)}/versions${READS}`, 200);
    const paper = readPaper(r.json, workId);
    // All of the answer is read before any of it is acted on.
    const usage = readUsage(r.json!.usage);
    this.take([paper]);
    return { ...this.last(workId), usage, asked: true };
  }

  private readonly looking = new Map<Id, Promise<unknown>>();
  /**
   * Asked before a file is opened, so one that was withdrawn is not opened from its copy here (review M29-04). Only when
   * the server cannot be reached or answer does what it last said count; a copy here does not wait long for it.
   */
  private async look(workId: Id, signal?: AbortSignal): Promise<void> {
    let asking = this.looking.get(workId);
    if (!asking) {
      asking = this.versions(workId).finally(() => this.looking.delete(workId));
      this.looking.set(workId, asking);
    }
    const said = asking.then(() => undefined, (e) => {
      if (this.closing.signal.aborted || e instanceof GroupFileError) throw e;
    });
    const ends: Promise<void>[] = [said];
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (this.known(workId).some((v) => this.store.has(v.sha256))) ends.push(new Promise((r) => { timer = setTimeout(r, LOOK_MS); }));
    if (signal) ends.push(new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason), { once: true }); }));
    try {
      signal?.throwIfAborted();
      await Promise.race(ends);
    } finally {
      clearTimeout(timer);
      said.catch(() => undefined);
    }
  }

  /** The same of many papers, asked together: what was withdrawn leaves this computer without being looked at (ADR 0024). */
  async refresh(workIds: readonly Id[]): Promise<void> {
    for (let i = 0; i < workIds.length; i += LISTED_MAX) {
      const asked = workIds.slice(i, i + LISTED_MAX);
      const r = await this.ask('POST', `/versions${READS}`, 200, { json: { workIds: asked } });
      need(Array.isArray(r.json?.papers) && r.json.papers.length === asked.length);
      this.take((r.json!.papers as unknown[]).map((p, n) => {
        need(isObject(p) && p.workId === asked[n]);
        return readPaper(p as Record<string, unknown>, asked[n]!);
      }));
    }
  }

  private take(papers: readonly { workId: Id; versions: GroupFileVersion[]; rules: PaperRules }[]): void {
    const before = papers.flatMap((p) => this.kept(p.workId));
    this.keep.told(papers);
    for (const p of papers) this.remember(p.workId, p.versions);
    if (!before.length) return;
    const listed = this.allKnown();
    // Withdrawn, it goes at once. One that only does not stay here goes when the reader has finished with it.
    for (const { sha256 } of before) if (listed.has(sha256)) this.release(sha256); else this.drop(sha256);
  }

  /** The papers whose files were ever listed here. */
  get papers(): Id[] {
    return this.listed().map((x) => x.workId);
  }
  /** Of these papers, the files that should be here and are not. */
  missing(workIds: ReadonlySet<Id>): GroupFileVersion[] {
    return [...workIds].flatMap((id) => this.known(id).filter((v) => this.keep.stays(id, v.kind) && !this.store.has(v.sha256)));
  }
  /** Fetches one to stay here. False when it is not wanted any more. */
  async bringHere(v: GroupFileVersion): Promise<boolean> {
    await this.getOnce(v);
    if (this.keep.stays(v.workId, v.kind)) return true;
    this.release(v.sha256);
    return false;
  }
  /** Files here, and their size. */
  here(): { files: number; bytes: number } {
    const all = new Map(this.listed().flatMap((x) => x.versions.map((v) => [v.sha256, v.size] as const)));
    const here = [...all].filter(([sha]) => this.store.has(sha));
    return { files: here.length, bytes: here.reduce((n, [, size]) => n + size, 0) };
  }
  /** Takes the copies of these papers off this computer; the server has them. */
  letGo(workIds: ReadonlySet<Id>): void {
    const rest = new Set(this.listed().flatMap((x) => (workIds.has(x.workId) ? [] : x.versions.map((v) => v.sha256))));
    for (const id of workIds) for (const v of this.kept(id)) if (!rest.has(v.sha256)) this.drop(v.sha256);
  }

  /** What is known without the server: the files last listed, of which those kept here can be opened. */
  last(workId: Id): GroupFilesView {
    return { versions: this.known(workId).map((v) => ({ ...v, here: this.store.has(v.sha256) })), usage: null, asked: false };
  }

  /** Shares a file of the personal library with a project. `source` is read in parts and never changed. */
  async share(source: { path: string; sha256: string; size: number; fileName: string }, o: ShareFileInput, onPart?: (done: number, of: number) => void, signal?: AbortSignal): Promise<GroupShareResult> {
    // The same file of the same paper is one version. One whose sending was interrupted keeps its name, by which the
    // server knows what it already has.
    const mark = `sending:${o.projectId}:${o.workId}:${source.sha256}`;
    const listed = () => this.known(o.workId).find((v) => v.sha256 === source.sha256)?.id;
    // Asked for when it is not known here: a second version of the same file would leave notes on the first behind.
    const versionId = listed() ?? this.meta(mark) ?? (await this.versions(o.workId), listed()) ?? `ver_${randomBytes(12).toString('hex')}`;
    this.setMeta(mark, versionId);
    const asked = (await this.ask('POST', '/files', 200, {
      json: {
        workId: o.workId, versionId, projectId: o.projectId, sha256: source.sha256, size: source.size, kind: o.kind, label: o.label, fileName: source.fileName, rights: o.rights, confirmed: o.confirmed,
        ...(o.internalReading === true ? { internalReading: true } : {}), ...(o.publicChecked === true ? { publicChecked: true } : {}),
      },
    }, signal)).json!;
    if (asked.status === 'not-shared') {
      need(isObject(asked.outcome) && typeof (asked.outcome as Record<string, unknown>).explanation === 'string');
      const out = asked.outcome as Record<string, unknown>;
      this.setMeta(mark, null);
      return { shared: false, needsConfirmation: out.share === 'needs-confirmation', explanation: line(out.explanation, 500) };
    }
    const published = (said: Record<string, unknown>): GroupShareResult => {
      this.setMeta(mark, null);
      // As the group holds it now (R7-2-02); a server that does not say leaves it unsaid.
      const reading = said.reading === 'internal' ? 'internal' : said.reading === 'normal' ? 'ordinary' : null;
      return { shared: true, versionId, ...(reading ? { reading } : {}) };
    };
    if (asked.status === 'published') return published(asked);
    need(asked.status === 'upload' && UPLOAD.test(String(asked.uploadId)));
    const partSize = count(asked.partSize, PART_MAX);
    need(partSize > 0 && asked.parts === Math.ceil(source.size / partSize));
    const parts = asked.parts as number;
    let next = count(asked.received, parts);
    const upload = `/uploads/${String(asked.uploadId)}`;
    const file = await fs.promises.open(source.path, 'r');
    try {
      // All parts may have arrived before an interruption: the last one, sent again, finishes it.
      next = Math.min(next, parts - 1);
      for (;;) {
        signal?.throwIfAborted();
        const bytes = new Uint8Array(next < parts - 1 ? partSize : source.size - partSize * (parts - 1));
        let have = 0;
        while (have < bytes.length) {
          const { bytesRead } = await file.read(bytes, have, bytes.length - have, next * partSize + have);
          if (bytesRead === 0) throw new GroupFileError('not-here', 'The file on this computer is shorter than it was. Open it again, and it is fetched anew.');
          have += bytesRead;
        }
        const r = (await this.ask('PUT', `${upload}/parts/${next}`, 200, { bytes }, signal)).json;
        if (r?.status === 'published') return published(r);
        need(r?.status === 'received' && r.received === next + 1 && next + 1 < parts);
        next++;
        onPart?.(next, parts);
      }
    } catch (e) {
      // Given up by the person: the room it reserved is given back. After anything else it can go on later; while
      // ResearchBase closes, `ask` sends nothing more.
      if (signal?.aborted) {
        await this.ask('DELETE', upload, 204).then(() => this.setMeta(mark, null), () => undefined);
      }
      throw e;
    } finally {
      await file.close();
    }
  }

  async withdraw(grantId: Id): Promise<void> {
    await this.ask('POST', `/grants/${encodeURIComponent(grantId)}/withdraw`, 204, { json: {} });
  }

  /**
   * The bytes of a listed file: from here, or fetched, verified and kept first. `internalOnly`: every grant this
   * member reads it by is for internal reading, so the window neither prints it nor shows parts of it in print (R7-2-01).
   */
  async open(workId: Id, versionId: Id, onPart?: (done: number, of: number) => void, signal?: AbortSignal): Promise<{ bytes: Uint8Array; fileName: string; internalOnly: boolean }> {
    await this.look(workId, signal);
    const v = this.known(workId).find((x) => x.id === versionId);
    if (!v) throw new GroupFileError('not-here', NOT_LISTED);
    // It is for this use only: given out, it does not stay (ADR 0024).
    const use = this.use(v.sha256);
    try {
      const bytes = await this.whole(v, onPart, signal);
      use.shown = true;
      return { bytes, fileName: v.fileName, internalOnly: internalOnly(v) };
    } finally {
      this.endUse(v.sha256);
    }
  }

  /** Its bytes, whole and verified; its copy is here then. */
  private async whole(v: GroupFileVersion, onPart?: (done: number, of: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
    if (v.size > OPEN_MAX) throw new GroupFileError('not-here', 'This file is larger than ResearchBase can open on this computer. Ask whoever shared it for a smaller copy.');
    if (this.store.has(v.sha256)) {
      try {
        return await this.store.readAsync(v.sha256);
      } catch (e) {
        // The copy here was damaged on the disk; the server has it whole.
        if (!(e instanceof FileIntegrityError)) throw e;
        this.store.discard(v.sha256);
      }
    }
    await this.getOnce(v, onPart, signal);
    return this.store.readAsync(v.sha256);
  }

  /** On its way: the reader asks for a file's text and its bytes at once, and it comes one time for both (review M30-03). */
  private readonly fetching = new Map<Id, { done: Promise<void>; stop: AbortController; waiting: number; told: Set<(done: number, of: number) => void> }>();
  private async getOnce(v: GroupFileVersion, onPart?: (done: number, of: number) => void, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    let f = this.fetching.get(v.id);
    if (!f) {
      const stop = new AbortController();
      const told = new Set<(done: number, of: number) => void>();
      const started = { done: this.bring(v, (done, of) => { for (const tell of told) tell(done, of); }, stop.signal), stop, waiting: 0, told };
      started.done = started.done.finally(() => { if (this.fetching.get(v.id) === started) this.fetching.delete(v.id); });
      started.done.catch(() => undefined);
      this.fetching.set(v.id, f = started);
    }
    if (onPart) f.told.add(onPart);
    f.waiting++;
    let given!: () => void;
    try {
      await (signal ? Promise.race([f.done, new Promise<never>((_, no) => { signal.addEventListener('abort', given = () => no(signal.reason), { once: true }); })]) : f.done);
    } finally {
      if (signal) signal.removeEventListener('abort', given);
      if (onPart) f.told.delete(onPart);
      // Given up by everyone who waited for it.
      if (--f.waiting === 0) {
        f.stop.abort();
        if (this.fetching.get(v.id) === f) this.fetching.delete(v.id);
      }
    }
  }

  /**
   * Files being read now. A copy that does not stay here goes with its last use, never under another one; after its
   * text was read it waits a short time for the reader, who opens it next.
   */
  private readonly uses = new Map<string, { n: number; shown: boolean; waits?: ReturnType<typeof setTimeout> }>();
  private readonly waitMs: number = FOR_NOW_MS;
  private use(sha256: string): { n: number; shown: boolean } {
    const u = this.uses.get(sha256) ?? { n: 0, shown: false };
    clearTimeout(u.waits);
    delete u.waits;
    u.n++;
    this.uses.set(sha256, u);
    return u;
  }
  /** `next`: the reader has still to open it. */
  private endUse(sha256: string, next = false): void {
    const u = this.uses.get(sha256)!;
    if (--u.n > 0) return;
    if (next && !u.shown) {
      u.waits = setTimeout(() => {
        this.uses.delete(sha256);
        try {
          this.release(sha256);
        } catch {
          // Closed meanwhile, or another program holds it: it goes at the next exchange or start (`tidy`).
        }
      }, this.waitMs);
      u.waits.unref();
      return;
    }
    this.uses.delete(sha256);
    this.release(sha256);
  }
  /** Deletes a file that does not stay here for any paper, unless it is being read. */
  private release(sha256: string): void {
    if (!this.closing.signal.aborted && !this.uses.has(sha256) && !this.staying().has(sha256)) this.drop(sha256);
  }

  /**
   * Reads the text of a listed PDF with `read` and keeps it (`textHere`). It is the file's content: kept in the group's own
   * database and deleted with the file. Of a file that does not stay here it is in memory only, and its copy waits for
   * the reader, who opens it next, for a short time.
   */
  async text(workId: Id, versionId: Id, read: (file: StoredFile) => Promise<ExtractResult>, onPart?: (done: number, of: number) => void, signal?: AbortSignal): Promise<PageTextMap> {
    await this.look(workId, signal);
    const here = this.textHere(workId, versionId);
    if (here) return here;
    // Verified, or fetched again when the copy here was damaged.
    const listed = this.known(workId).find((x) => x.id === versionId);
    if (!listed) throw new GroupFileError('not-here', NOT_LISTED);
    this.use(listed.sha256);
    try {
      return await this.readText(listed, read, onPart, signal);
    } finally {
      this.endUse(listed.sha256, !this.keep.stays(workId, listed.kind));
    }
  }

  private async readText(listed: GroupFileVersion, read: (file: StoredFile) => Promise<ExtractResult>, onPart?: (done: number, of: number) => void, signal?: AbortSignal): Promise<PageTextMap> {
    const { workId, id: versionId } = listed;
    await this.whole(listed, onPart, signal);
    const v = this.known(workId).find((x) => x.id === versionId);
    if (v && v.kind !== 'pdf') throw new GroupFileError('not-here', 'Only a PDF can be read here. Save a copy of this file instead.');
    const r = v && (await read({ path: path.resolve(this.store.pathOf(v.sha256)), hash: v.sha256 }));
    this.closing.signal.throwIfAborted();
    signal?.throwIfAborted();
    // Access to it may have ended while it was read.
    if (!v || !this.known(workId).some((x) => x.id === versionId && x.sha256 === v.sha256)) throw new GroupFileError('not-here', 'This file is no longer shared with you. Ask whoever shared it to share it again.');
    if (!r!.ok) throw new GroupFileError('not-here', `The text of this PDF could not be read (${r!.message}), so it cannot be shown with notes. Save a copy of it instead.`);
    const { map } = r!;
    if (!this.keep.stays(workId, v.kind)) {
      this.maps.set(v.sha256, map);
      // Of the few papers read last, so the memory they take is bounded.
      for (const old of [...this.maps.keys()].slice(0, -MAPS_MAX)) this.maps.delete(old);
      return map;
    }
    this.db.prepare('insert or replace into text_map(version_id, file_hash, extractor, page_count, map, created_at) values (?, ?, ?, ?, ?, ?)')
      .run(versionId, v.sha256, `${map.extractor.library}@${map.extractor.version}`, map.pageCount, gzipSync(Buffer.from(JSON.stringify(map), 'utf8')), new Date().toISOString());
    return map;
  }

  /** The text read before, of a file this member may open now. */
  textHere(workId: Id, versionId: Id): PageTextMap | null {
    const v = this.known(workId).find((x) => x.id === versionId);
    const now = v && this.maps.get(v.sha256);
    if (now) return now;
    const row = v && (this.db.prepare('select map from text_map where version_id = ? and file_hash = ?').get(versionId, v.sha256) as { map: Uint8Array } | undefined);
    return row ? (JSON.parse(gunzipSync(row.map).toString('utf8')) as PageTextMap) : null;
  }

  /** Text of files that do not stay here. */
  private readonly maps = new Map<string, PageTextMap>();

  /** A PDF's bytes and what was read from them. */
  private drop(sha256: string): void {
    this.db.prepare('delete from text_map where file_hash = ?').run(sha256);
    this.store.discard(sha256);
  }

  private async bring(v: GroupFileVersion, onPart?: (done: number, of: number) => void, signal?: AbortSignal): Promise<void> {
    const u = this.store.begin();
    try {
      for (let n = 0; n < v.parts; n++) {
        signal?.throwIfAborted();
        const { bytes } = await this.ask('GET', `/versions/${encodeURIComponent(v.id)}/parts/${n}${READS}`, 200, undefined, signal);
        if (bytes.length !== (n < v.parts - 1 ? v.partSize : v.size - v.partSize * (v.parts - 1))) throw notUnderstood();
        u.append(bytes);
        onPart?.(n + 1, v.parts);
      }
      signal?.throwIfAborted();
    } catch (e) {
      u.abort();
      throw e;
    }
    // Stored under the digest of what arrived. Another content than the one listed is never given to anyone.
    const { hash, created } = await this.store.finishAsync(u, { mediaType: v.kind === 'pdf' ? 'application/pdf' : 'application/octet-stream', originalName: v.fileName });
    if (hash !== v.sha256) {
      if (created && !this.allKnown().has(hash)) this.store.discard(hash);
      throw new GroupFileError('damaged', 'What arrived is not the file that was shared. Nothing of it was kept. Try again, or tell the person who runs the server.');
    }
    // Access to it may have ended while it was on its way, or it was withdrawn and the list read again.
    if (!this.known(v.workId).some((x) => x.sha256 === hash)) {
      if (!this.allKnown().has(hash)) this.store.discard(hash);
      throw new GroupFileError('not-here', 'This file is no longer shared with you. Ask whoever shared it to share it again.');
    }
    // Given up in the last moment: nobody is left who would take it away after use.
    if (signal?.aborted) this.release(hash);
  }

  /**
   * Nothing is kept of a paper this member no longer has, nor of a file shared only with projects that `ended`. The
   * bytes go first: interrupted, the list still names what is left to delete.
   */
  tidy(has: (workId: Id) => boolean, ended: ReadonlySet<Id> = new Set()): boolean {
    const before = this.listed();
    const after = before.map((x) => ({
      workId: x.workId,
      versions: !has(x.workId) ? [] : x.versions.flatMap((v) => {
        const grants = v.grants.filter((g) => !ended.has(g.projectId));
        return grants.length || !v.grants.length ? [{ ...v, grants }] : [];
      }),
    }));
    const wanted = new Set(after.flatMap((x) => x.versions.flatMap((v) => (this.keep.stays(x.workId, v.kind) ? [v.sha256] : []))));
    const still = new Set(after.flatMap((x) => x.versions.map((v) => v.sha256)));
    let dropped = false;
    for (const x of before) {
      for (const v of x.versions) {
        // What is being read goes with its last use; what this member no longer has goes now.
        if (wanted.has(v.sha256) || (still.has(v.sha256) && this.uses.has(v.sha256))) continue;
        dropped ||= this.store.has(v.sha256);
        this.drop(v.sha256);
      }
    }
    after.forEach((x, i) => {
      if (JSON.stringify(x.versions) !== JSON.stringify(before[i]!.versions)) this.remember(x.workId, x.versions);
    });
    // A paper this member no longer has here: that its files were asked for is forgotten with them, also for one whose
    // list was empty, so that one that comes back is "not asked yet" until asked again (review R5-5b-01).
    for (const { key } of this.db.prepare("select key from meta where key >= 'asked:' and key < 'asked;'").all() as { key: string }[]) {
      if (!has(key.slice('asked:'.length))) this.setMeta(key, null);
    }
    return dropped;
  }

  // ---------------------------------------------------------------- what was last listed

  /** The files listed for a paper that are shared with a project this member may use now. */
  private known(workId: Id): GroupFileVersion[] {
    return this.kept(workId).filter((v) => !v.grants.length || v.grants.some((g) => this.usable(g.projectId)));
  }
  private kept(workId: Id): GroupFileVersion[] {
    const r = this.meta(`files:${workId}`);
    return r ? (JSON.parse(r) as GroupFileVersion[]) : [];
  }
  private remember(workId: Id, versions: readonly GroupFileVersion[]): void {
    this.setMeta(`files:${workId}`, versions.length ? JSON.stringify(versions) : null);
    // That they were asked for at all, so that "none" is told apart from "not asked yet" (review R5-5-01).
    if (!this.meta(`asked:${workId}`)) this.setMeta(`asked:${workId}`, '1');
  }
  /**
   * For every paper whose files were asked for here: how many were listed (shared with a project this member may use
   * now) and how many of those are here. A paper missing from the map was never asked about. One read for all.
   */
  listedHere(): Map<Id, { listed: number; here: number }> {
    const out = new Map<Id, { listed: number; here: number }>();
    for (const { key } of this.db.prepare("select key from meta where key >= 'asked:' and key < 'asked;'").all() as { key: string }[]) out.set(key.slice('asked:'.length), { listed: 0, here: 0 });
    for (const x of this.listed()) {
      const usable = x.versions.filter((v) => !v.grants.length || v.grants.some((g) => this.usable(g.projectId)));
      out.set(x.workId, { listed: usable.length, here: usable.filter((v) => this.store.has(v.sha256)).length });
    }
    return out;
  }
  private listed(): { workId: Id; versions: GroupFileVersion[] }[] {
    const rows = this.db.prepare("select key, value from meta where key >= 'files:' and key < 'files;'").all() as { key: string; value: string }[];
    return rows.map((r) => ({ workId: r.key.slice('files:'.length), versions: JSON.parse(r.value) as GroupFileVersion[] }));
  }
  /** The digests of files that stay here after use. */
  private staying(): Set<string> {
    return new Set(this.listed().flatMap((x) => x.versions.flatMap((v) => (this.keep.stays(x.workId, v.kind) ? [v.sha256] : []))));
  }
  /** The digests any paper's list names. */
  private allKnown(): Set<string> {
    return new Set(this.listed().flatMap((x) => x.versions.map((v) => v.sha256)));
  }
  private meta(key: string): string | null {
    return (this.db.prepare('select value from meta where key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }
  private setMeta(key: string, value: string | null): void {
    if (value === null) this.db.prepare('delete from meta where key = ?').run(key);
    else this.db.prepare('insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, value);
  }
}
