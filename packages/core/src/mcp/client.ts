import { frame, lineReader } from './frames';
import { isNonce, nonce, PROTOCOL, proof, proves } from './handshake';
import type { ToolName } from './tools';

/** What the connection file says (ADR 0051 §2): the pipe of this run and its token. */
export interface ConnectionInfo { v: number; pipe: string; token: string }

export function readConnection(text: string): ConnectionInfo | null {
  try {
    const v = JSON.parse(text) as Partial<ConnectionInfo>;
    const pipeOk = typeof v.pipe === 'string' && (/^\\\\\.\\pipe\\researchbase-mcp-[0-9a-f]{32}$/.test(v.pipe) || /^\/[^\0]{1,80}\/rb-[0-9a-f]{16}\.sock$/.test(v.pipe));
    return v.v === PROTOCOL && pipeOk && typeof v.token === 'string' && /^[0-9a-f]{64}$/.test(v.token) ? { v: v.v, pipe: v.pipe!, token: v.token } : null;
  } catch {
    return null;
  }
}

export interface ClientIo {
  write(line: string): void;
  close(): void;
}

/**
 * The script's side of the pipe: it proves itself first and sends no call before ResearchBase has proved itself too
 * (ADR 0051 §2). Every failure rejects; the script then answers that ResearchBase is not serving.
 */
export class PipeClient {
  private readonly clientNonce = nonce();
  private state: 'hello' | 'proving' | 'ready' | 'closed' = 'hello';
  private next = 1;
  private readonly waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>();
  readonly ready: Promise<void>;
  private settle!: { ok: () => void; no: (e: Error) => void };
  readonly feed: (chunk: Buffer | string) => void;

  private readonly limits: { handshakeMs: number; callMs: number };
  private handshake: ReturnType<typeof setTimeout> | null;

  /**
   * Without an answer in time the connection is given up, so a program that holds a stale pipe's name and stays silent
   * cannot hold the script (review R4-M7-08): the handshake within 5 seconds, each call within 30.
   */
  constructor(private readonly io: ClientIo, private readonly info: ConnectionInfo, limits: Partial<{ handshakeMs: number; callMs: number }> = {}, private readonly selfKey: string | null = null) {
    this.limits = { handshakeMs: limits.handshakeMs ?? 5_000, callMs: limits.callMs ?? 30_000 };
    this.ready = new Promise((ok, no) => { this.settle = { ok, no }; });
    this.ready.catch(() => {});
    this.feed = lineReader((l) => this.onLine(l), () => this.fail('too long'));
    this.handshake = setTimeout(() => this.fail('no handshake in time'), this.limits.handshakeMs);
  }

  fail(why: string): void {
    if (this.state === 'closed') return;
    this.state = 'closed';
    if (this.handshake) clearTimeout(this.handshake);
    const e = new Error(why);
    this.settle.no(e);
    for (const w of this.waiting.values()) w.no(e);
    this.waiting.clear();
    this.io.close();
  }

  private serverNonce = '';
  private onLine(line: string): void {
    let m: Record<string, unknown>;
    try { m = JSON.parse(line) as Record<string, unknown>; } catch { this.fail('bad message'); return; }
    if (this.state === 'hello') {
      if (m.t !== 'hello' || m.v !== PROTOCOL || !isNonce(m.n)) { this.fail('bad hello'); return; }
      this.serverNonce = m.n;
      this.state = 'proving';
      this.io.write(frame({ t: 'prove', n: this.clientNonce, p: proof(this.info.token, 'client', this.serverNonce, this.clientNonce, this.info.pipe), ...(this.selfKey ? { s: proof(this.selfKey, 'self', this.serverNonce, this.clientNonce, this.info.pipe) } : {}) }));
      return;
    }
    if (this.state === 'proving') {
      if (m.t !== 'proved' || !proves(proof(this.info.token, 'server', this.serverNonce, this.clientNonce, this.info.pipe), m.p)) { this.fail('not ResearchBase'); return; }
      this.state = 'ready';
      if (this.handshake) clearTimeout(this.handshake);
      this.handshake = null;
      this.settle.ok();
      return;
    }
    if (this.state !== 'ready') return;
    const w = typeof m.id === 'number' ? this.waiting.get(m.id) : undefined;
    if (!w) return;
    this.waiting.delete(m.id as number);
    if ('e' in m) w.no(new Error(String(m.e)));
    else w.ok(m.r);
  }

  async call(name: ToolName, args: unknown): Promise<{ text: string; isError: boolean }> {
    await this.ready;
    // A client closed after it was ready answers at once, not never (review R4-M7b-05).
    if (this.state === 'closed') throw new Error('closed');
    const id = this.next++;
    const r = await new Promise<unknown>((ok, no) => {
      const timer = setTimeout(() => this.fail('no answer in time'), this.limits.callMs);
      this.waiting.set(id, { ok: (v) => { clearTimeout(timer); ok(v); }, no: (e) => { clearTimeout(timer); no(e); } });
      try { this.io.write(frame({ id, t: 'call', name, args })); } catch (e) { clearTimeout(timer); this.waiting.delete(id); no(e as Error); }
    });
    const x = r as { text?: unknown; isError?: unknown };
    if (typeof x?.text !== 'string') throw new Error('bad answer');
    return { text: x.text, isError: x.isError === true };
  }
}
