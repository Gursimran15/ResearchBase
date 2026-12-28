import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { Gateway, GatewayDeniedError, type GatewayLogEntry } from './gateway';
import { listenOnLoopback } from './loopback';
import { isPublic, publicFetch, publicName } from './publicFetch';
import { openCopyRoute } from '../adapters/openCopy';

// The connection for PDFs (REQ-LIB-07, TC-GRF-05). Nothing here goes to the internet: names are resolved by the test.
let server: http.Server;
let port: number;
let seen: http.IncomingHttpHeaders[];
beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push(req.headers);
    if (req.url === '/odd') return void res.writeHead(999).end('x');
    if (req.url === '/none') return void res.writeHead(204).end();
    res.writeHead(200, { 'content-type': 'application/pdf', 'x-two': ['a', 'b'] }).end('%PDF-1.7 body');
  });
  await listenOnLoopback(server);
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => { seen = []; });

const resolve = (...addresses: string[]) => ((_h: string, o: dns.LookupAllOptions, done: (e: Error | null, a: dns.LookupAddress[]) => void) => {
  expect(o.all).toBe(true);
  done(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
}) as unknown as typeof dns.lookup;
/** Over http, so that a server of the test can answer; everything else is as in the application. */
const by = (names: typeof dns.lookup, may = isPublic) => publicFetch({ request: http.request as never, resolve: names, may });
const init = (signal = new AbortController().signal) => ({ method: 'GET', headers: { accept: 'application/pdf' }, redirect: 'manual' as const, signal });

describe('the connection to the internet only', () => {
  it('knows which addresses are public', () => {
    for (const a of ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.0.1', '192.0.1.1', '2606:4700::1111', '2a00:1450::1']) expect(isPublic(a), a).toBe(true);
    for (const a of [
      '127.0.0.1', '127.9.9.9', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.1', '203.0.113.9',
      '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '::127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001::1', '2001:db8::1', 'fe80::1%eth0', 'nonsense', '',
    ]) expect(isPublic(a), a).toBe(false);
  });

  it('knows which names can be on the internet', () => {
    for (const h of ['repo.example.org', 'Example.ORG.', 'local.example.org']) expect(publicName(h), h).toBe(true);
    for (const h of ['localhost', 'localhost.', 'a.localhost', 'printer.local', 'Printer.LOCAL.', 'nas', 'x.lan', 'a.internal', 'b.home.arpa', '127.0.0.1', '8.8.8.8', '[::1]', '']) expect(publicName(h), h).toBe(false);
  });

  it('refuses a name that stands for an address inside, in the connection itself, and sends nothing', async () => {
    for (const a of [['127.0.0.1'], ['192.168.1.1'], ['::1'], ['8.8.8.8', '127.0.0.1'], []]) await expect(by(resolve(...a))(`http://repo.example.org:${port}/x.pdf`, init()), a.join()).rejects.toThrow(/on this computer or in its network/);
    const asked = vi.fn();
    for (const h of ['127.0.0.1', '[::1]', 'localhost', 'nas', '2130706433', '0x7f.1']) await expect(by(asked as never)(`http://${h}:${port}/x.pdf`, init()), h).rejects.toThrow(/on this computer or in its network/);
    expect(asked).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it('gives the answer as a fetch does, asks for it as it is, and can be stopped', async () => {
    const go = by(resolve('127.0.0.1'), () => true);
    const r = await go(`http://repo.example.org:${port}/x.pdf`, init());
    expect([r.status, r.headers.get('content-type'), r.headers.get('x-two'), await r.text()]).toEqual([200, 'application/pdf', 'a, b', '%PDF-1.7 body']);
    expect(seen[0]).toMatchObject({ host: `repo.example.org:${port}`, accept: 'application/pdf', 'accept-encoding': 'identity' });
    expect(Object.keys(seen[0]!).sort()).toEqual(['accept', 'accept-encoding', 'connection', 'host']);
    expect((await go(`http://repo.example.org:${port}/none`, init())).status).toBe(204);
    await expect(go(`http://repo.example.org:${port}/odd`, init())).rejects.toThrow();
    await expect(go(`http://repo.example.org:${port}/x.pdf`, init(AbortSignal.abort()))).rejects.toThrow();
    const failing = ((_h: string, _o: unknown, done: (e: Error) => void) => done(new Error('ENOTFOUND'))) as never;
    await expect(by(failing)(`http://repo.example.org:${port}/x.pdf`, init())).rejects.toThrow('ENOTFOUND');
  });

  it('a gateway says why, and logs the host alone', async () => {
    const log: GatewayLogEntry[] = [];
    const url = 'https://repo.example.org/secret/x.pdf?token=1';
    const g = new Gateway({ routes: { 'open-copy': openCopyRoute(url) }, fetch: publicFetch({ request: https.request, resolve: resolve('10.0.0.1'), may: isPublic }), policy: () => ({ routes: new Set(['open-copy'] as const) }), personalPolicy: () => ({ routes: new Set() }), offline: () => false, log: (e) => log.push(e) });
    const asked = g.request({ route: 'open-copy', url, contexts: ['reader'] });
    await expect(asked).rejects.toThrow(GatewayDeniedError);
    await expect(asked).rejects.toThrow(/on this computer or in its network/);
    expect(log).toMatchObject([{ host: 'repo.example.org', outcome: 'denied', bytesSent: 0 }]);
    expect(JSON.stringify(log)).not.toMatch(/secret|token/);
  });
});
