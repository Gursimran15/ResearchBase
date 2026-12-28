import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { listenOnLoopback } from './loopback';

/** A server whose system hands out these ports first, as far as it can tell. */
function handing(...ports: number[]): http.Server {
  const server = http.createServer((_q, res) => { res.end('ok'); });
  const real = server.address.bind(server);
  server.address = () => {
    const a = real() as AddressInfo | null;
    const port = a && ports.shift();
    return port ? { ...a, port } : a;
  };
  return server;
}

describe('a port for the browser to come back to', () => {
  it('passes over ports a browser refuses, and answers on the one it returns', async () => {
    const server = handing(6667, 10080, 6000);
    const port = await listenOnLoopback(server);
    try {
      expect([6667, 10080, 6000]).not.toContain(port);
      expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe('ok');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('names only ports that are refused before anything is sent', async () => {
    for (const port of [1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]) {
      const e = await fetch(`http://127.0.0.1:${port}`).then(() => null, (x: Error) => x);
      expect(String((e?.cause as Error | undefined)?.message), String(port)).toBe('bad port');
      const server = handing(port);
      expect(await listenOnLoopback(server)).not.toBe(port);
      await new Promise((r) => server.close(r));
    }
  });

  it('gives up with an error, listening no longer, when the system offers nothing else', async () => {
    const server = handing(...Array<number>(60).fill(6667));
    await expect(listenOnLoopback(server)).rejects.toThrow('no port a browser opens');
    expect(server.listening).toBe(false);
  });
});
