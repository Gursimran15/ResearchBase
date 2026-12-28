import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { Gateway, type FetchLike } from '@researchbase/core/net/gateway';
import type { GraphOptions } from './graph';

/**
 * A stand-in for Microsoft Graph, made by hand from its documentation (2026-12), not from recorded answers. It is strict
 * where the documentation is: parts in order and of the right size, no token at an address that carries its own permission.
 */
export interface Asked { method: string; url: string; headers: Record<string, string>; bytes: number }
export interface Stored { id: string; name: string; bytes: Uint8Array; folder?: string | undefined }

const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(v, { status, headers });
export const said = (status: number, code = 'generalException', headers: Record<string, string> = {}) => json({ error: { code, message: 'A message of the service.' } }, status, headers);

/** As a connection does: it ends with its signal, whatever the service still does. */
const ended = <T>(p: T | Promise<T>, signal?: AbortSignal): Promise<T> => Promise.race([Promise.resolve(p), new Promise<T>((_, no) => { signal?.addEventListener('abort', () => no(signal.reason), { once: true }); })]);

export class FakeGraph {
  readonly asked: Asked[] = [];
  readonly waited: number[] = [];
  readonly files = new Map<string, Stored>();
  readonly sessions = new Map<string, { name: string; folder?: string | undefined; parts: Uint8Array[]; at: number; total: number | null }>();
  /** Of the one library `drive`; a file there is in one of these or in none. */
  readonly drive = 'b!library-1';
  readonly folders = new Set<string>();
  /** Answers before the service does; null lets it through. */
  before: (a: Asked) => Response | null | Promise<Response | null> = () => null;
  token = 'token-1';
  page = 200;
  private n = 0;

  put(name: string, bytes: Uint8Array, folder?: string): Stored {
    const f = { id: `id-${++this.n}`, name, bytes, folder };
    this.files.set(f.id, f);
    return f;
  }
  private item(f: Stored) { return { id: f.id, name: f.name, size: f.bytes.byteLength, file: { hashes: { quickXorHash: 'x' } } }; }

  readonly graph: FetchLike = async (url, init) => {
    const a: Asked = { method: init.method, url, headers: init.headers, bytes: init.body?.byteLength ?? 0 };
    this.asked.push(a);
    const first = await ended(this.before(a), init.signal);
    if (first) return first;
    if (init.headers.authorization !== `Bearer ${this.token}`) return said(401, 'InvalidAuthenticationToken');
    const u = new URL(url);
    const p = decodeURIComponent(u.pathname.replace('/v1.0/', ''));
    if (p.startsWith('drives/') && !p.startsWith(`drives/${this.drive}/`)) return said(404, 'itemNotFound');
    if (p === `drives/${this.drive}/root/children` && init.method === 'POST') {
      const asks = JSON.parse(new TextDecoder().decode(init.body)) as Record<string, string>;
      if (asks['@microsoft.graph.conflictBehavior'] !== 'fail' || typeof asks.folder !== 'object') return said(400, 'invalidRequest');
      if (this.folders.has(asks.name!)) return said(409, 'nameAlreadyExists');
      this.folders.add(asks.name!);
      return json({ id: `folder-${asks.name}`, name: asks.name, size: 0, folder: {} }, 201);
    }
    const up = /^(.+):\/(?:([^/:]+)\/)?([^/:]+):\/createUploadSession$/.exec(p);
    if (up && init.method === 'POST') {
      if (up[2] && !this.folders.has(up[2])) return said(404, 'itemNotFound');
      const asks = (JSON.parse(new TextDecoder().decode(init.body)) as { item: Record<string, string> }).item;
      if (asks['@microsoft.graph.conflictBehavior'] !== 'fail' || asks.name !== up[3]) return said(400, 'invalidRequest');
      const id = `s${++this.n}`;
      this.sessions.set(id, { name: up[3]!, folder: up[2], parts: [], at: 0, total: null });
      return json({ uploadUrl: `https://upload.example.net/up/${id}?tempauth=secret-${id}`, expirationDateTime: '2026-12-20T00:00:00Z' });
    }
    if (p.endsWith('/children')) {
      const within = /root:\/([^/:]+):\/children$/.exec(p)?.[1];
      if (within && !this.folders.has(within)) return said(404, 'itemNotFound');
      const all: object[] = [...this.files.values()].filter((f) => f.folder === within).map((f) => this.item(f));
      if (p === `drives/${this.drive}/root/children`) {
        all.push(...[...this.folders].map((name) => ({ id: `folder-${name}`, name, size: 5, folder: { childCount: 1 } })));
        const skip = Number(u.searchParams.get('$skiptoken') ?? 0);
        return json({ value: all.slice(skip, skip + this.page), ...(skip + this.page < all.length ? { '@odata.nextLink': `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(this.drive)}/root/children?$skiptoken=${skip + this.page}` } : {}) });
      }
      const skip = Number(u.searchParams.get('$skiptoken') ?? 0);
      const more = skip + this.page < all.length;
      return json({ value: [...(within ? [] : [{ id: 'folder', name: 'A folder', size: 5, folder: {} }]), ...all.slice(skip, skip + this.page)], ...(more ? { '@odata.nextLink': `https://graph.microsoft.com/v1.0/${p}?$skiptoken=${skip + this.page}` } : {}) });
    }
    if (p === `drives/${this.drive}/root`) return json({ id: 'root', name: 'root', size: 5, folder: {}, root: {} });
    if (p === 'me/drive/special/approot') return json({ id: 'app', name: 'ResearchBase', size: 0, folder: {} });
    const by = /(?:root|items\/[^/:]+):\/(?:([^/:]+)\/)?([^/:]+)$/.exec(p);
    const f = by ? [...this.files.values()].find((x) => x.folder === by[1] && x.name === by[2]) : this.files.get(p.split('/').at(-1)!);
    if (!f) return said(404, 'itemNotFound');
    if (init.method === 'DELETE') { this.files.delete(f.id); return new Response(null, { status: 204 }); }
    return json({ ...this.item(f), '@microsoft.graph.downloadUrl': `https://download.example.net/d/${f.id}?tempauth=secret-${++this.n}` });
  };

