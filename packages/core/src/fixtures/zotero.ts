import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { listenOnLoopback } from '../net/loopback';

/**
 * A stand-in for the Zotero application, for tests only: a synthetic library with files on the disk, answered as Zotero's
 * public source (`server_localAPI.js`) answers: `links.enclosure` with the file's address and its size, which is missing
 * when the file is, and `links.attachment` with the attachment that Zotero itself would open first.
 */
type Data = Record<string, unknown>;
interface Entry { data: Data; file?: string | null }

export class StandInZotero {
  readonly entries: Entry[] = [];
  readonly collections: { data: Data }[] = [];
  requests: string[] = [];
  /** Whether answers name Zotero as their program. */
  named = true;
  private n = 0;
  private server: http.Server | null = null;

  constructor(readonly dir: string) { fs.mkdirSync(path.join(dir, 'storage'), { recursive: true }); }

  key(): string { return `K${(this.n++).toString(36).toUpperCase().padStart(7, '0')}`; }

  collection(name: string, parent: string | false = false): string {
    const key = this.key();
    this.collections.push({ data: { key, name, parentCollection: parent } });
    return key;
  }

  private add(data: Data, file?: string | null): string {
    const key = this.key();
    this.entries.push({ data: { key, version: 1, ...data }, ...(file !== undefined ? { file } : {}) });
    return key;
  }

  get(key: string): Entry { return this.entries.find((e) => e.data.key === key)!; }

  item(title: string, more: Data = {}): string {
    return this.add({ itemType: 'journalArticle', title, creators: [{ creatorType: 'author', firstName: 'Ana', lastName: 'Ruiz' }], date: '2021', publicationTitle: 'Journal of Tests', collections: [], tags: [], ...more });
  }

  note(text: string, parentItem?: string, more: Data = {}): string { return this.add({ itemType: 'note', note: `<p>${text}</p>`, ...(parentItem ? { parentItem } : {}), ...more }); }

  /** A file in Zotero's storage. Without bytes, Zotero knows it and it is not on this computer. */
  stored(name: string, bytes: Uint8Array | null, parentItem?: string, more: Data = {}): string {
    const key = this.add({ itemType: 'attachment', linkMode: 'imported_file', contentType: 'application/pdf', title: name, filename: name, ...(parentItem ? { parentItem } : {}), ...more }, null);
    const at = path.join(this.dir, 'storage', key, name);
    if (bytes) { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, bytes); }
    this.get(key).file = at;
    return key;
  }

  linked(at: string, parentItem?: string, more: Data = {}): string {
    return this.add({ itemType: 'attachment', linkMode: 'linked_file', contentType: 'application/pdf', title: path.basename(at), path: at, ...(parentItem ? { parentItem } : {}), ...more }, at);
  }

  link(url: string, parentItem: string): string { return this.add({ itemType: 'attachment', linkMode: 'linked_url', title: 'Link', url, contentType: 'text/html', parentItem }); }

  mark(type: string, parentItem: string, rects: number[][], more: Data = {}, pageIndex = 0): string {
    return this.add({ itemType: 'annotation', annotationType: type, annotationComment: '', annotationColor: '#ffd400', annotationPosition: JSON.stringify({ pageIndex, rects }), parentItem, ...more });
  }

  private answer({ data, file }: Entry): unknown {
    const links: Data = {};
    if (file !== undefined) {
      const size = file && !file.startsWith('file:') ? fs.statSync(file, { throwIfNoEntry: false })?.size : undefined;
      links.enclosure = { href: file === null ? false : file.startsWith('file:') ? file : pathToFileURL(file).href, type: data.contentType, title: data.title, ...(size === undefined ? { length: null } : { length: size }) };
    }
    const best = this.entries.find((e) => e.data.parentItem === data.key && e.data.contentType === 'application/pdf');
    if (best) links.attachment = { href: `http://localhost:23119/api/users/0/items/${best.data.key as string}` };
    return { key: data.key, version: data.version, library: { type: 'user', id: 0 }, links, meta: {}, data };
  }

  async start(port = 0): Promise<string> {
    this.server = http.createServer((req, res) => {
      const u = new URL(req.url!, 'http://x');
      this.requests.push(`${req.method} ${u.pathname}`);
      const send = (all: unknown[]) => {
        const start = Number(u.searchParams.get('start') ?? 0);
        res.setHeader('total-results', String(all.length));
        res.setHeader('last-modified-version', '100');
        res.setHeader('content-type', 'application/json');
        if (this.named) { res.setHeader('X-Zotero-Version', '7.0.0'); res.setHeader('Zotero-API-Version', '3'); }
        res.end(JSON.stringify(all.slice(start, start + Number(u.searchParams.get('limit') ?? all.length))));
      };
      if (u.pathname === '/api/users/0/groups') send([]);
      else if (u.pathname === '/api/users/0/collections') send(this.collections);
      else if (u.pathname === '/api/users/0/items') send(this.entries.filter((e) => u.searchParams.get('includeTrashed') === '1' || !e.data.deleted).map((e) => this.answer(e)));
      // As Zotero's local API answers them: a collection's top-level items, and an item's children (Run 4 W2.2).
      else if (/^\/api\/users\/0\/collections\/[A-Z0-9]{8}\/items\/top$/.test(u.pathname)) { const k = u.pathname.split('/')[5]!; send(this.entries.filter((e) => !e.data.deleted && !e.data.parentItem && ((e.data.collections ?? []) as string[]).includes(k)).map((e) => this.answer(e))); }
      else if (/^\/api\/users\/0\/items\/[A-Z0-9]{8}\/children$/.test(u.pathname)) { const k = u.pathname.split('/')[5]!; send(this.entries.filter((e) => !e.data.deleted && e.data.parentItem === k).map((e) => this.answer(e))); }
      else if (u.pathname === '/connector/ping') { res.end('Zotero is running'); }
      else { res.statusCode = 404; res.end(); }
    });
    if (port) await new Promise<void>((ok) => { this.server!.listen(port, '127.0.0.1', ok); });
    else await listenOnLoopback(this.server);
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/api/`;
  }

  stop(): Promise<void> { return new Promise((ok) => { if (this.server) this.server.close(() => ok()); else ok(); }); }
}
