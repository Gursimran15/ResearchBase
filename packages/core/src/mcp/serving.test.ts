import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { listenOnPipe } from '../net/pipe';
import { PipeClient, readConnection } from './client';
import { newToken } from './handshake';
import { CALLS_A_MINUTE, type ServeHost } from './serve';
import { CONNECTION_FILE, MOST_CONNECTIONS, startServing, type Serving } from './serving';

// ADR 0051 §2 over a real pipe of this computer (T21 to T25). Synthetic papers only.
const host: ServeHost = {
  mode: () => 'cloud-allowed', papers: () => [{ id: 'a', title: 'A synthetic paper', authors: ['Ada Example'], year: 2020, venue: 'Tests' }],
  why: () => ({ served: true, parts: ['details', 'abstract', 'text'], lines: [], refusal: null, action: null, grants: [] }), resolve: (id) => (id === 'a' ? id : null), text: () => null,
  pageAllowed: () => true, projects: () => [], notes: () => [], nothingShared: () => null, record: () => {},
};
let root = '';
const running: Serving[] = [];
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-mcp-')); });
afterEach(async () => { for (const s of running.splice(0)) await s.stop(); fs.rmSync(root, { recursive: true, force: true }); });
const serve = async (h: () => ServeHost | null = () => host, failed?: () => void) => { const s = await startServing({ root, host: h, ...(failed ? { failed } : {}) }); running.push(s); return s; };
const join = (info = readConnection(fs.readFileSync(path.join(root, CONNECTION_FILE), 'utf8'))!) => {
  const socket = net.connect(info.pipe);
  const client = new PipeClient({ write: (l) => { socket.write(l); }, close: () => socket.destroy() }, info);
  socket.on('data', client.feed);
  socket.on('error', () => client.fail('pipe'));
  socket.on('close', () => client.fail('closed'));
  return { client, socket };
};

describe('serving over a pipe', () => {
  it('T21: the file names this run’s pipe and token, is replaced at each start, and is gone at stop', async () => {
    fs.writeFileSync(path.join(root, CONNECTION_FILE), '{"v":1,"pipe":"stale","token":"stale"}');
    const first = await serve();
    const a = readConnection(fs.readFileSync(path.join(root, CONNECTION_FILE), 'utf8'))!;
    expect(a.pipe).toBe(first.pipe);
    expect(fs.readdirSync(root).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    const { client } = join();
    expect(await client.call('get_paper', { id: 'a' })).toMatchObject({ isError: false, text: expect.stringContaining('A synthetic paper') });
    await first.stop();
    running.length = 0;
    expect(fs.existsSync(path.join(root, CONNECTION_FILE))).toBe(false);
    const second = await serve();
    const b = readConnection(fs.readFileSync(path.join(root, CONNECTION_FILE), 'utf8'))!;
    expect([b.pipe === a.pipe, b.token === a.token]).toEqual([false, false]);
    expect(second.pipe).toBe(b.pipe);
    // The old token does not open the new pipe.
    const stale = join({ ...b, token: a.token });
    await expect(stale.client.ready).rejects.toThrow();
  });

  it('T22: a token from elsewhere is refused and counted; nothing is answered', async () => {
    const failed = vi.fn();
    await serve(undefined, failed);
    const info = readConnection(fs.readFileSync(path.join(root, CONNECTION_FILE), 'utf8'))!;
    const { client } = join({ ...info, token: newToken() });
    await expect(client.ready).rejects.toThrow();
    await expect(client.call('get_paper', { id: 'a' })).rejects.toThrow();
    await vi.waitFor(() => expect(failed).toHaveBeenCalled());
  });

  it('T23: a name in use is never joined', async () => {
    const s = await serve();
    await expect(listenOnPipe(s.pipe, () => {}, 1)).rejects.toThrow();
  });

  it('T24: no more than four connections at once; the fifth is closed before anything is read', async () => {
    await serve();
    const four = Array.from({ length: MOST_CONNECTIONS }, () => join());
    await Promise.all(four.map((c) => c.client.ready));
    const fifth = join();
    await expect(fifth.client.ready).rejects.toThrow();
  });

  it('T25: connecting again does not reset the calls of a minute', async () => {
    await serve();
    const one = join();
    for (let i = 0; i < CALLS_A_MINUTE; i++) await one.client.call('list_projects', {});
    one.socket.destroy();
    const two = join();
    expect(await two.client.call('list_projects', {})).toEqual({ text: 'Too many calls; wait a minute.', isError: true });
  });

  it('serving off in the core: every call says so', async () => {
    await serve(() => null);
    const { client } = join();
    expect(await client.call('get_paper', { id: 'a' })).toMatchObject({ isError: true, text: expect.stringMatching(/not serving/) });
  });
});
