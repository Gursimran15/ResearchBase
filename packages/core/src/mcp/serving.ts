import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { listenOnPipe, type PipeListener } from '../net/pipe';
import { newToken, PROTOCOL } from './handshake';
import { ServeSession, type ServeHost } from './serve';

/**
 * Serving the library while ResearchBase runs (ADR 0051 §2): a new pipe name and token at each start, written to one
 * file beside the vault that the extension reads; the file is removed before anything listens, at stop and at quit.
 */
export const CONNECTION_FILE = 'mcp-connection.json';
export const MOST_CONNECTIONS = 4;
export const IDLE_MS = 10 * 60_000;

/** The longest path of a Unix socket that every system takes (macOS: 104 bytes with the closing zero; review R4-M7-10). */
export const MOST_SOCKET_PATH = 103;
export const TOO_DEEP = 'The data folder of ResearchBase lies too deep for this system to serve the library from it. Keep the data folder in a shorter place.';

/** A new name at each start: a named pipe on Windows; elsewhere a short socket name in a folder of this user's own. */
export function pipeName(platform: NodeJS.Platform, folder: string): string {
  if (platform === 'win32') return `\\\\.\\pipe\\researchbase-mcp-${randomBytes(16).toString('hex')}`;
  const socket = path.posix.join(folder.replace(/\\/g, '/'), `rb-${randomBytes(8).toString('hex')}.sock`);
  if (Buffer.byteLength(socket) > MOST_SOCKET_PATH) throw new Error(TOO_DEEP);
  return socket;
}

export interface Serving {
  readonly pipe: string;
  stop(): Promise<void>;
  connections(): number;
}

/** Writes the file whole or not at all, readable by this user only. */
function writePrivate(file: string, text: string): void {
  const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, text, { mode: 0o600 });
  fs.renameSync(temp, file);
}

/** Removes the connection file of an earlier run; called at every start before anything listens. */
export function forgetConnection(root: string): void {
  fs.rmSync(path.join(root, CONNECTION_FILE), { force: true });
}

export async function startServing(o: { root: string; host: () => ServeHost | null; failed?: () => void; platform?: NodeJS.Platform; selfKey?: string }): Promise<Serving> {
  const platform = o.platform ?? process.platform;
  forgetConnection(o.root);
  const sockets = path.join(o.root, 'mcp');
  if (platform !== 'win32') {
    fs.mkdirSync(sockets, { recursive: true, mode: 0o700 });
    fs.chmodSync(sockets, 0o700);
  }
  const token = newToken();
  const times: number[] = [];
  // ResearchBase's own tests that are connected now: not counted as applications' connections.
  let ownTests = 0;
  const self = o.selfKey ? { key: o.selfKey, open: (on: boolean) => { ownTests += on ? 1 : -1; } } : null;
  let listener: PipeListener | null = null;
  let pipe = '';
  for (let i = 0; i < 5 && !listener; i++) {
    pipe = pipeName(platform, sockets); // throws TOO_DEEP before anything listens
    // A name already in use belongs to someone else: never joined, another is taken.
    listener = await listenOnPipe(pipe, (socket) => {
      const session = new ServeSession({ write: (l) => { socket.write(l); }, close: () => socket.destroy() }, token, pipe, o.host, Date.now, o.failed, times, self);
      socket.setTimeout(IDLE_MS, () => session.end());
      socket.on('data', session.feed);
      socket.on('error', () => session.end());
      socket.on('close', () => session.end());
    }, MOST_CONNECTIONS).catch(() => null);
  }
  if (!listener) throw new Error('No pipe could be opened for serving.');
  writePrivate(path.join(o.root, CONNECTION_FILE), JSON.stringify({ v: PROTOCOL, pipe, token }));
  const l = listener;
  return {
    pipe,
    connections: () => Math.max(0, l.connections() - ownTests),
    stop: async () => {
      forgetConnection(o.root);
      await l.close();
      if (platform !== 'win32') fs.rmSync(pipe, { force: true });
    },
  };
}
