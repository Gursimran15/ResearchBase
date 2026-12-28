/**
 * How the core asks for text extraction. In the desktop application the work
 * runs in the separate extractor process (ADR 0008); tests and tools may run it
 * in-process. The core never parses an untrusted PDF on its own thread.
 */
import { EXTRACT_LIMITS } from '@researchbase/domain/pdfjsOptions';
import type { ExtractResult } from './extract';
import type { StoredFile } from './storedFile';

export interface Extractor {
  /** Reads the text of a stored PDF; the extractor reads the file itself and checks its hash. */
  extract(file: StoredFile): Promise<ExtractResult>;
  close(): void;
}

/** Messages on the port between the core and the extractor process. */
export type ExtractorRequest = { type: 'extract'; id: number; file: StoredFile };
export type ExtractorReply = { type: 'result'; id: number; result: ExtractResult };

/** What the core asks of whoever owns the extractor process (main). */
export type SupervisorRequest = { type: 'extractor:start' } | { type: 'extractor:stop'; reason: 'timeout' | 'idle' };
export type SupervisorEvent = { type: 'extractor:port' } | { type: 'extractor:exit'; code: number | null };

interface PortLike {
  postMessage(msg: unknown): void;
  on(ev: 'message', fn: (e: { data: unknown }) => void): void;
  start(): void;
  close(): void;
}

/**
 * The core side of the extractor process: one job at a time, a hard time limit
 * that stops the process, and an idle stop so the process does not hold memory.
 */
export class ProcessExtractor implements Extractor {
  private port: PortLike | null = null;
  private waitingForPort: ((p: PortLike | null) => void)[] = [];
  private current: { id: number; resolve: (r: ExtractResult) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private queue: (() => void)[] = [];
  private nextId = 1;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Exits still to come from processes this side asked main to stop; they must not fail a later job. */
  private stopping = 0;

  constructor(
    private readonly supervisor: (req: SupervisorRequest) => void,
    private readonly opts: { killAfterMs?: number; idleMs?: number } = {},
  ) {}

  /** Main delivered a new port to a freshly started extractor. */
  attach(port: PortLike): void {
    this.port = port;
    port.on('message', (e) => this.onReply(e.data));
    port.start();
    for (const w of this.waitingForPort.splice(0)) w(port);
  }

  /** The extractor process ended (crash, memory limit, kill or idle stop). */
  exited(code: number | null): void {
    if (this.stopping > 0) {
      this.stopping--;
      return;
    }
    this.port?.close();
    this.port = null;
    if (this.waitingForPort.length) {
      // It ended before it was ready: the job waiting for it reports that it could not be started.
      for (const w of this.waitingForPort.splice(0)) w(null);
      return;
    }
    if (this.current) {
      const c = this.current;
      this.current = null;
      clearTimeout(c.timer);
      c.resolve({ ok: false, code: 'failed', message: code === null ? 'The PDF reader stopped while reading the file.' : `The PDF reader stopped while reading the file (exit code ${code}); the file may be damaged or too complex.` });
      this.next();
    }
  }

  extract(file: StoredFile): Promise<ExtractResult> {
    return new Promise((resolve) => {
      const run = () => void this.run(file, resolve);
      if (this.current) this.queue.push(run);
      else run();
    });
  }

  private async run(file: StoredFile, resolve: (r: ExtractResult) => void): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const id = this.nextId++;
    const timer = setTimeout(() => {
      if (this.current?.id !== id) return;
      this.current = null;
      resolve({ ok: false, code: 'failed', message: `Reading the PDF took longer than ${Math.round((this.opts.killAfterMs ?? EXTRACT_LIMITS.killAfterMs) / 1000)} s and was stopped.` });
      this.stop('timeout');
      this.next();
    }, this.opts.killAfterMs ?? EXTRACT_LIMITS.killAfterMs);
    this.current = { id, resolve, timer };
    const port = this.port ?? (await this.requestPort());
    if (this.current?.id !== id) return;
    if (!port) {
      this.current = null;
      clearTimeout(timer);
      resolve({ ok: false, code: 'failed', message: 'The PDF reader could not be started.' });
      this.next();
      return;
    }
    port.postMessage({ type: 'extract', id, file: { path: file.path, hash: file.hash } } satisfies ExtractorRequest);
  }

  private requestPort(): Promise<PortLike | null> {
    return new Promise((res) => {
      this.waitingForPort.push(res);
      if (this.waitingForPort.length === 1) this.supervisor({ type: 'extractor:start' });
    });
  }

  private onReply(data: unknown): void {
    const m = data as ExtractorReply;
    if (m?.type !== 'result' || !this.current || m.id !== this.current.id) return;
    const c = this.current;
    this.current = null;
    clearTimeout(c.timer);
    c.resolve(m.result);
    this.next();
  }

  private next(): void {
    const n = this.queue.shift();
    if (n) {
      n();
      return;
    }
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.current && this.port) this.stop('idle');
    }, this.opts.idleMs ?? 60_000);
    (this.idleTimer as { unref?: () => void }).unref?.();
  }

  /** Asks main to stop the process; the next job gets a new one. */
  private stop(reason: 'timeout' | 'idle'): void {
    if (this.port) {
      this.port.close();
      this.port = null;
      this.stopping++;
    }
    this.supervisor({ type: 'extractor:stop', reason });
  }

  close(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.port?.close();
    this.port = null;
  }
}
