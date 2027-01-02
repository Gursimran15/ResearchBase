import type { SecretStore } from '@researchbase/core/service/serverSession';

/** What a folder is asked for; the dialog's title says it (the core's `FolderPurpose`). */
export type FolderPurpose = 'backups' | 'server' | 'server-upgrade' | 'group-create' | 'group-join' | 'group-recover';
const FOLDER_PURPOSES: readonly FolderPurpose[] = ['backups', 'server', 'server-upgrade', 'group-create', 'group-join', 'group-recover'];
import type { DeviceKeyHost } from '@researchbase/core/service/keySignIn';
import { DeviceKeyError, type DeviceKeys } from './deviceKeys';
import type { KeyPort } from '@researchbase/core/folder/group';
import type { WrapPayload } from '@researchbase/core/folder/wrap';
import { FolderKeyError, type FolderKeys } from './folderKeys';
import type { InstallAnswer, InstallRequest } from '@researchbase/core/update/service';
import { UPDATE_REFUSALS, UpdateInstallError, type InstallAsk } from './updateInstall';

/**
 * What the core asks of the main process, which alone reaches the operating system (ADR 0008): keep, give or forget a
 * sign-in, and open a sign-in page in the system browser. The core has no other way to either. Requests and answers
 * travel on the two processes' own channel, never on a window's port, so no page can send or see them.
 */
export type HostRequest =
  | { type: 'host'; id: number; op: 'secret:get' | 'secret:delete'; key: string }
  | { type: 'host'; id: number; op: 'secret:set'; key: string; value: string }
  | { type: 'host'; id: number; op: 'browser:open'; url: string }
  /** The system's dialog for a folder: the path the person chose, or null. */
  | { type: 'host'; id: number; op: 'folder:choose'; purpose?: FolderPurpose }
  /** The sign-in was given up: the question whether to open its page (request `of`) ends as if declined. */
  | { type: 'host'; id: number; op: 'browser:close'; of: number }
  /** This computer's keys for group servers (ADR 0052, `deviceKeys.ts`): the private key never leaves main. */
  | { type: 'host'; id: number; op: 'key:available' | 'key:readable' | 'key:start-again' }
  | { type: 'host'; id: number; op: 'key:public' | 'key:session-get' | 'key:forget'; serverKey: string }
  | { type: 'host'; id: number; op: 'key:commit'; serverKey: string; tag?: string }
  | { type: 'host'; id: number; op: 'key:proof-value'; origin: string; serverKey: string }
  | { type: 'host'; id: number; op: 'key:sign'; origin: string; serverKey: string; proof: string; challenge: string; create: boolean }
  | { type: 'host'; id: number; op: 'key:bind'; serverKey: string; commitment: string; workspaceId: string; memberId: string }
  | { type: 'host'; id: number; op: 'key:value'; serverKey: string; workspaceId: string; memberId: string }
  | { type: 'host'; id: number; op: 'key:session-set'; serverKey: string; session: string | null }
  /** This computer's keys for groups in a shared folder (ADR 0062 §8, `folderKeys.ts`): made, used and forgotten in main. */
  | { type: 'host'; id: number; op: 'fkey:available' }
  | { type: 'host'; id: number; op: 'fkey:make' | 'fkey:forget'; group: string }
  /** `text`: the exact signed text, base64; main signs only this device's own labelled forms. */
  | { type: 'host'; id: number; op: 'fkey:sign'; device: string; text: string }
  /** `wrap`: a wrap's bytes, base64; main gives the keys it holds, never the device's private keys. */
  | { type: 'host'; id: number; op: 'fkey:unwrap'; device: string; wrap: string }
  /** Install a downloaded update (ADR 0064 §9.4): main checks the file again, then starts it, or answers with a guide. */
  | ({ type: 'host'; id: number; op: 'update:install' } & InstallAsk);
/** `code`: a refusal of the keys that the core can say in words (`DeviceKeyError`); nothing else is passed on. */
export type HostAnswer = { type: 'host:answer'; id: number; ok: true; value: string | boolean | null } | { type: 'host:answer'; id: number; ok: false; code?: string };

type Ask = HostRequest extends infer R ? (R extends HostRequest ? Omit<R, 'type' | 'id'> : never) : never;

/** The core's side: asks, and matches each answer to its question. */
export class HostClient {
  private next = 1;
  private readonly open = new Map<number, { resolve: (v: string | boolean | null) => void; reject: (e: Error) => void }>();

