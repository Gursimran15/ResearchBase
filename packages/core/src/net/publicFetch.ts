import dns from 'node:dns';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { DestinationError, type FetchLike } from './gateway';

// The way to an address that a service named, not this application (REQ-LIB-07): only to the internet, never to this
// computer or its network. Given to a gateway as its fetch, it sends nothing by itself. What a name stands for is judged
// in the connection itself, so it cannot stand for one address when it is checked and for another when it is used.

const OTHER_4: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
/** Of the addresses that are public (2000::/3): those that stand for others, and those for examples. */
const OTHER_6: [string, number][] = [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]];
const other = new BlockList();
for (const [a, n] of OTHER_4) other.addSubnet(a, n, 'ipv4');
for (const [a, n] of OTHER_6) other.addSubnet(a, n, 'ipv6');
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');

export function isPublic(address: string): boolean {
  const kind = isIP(address);
  return kind === 4 ? !other.check(address, 'ipv4') : kind === 6 && global6.check(address, 'ipv6') && !other.check(address, 'ipv6');
}

/** Names that only this computer or its network knows; looking one up would already ask that network. */
const NEAR = /(^|\.)(localhost|local|internal|lan|home\.arpa)$/;
export const publicName = (host: string): boolean => { const h = host.toLowerCase().replace(/\.$/, ''); return h.includes('.') && !h.startsWith('[') && isIP(h) === 0 && !NEAR.test(h); };

const INSIDE = 'This address is on this computer or in its network, so nothing was fetched. Give an address on the internet, or import the file itself.';

interface Parts { request: typeof https.request; resolve: typeof dns.lookup; may: (address: string) => boolean }
export function publicFetch({ request, resolve, may }: Parts = { request: https.request, resolve: dns.lookup, may: isPublic }): FetchLike {
  const lookup: LookupFunction = (host, options, done) => {
    resolve(host, { ...options, all: true }, (err, found) => {
      if (err) return done(err, '', 0);
      // One address inside is enough to refuse the name: which one is used is not ours to choose.
      if (!found.length || found.some((a) => !may(a.address))) return done(new DestinationError(INSIDE), '', 0);
      if (options.all) done(null, found);
      else done(null, found[0]!.address, found[0]!.family);
    });
  };
  return (url, init) => new Promise((ok, no) => {
    const to = new URL(url);
    if (!publicName(to.hostname)) return no(new DestinationError(INSIDE));
    const req = request(to, { method: init.method, headers: { ...init.headers, 'accept-encoding': 'identity' }, signal: init.signal, agent: false, lookup }, (res) => {
      try {
        const headers = new Headers();
        for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
        const status = res.statusCode ?? 0;
        ok(new Response([204, 205, 304].includes(status) ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), { status, headers }));
      } catch (e) {
        // A status or a header that no browser would accept either.
        res.destroy();
        no(e instanceof Error ? e : new Error('unreadable answer'));
      }
    });
    req.on('error', no);
    req.end(init.body);
  });
}