  /** Graph and the address that gives tokens, as a server asks both with one connection. `signedIn` is what the last was asked with. */
  signedIn: URLSearchParams | null = null;
  tokenAnswer: () => Response = () => Response.json({ token_type: 'Bearer', access_token: this.token, expires_in: 3599 });
  readonly service: FetchLike = async (url, init) => {
    if (!url.startsWith('https://login.microsoftonline.com/')) return this.graph(url, init);
    this.signedIn = new URLSearchParams(new TextDecoder().decode(init.body));
    return this.tokenAnswer();
  };

  /** The other hosts. */
  readonly link: FetchLike = async (url, init) => {
    const a: Asked = { method: init.method, url, headers: init.headers, bytes: init.body?.byteLength ?? 0 };
    this.asked.push(a);
    const first = await ended(this.before(a), init.signal);
    if (first) return first;
    if (init.headers.authorization) return said(401, 'unauthenticated');
    const u = new URL(url);
    if (u.host === 'download.example.net') {
      const f = this.files.get(u.pathname.slice(3));
      const r = /^bytes=(\d+)-(\d+)$/.exec(init.headers.range ?? '');
      if (!f) return said(404);
      return new Response((r ? f.bytes.slice(Number(r[1]), Number(r[2]) + 1) : f.bytes) as never, { status: r ? 206 : 200 });
    }
    const s = this.sessions.get(u.pathname.slice(4));
    if (!s) return said(404, 'itemNotFound');
    if (init.method === 'DELETE') { this.sessions.delete(u.pathname.slice(4)); return new Response(null, { status: 204 }); }
    if (init.method === 'GET') return json({ expirationDateTime: '2026-12-20T00:00:00Z', nextExpectedRanges: [`${s.at}-`] });
    const r = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(init.headers['content-range'] ?? '');
    if (!r) return said(400);
    const [from, to, total] = r.slice(1).map(Number) as [number, number, number];
    if (to - from + 1 !== a.bytes || (s.total !== null && s.total !== total) || (to + 1 < total && a.bytes % (320 * 1024) !== 0) || a.bytes >= 60 * 2 ** 20) return said(400);
    if (from !== s.at) return said(416, 'invalidRange');
    s.total = total;
    s.parts.push(init.body!.slice());
    s.at = to + 1;
    if (s.at < total) return json({ expirationDateTime: '2026-12-20T00:00:00Z', nextExpectedRanges: [`${s.at}-`] }, 202);
    if ([...this.files.values()].some((f) => f.name === s.name && f.folder === s.folder)) return said(409, 'nameAlreadyExists');
    this.sessions.delete(u.pathname.slice(4));
    return json(this.item(this.put(s.name, new Uint8Array(Buffer.concat(s.parts)), s.folder)), 201);
  };

  options(token: GraphOptions['token'] = async () => this.token): GraphOptions {
    const by = (fetch: FetchLike): GraphOptions['gateway'] => (routes) => new Gateway({
      routes, fetch, policy: () => null, personalPolicy: () => ({ routes: new Set(['storage', 'storage-link'] as const) }), offline: () => false, log: (e) => this.logged.push(JSON.stringify(e)),
    });
    return { gateway: by(this.graph), links: by(this.link), token, sleep: async (ms) => { this.waited.push(ms); } };
  }
  readonly logged: string[] = [];
}

/** A certificate that its own new key signed, with that key, as one PEM text: what an operator makes and uploads. Nothing of it is kept. */
export function selfSigned(): { pem: string; der: Buffer; publicKey: ReturnType<typeof generateKeyPairSync>['publicKey']; privatePem: string; certificatePem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const tlv = (tag: number, ...parts: Uint8Array[]) => {
    const body = Buffer.concat(parts);
    const n = body.byteLength;
    return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), body]);
  };
  const oid = (hex: string) => tlv(0x06, Buffer.from(hex, 'hex'));
  const algorithm = tlv(0x30, oid('2a864886f70d01010b'), tlv(0x05)); // sha256WithRSAEncryption
  const name = tlv(0x30, tlv(0x31, tlv(0x30, oid('550403'), tlv(0x0c, Buffer.from('ResearchBase test')))));
  const at = (s: string) => tlv(0x17, Buffer.from(s));
  const tbs = tlv(0x30, tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, Buffer.from([1])), algorithm, name, tlv(0x30, at('260101000000Z'), at('360101000000Z')), name, publicKey.export({ type: 'spki', format: 'der' }));
  const der = tlv(0x30, tbs, algorithm, tlv(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)));
  const certificatePem = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n').trimEnd()}\n-----END CERTIFICATE-----\n`;
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  return { pem: privatePem + certificatePem, der, publicKey, privatePem, certificatePem };
}

/** Bytes that differ everywhere, so that a part in the wrong place shows. */
export function someBytes(n: number): Uint8Array {
  const out = Buffer.alloc(n);
  for (let i = 0, at = 0; at < n; i++) at += createHash('sha512').update(String(i)).digest().copy(out, at);
  return new Uint8Array(out);
}