  /** This computer's keys for group servers, kept and used by main only. */
  readonly deviceKey: DeviceKeyHost = {
    available: async () => (await this.ask({ op: 'key:available' })) === true,
    readable: async () => (await this.ask({ op: 'key:readable' })) === true,
    startAgain: async () => { await this.ask({ op: 'key:start-again' }); },
    publicKey: async (serverKey) => str(await this.ask({ op: 'key:public', serverKey })),
    proofValue: async (origin, serverKey) => str(await this.ask({ op: 'key:proof-value', origin, serverKey }))!,
    sign: async (o) => {
      const v = str(await this.ask({ op: 'key:sign', ...o }));
      return v === null ? null : (JSON.parse(v) as { publicKey: string; signature: string });
    },
    commit: async (serverKey, tag) => str(await this.ask({ op: 'key:commit', serverKey, ...(tag ? { tag } : {}) }))!,
    bind: async (serverKey, commitment, workspaceId, memberId) => { await this.ask({ op: 'key:bind', serverKey, commitment, workspaceId, memberId }); },
    value: async (serverKey, workspaceId, memberId) => str(await this.ask({ op: 'key:value', serverKey, workspaceId, memberId })),
    lastSession: async (serverKey) => str(await this.ask({ op: 'key:session-get', serverKey })),
    setSession: async (serverKey, session) => { await this.ask({ op: 'key:session-set', serverKey, session }); },
    forget: async (serverKey) => { await this.ask({ op: 'key:forget', serverKey }); },
  };

  /** This computer's keys for groups in a shared folder (`group.ts`'s `KeyPort`), kept and used by main only. */
  readonly folderKeys: KeyPort & { available(): Promise<boolean>; forget(group: string): Promise<void> } = {
    available: async () => (await this.ask({ op: 'fkey:available' })) === true,
    make: async (group) => JSON.parse(str(await this.ask({ op: 'fkey:make', group }))!) as { device: string; keys: { sign: string; box: string } },
    sign: async (device, text) => str(await this.ask({ op: 'fkey:sign', device, text: text.toString('base64') }))!,
    unwrap: async (device, wrap) => {
      const v = str(await this.ask({ op: 'fkey:unwrap', device, wrap: Buffer.from(wrap).toString('base64') }));
      return v === null ? null : (JSON.parse(v) as WrapPayload);
    },
    forget: async (group) => { await this.ask({ op: 'fkey:forget', group }); },
  };

  constructor(private readonly post: (m: HostRequest) => void) {}

  readonly secrets: SecretStore = {
    get: async (key) => {
      const v = await this.ask({ op: 'secret:get', key });
      return typeof v === 'string' ? v : null;
    },
    set: async (key, value) => { await this.ask({ op: 'secret:set', key, value }); },
    delete: async (key) => { await this.ask({ op: 'secret:delete', key }); },
  };

  /**
   * Hands a downloaded update to main. Nothing, when its installer runs and the program ends; a guide, where the person
   * finishes it. A refusal is said in words, and nothing changed.
   */
  async installUpdate(r: InstallRequest): Promise<InstallAnswer> {
    try {
      const v = await this.ask({ op: 'update:install', path: r.path, target: r.target, sha256: r.sha256, size: r.size, version: r.version });
      return typeof v === 'string' ? { guide: v } : undefined;
    } catch (e) {
      const code = (e as { code?: string }).code;
      throw new Error(code && code in UPDATE_REFUSALS ? UPDATE_REFUSALS[code as keyof typeof UPDATE_REFUSALS] : 'The update could not be started. Nothing was installed.');
    }
  }

  /** Where copies of backups go; null when the person closed the dialog. */
  async chooseFolder(purpose: FolderPurpose = 'backups'): Promise<string | null> {
    const v = await this.ask({ op: 'folder:choose', purpose });
    return typeof v === 'string' ? v : null;
  }

  /** True when the page was opened; false when the person declined. */
  async openSignInPage(url: string, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    const of = this.next;
    const asked = this.ask({ op: 'browser:open', url });
    const close = () => { this.ask({ op: 'browser:close', of }).catch(() => undefined); };
    signal?.addEventListener('abort', close, { once: true });
    try {
      return (await asked) === true && !signal?.aborted;
    } finally {
      signal?.removeEventListener('abort', close);
    }
  }

  /** Takes a message from main; false when it is not an answer to this client. */
  take(m: unknown): boolean {
    const a = m as (Partial<HostAnswer> & { code?: string }) | null;
    if (a?.type !== 'host:answer' || typeof a.id !== 'number') return false;
    const q = this.open.get(a.id);
    this.open.delete(a.id);
    if (a.ok) q?.resolve(a.value ?? null);
    else q?.reject(Object.assign(new Error('This computer could not do that.'), a.code ? { code: a.code } : {}));
    return true;
  }

  private ask(q: Ask): Promise<string | boolean | null> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.open.set(id, { resolve, reject });
      this.post({ type: 'host', id, ...q } as HostRequest);
    });
  }
}

/** Questions now before the person, by the request that asked them. */
const asking = new Map<number, AbortController>();

