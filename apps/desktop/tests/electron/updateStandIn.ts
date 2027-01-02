/// <reference types="node" />
// A stand-in for GitHub's releases, on this computer, for the tests of the updater (updates.spec.ts) and its rehearsal
// on an installed package (rehearsal.spec.ts, ADR 0064 §9.6). It answers in the form GitHub's API documents: the list of
// releases, a download address that redirects to the file's store, and the stored file. The application reaches it
// through its gateway's stand-in routing (RB_TEST_SERVICES_PORT, or a rehearsal build's compiled-in port), which puts
// the real host at the start of the path.
import { createHash, sign, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { GITHUB } from '../../../../packages/core/src/update/releases';
// @ts-expect-error: a plain script of the release tools, without types; manifestOf is what the owner signs (R7-3-01).
import { manifestOf } from '../../../../tools/public/sign_release.mjs';
import { signatureFileName } from '../../../../packages/domain/src/update/version';

export const REPO = GITHUB.repo;

/** A file the stand-in serves: its bytes, or a file on disk (a real package, too large to hold twice). */
export type Served = Buffer | { path: string };

const bytesOf = (f: Served): Buffer => (Buffer.isBuffer(f) ? f : fs.readFileSync(f.path));
export const sha256 = (f: Served): string => createHash('sha256').update(bytesOf(f)).digest('hex');
const sizeOf = (f: Served): number => (Buffer.isBuffer(f) ? f.length : fs.statSync(f.path).size);

/**
 * A release's files with its manifest and the manifest's signature (§9.1). The manifest is made by the owner's own
 * tool, tools/public/sign_release.mjs (`manifestOf`), from a record of `signed`, so that what the application is tried
 * with is what a release carries: the server's files and the sums are served, not listed (review R7-3-01). The
 * stand-in serves `served` in place of a file where given, to try a file changed after signing.
 */
export function signedRelease(version: string, signed: Record<string, Served>, key: KeyObject, served: Record<string, Served> = {}): Record<string, Served> {
  const files = Object.keys(signed).sort().map((name) => ({ name, sha256: sha256(signed[name]!), size: sizeOf(signed[name]!) }));
  const { name, bytes } = manifestOf({ version, files }) as { name: string; bytes: Buffer };
  return { ...signed, ...served, [name]: bytes, [signatureFileName(version)]: Buffer.from(sign(null, bytes, key).toString('base64')) };
}

export interface ReleaseStandIn {
  port: number;
  /** Every request, as `<host><path>`. */
  asked: string[];
  close(): Promise<void>;
}

/** Serves one release, `version`, whose files `files()` gives at each request, on `port` (0: any free one). */
export async function releaseStandIn(o: { version: string; notes: string; files: () => Record<string, Served>; port?: number }): Promise<ReleaseStandIn> {
  const asked: string[] = [];
  const server = http.createServer((req, res) => {
    const [, host, rest] = /^\/([^/]+)(\/.*)$/.exec(req.url!) ?? [null, '', req.url!];
    asked.push(`${host}${rest}`);
    const files = o.files();
    if (host === 'api.github.com' && rest === `/repos/${REPO}/releases?per_page=20`) {
      const assets = Object.keys(files).map((name) => ({ name, browser_download_url: `https://github.com/${REPO}/releases/download/v${o.version}/${encodeURIComponent(name)}` }));
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([{ tag_name: `v${o.version}`, draft: false, prerelease: o.version.includes('-'), body: o.notes, assets }]));
    }
    const download = new RegExp(`^/${REPO}/releases/download/v${o.version.replace(/\./g, '\\.')}/(.+)$`).exec(rest!);
    if (host === 'github.com' && download) return res.writeHead(302, { location: `https://objects.githubusercontent.com/assets/${download[1]}` }).end();
    const stored = /^\/assets\/(.+)$/.exec(rest!);
    const file = stored && host === 'objects.githubusercontent.com' ? files[decodeURIComponent(stored[1]!)] : undefined;
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(sizeOf(file)) });
    if (Buffer.isBuffer(file)) return res.end(file);
    fs.createReadStream(file.path).pipe(res);
  });
  await new Promise<void>((r) => server.listen(o.port ?? 0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    asked,
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}