/** The main process's side: does what is asked, or says only that it could not. */
export async function answerHost(
  m: HostRequest,
  host: { secrets: { get(key: string): string | null; set(key: string, value: string): void; delete(key: string): void }; openBrowser: (url: URL, signal: AbortSignal) => Promise<boolean>; chooseFolder: (purpose: FolderPurpose) => Promise<string | null>; log: (text: string) => void; keys?: DeviceKeys; folderKeys?: FolderKeys; installUpdate?: (ask: InstallAsk) => Promise<string | null> },
): Promise<HostAnswer> {
  const done = (value: string | boolean | null): HostAnswer => ({ type: 'host:answer', id: m.id, ok: true, value });
  try {
    switch (m.op) {
      case 'secret:get':
        return done(host.secrets.get(m.key));
      case 'secret:set':
        host.secrets.set(m.key, m.value);
        return done(null);
      case 'secret:delete':
        host.secrets.delete(m.key);
        return done(null);
      case 'folder:choose':
        return done(await host.chooseFolder(FOLDER_PURPOSES.includes(m.purpose as FolderPurpose) ? (m.purpose as FolderPurpose) : 'backups'));
      case 'browser:open': {
        const url = signInPage(m.url);
        if (!url) break;
        const question = new AbortController();
        asking.set(m.id, question);
        try {
          return done(await host.openBrowser(url, question.signal));
        } finally {
          asking.delete(m.id);
        }
      }
      case 'browser:close':
        asking.get(m.of)?.abort();
        return done(null);
      case 'update:install':
        if (!host.installUpdate) throw new UpdateInstallError('not-installed');
        return done(await host.installUpdate({ path: String(m.path), target: m.target, sha256: String(m.sha256), size: Number(m.size), version: String(m.version) }));
    }
    const keys = host.keys;
    if (keys && m.op.startsWith('key:')) {
      switch (m.op) {
        case 'key:available':
          return done(keys.available());
        case 'key:readable':
          return done(keys.readable());
        case 'key:start-again':
          keys.startAgain();
          return done(null);
        case 'key:public':
          return done(keys.publicKey(m.serverKey));
        case 'key:proof-value':
          return done(keys.proofValue(m.origin, m.serverKey));
        case 'key:sign': {
          const s = await keys.sign({ origin: m.origin, serverKey: m.serverKey, proof: m.proof, challenge: m.challenge, create: m.create === true });
          return done(s ? JSON.stringify(s) : null);
        }
        case 'key:commit':
          return done(await keys.commit(m.serverKey, m.tag));
        case 'key:bind':
          keys.bind(m.serverKey, m.commitment, m.workspaceId, m.memberId);
          return done(null);
        case 'key:value':
          return done(keys.value(m.serverKey, m.workspaceId, m.memberId));
        case 'key:session-get':
          return done(keys.lastSession(m.serverKey));
        case 'key:session-set':
          keys.setSession(m.serverKey, m.session);
          return done(null);
        case 'key:forget':
          keys.forget(m.serverKey);
          return done(null);
      }
    }
    const fk = host.folderKeys;
    if (fk && m.op.startsWith('fkey:')) {
      switch (m.op) {
        case 'fkey:available':
          return done(fk.available());
        case 'fkey:make':
          return done(JSON.stringify(fk.make(String(m.group))));
        case 'fkey:forget':
          fk.forget(String(m.group));
          return done(null);
        case 'fkey:sign':
          return done(fk.sign(String(m.device), Buffer.from(String(m.text), 'base64')));
        case 'fkey:unwrap': {
          const payload = fk.unwrap(String(m.device), Buffer.from(String(m.wrap), 'base64'));
          return done(payload ? JSON.stringify(payload) : null);
        }
      }
    }
    host.log('the core asked for something this version does not do');
  } catch (e) {
    if (e instanceof DeviceKeyError || e instanceof FolderKeyError || e instanceof UpdateInstallError) return { type: 'host:answer', id: m.id, ok: false, code: e.code };
    // The name of the failure only: its message could hold an address or a key.
    host.log(`a request of the core failed (${e instanceof Error ? ((e as NodeJS.ErrnoException).code ?? e.name) : 'unknown'})`);
  }
  return { type: 'host:answer', id: m.id, ok: false };
}

/**
 * A page the browser may be sent to: https, or a provider on this very computer (a group server run and tried here).
 * That an http page belongs to a server on this computer is checked by the core alone, which knows the server
 * (`signIn.ts`); here the person sees the host before it opens (review M23-10).
 */
export function signInPage(raw: unknown): URL | null {
  let u: URL;
  try {
    u = new URL(String(raw));
  } catch {
    return null;
  }
  const here = u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  return (u.protocol === 'https:' || here) && !u.username && !u.password && u.href.length <= 8_000 ? u : null;
}

const str = (v: string | boolean | null): string | null => (typeof v === 'string' ? v : null);
