import { BlobCorruptError, BlobExistsError, BlobKeyError, checkBlobKey, type BlobStore } from '../blobs';
import type { R2Bucket } from './platform';

const SHA256 = /^[0-9a-f]{64}$/;
const hex = (b: ArrayBuffer | undefined) => (b ? Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('') : null);
/** R2 says so only in words: "The SHA-256 checksum you specified did not match what we received." */
const otherBytes = (e: unknown): never => {
  if (/checksum/i.test(e instanceof Error ? e.message : '')) throw new BlobCorruptError('The bytes sent do not match their digest.');
  throw e;
};
/** Where the files lie in the bucket; the access ledger lies beside it. */
const ROOT = 'files/';

/**
 * The file store on Cloudflare R2, with the behaviour of `FileBlobs`. R2 itself computes the digest of what arrives and
 * refuses what does not match, and keeps it with the object, so the server spends no processor time on it: on the free
 * plan it has 10 ms for a request. A digest kept with the object is compared when it is read.
 */
export class R2Blobs implements BlobStore {
  constructor(private readonly bucket: R2Bucket) {}

  async put(key: string, bytes: Uint8Array, opts: { sha256?: string } = {}): Promise<{ size: number }> {
    const at = ROOT + checkBlobKey(key);
    const { sha256 } = opts;
    if (sha256 !== undefined && (!SHA256.test(sha256) || key.split('/').pop() !== sha256)) {
      throw new BlobKeyError('A digest is accepted only with a content-addressed key: its last segment must be the digest.');
    }
    const send = (onlyNew: boolean) => this.bucket.put(at, bytes, { ...(sha256 ? { sha256 } : {}), ...(onlyNew ? { onlyIf: { etagDoesNotMatch: '*' } } : {}) }).catch(otherBytes);
    if (await send(true)) return { size: bytes.byteLength };
    if (!sha256) throw new BlobExistsError('The object exists.');
    // R2 may look at the condition before it looks at the bytes (its documentation does not say), so they count as
    // unchecked. Where the object is whole, the same bytes are a retried write. Anything else is replaced, if it matches
    // the digest the key itself names.
    const there = await this.bucket.head(at);
    if (hex(there?.checksums.sha256) === sha256) {
      if (hex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)) !== sha256) throw new BlobCorruptError('The bytes sent do not match their digest.');
    } else await send(false);
    return { size: bytes.byteLength };
  }

  /** The bytes go from the sender to R2 without being held here; R2 checks them as they pass. */
  async putStream(key: string, body: ReadableStream<Uint8Array>, opts: { sha256: string; size: number }): Promise<{ size: number }> {
    const at = ROOT + checkBlobKey(key);
    if (!SHA256.test(opts.sha256) || key.split('/').pop() !== opts.sha256) {
      throw new BlobKeyError('A digest is accepted only with a content-addressed key: its last segment must be the digest.');
    }
    const there = await this.bucket.head(at);
    // A retried part: what is stored was checked then. Nothing of this one is taken.
    if (there && hex(there.checksums.sha256) === opts.sha256) return { size: there.size };
    const put = await this.bucket.put(at, body, { sha256: opts.sha256 }).catch(otherBytes);
    return { size: put!.size };
  }

  async getStream(key: string, opts: { sha256: string }): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null> {
    const o = await this.whole(key, opts.sha256);
    return o && { body: o.body, size: o.size };
  }

  private async whole(key: string, sha256?: string) {
    const o = await this.bucket.get(ROOT + checkBlobKey(key));
    // One without a digest was not put there by this server with one.
    if (o && sha256 && hex(o.checksums.sha256) !== sha256) throw new BlobCorruptError('The stored object is damaged.');
    return o;
  }

  async get(key: string, opts: { sha256?: string } = {}): Promise<Uint8Array | null> {
    const o = await this.whole(key, opts.sha256);
    return o && new Uint8Array(await o.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    await this.bucket.delete(ROOT + checkBlobKey(key));
  }

  async list(prefix: string): Promise<string[]> {
    const within = this.within(prefix);
    const out: string[] = [];
    for (let cursor: string | undefined; ;) {
      const page = await this.bucket.list({ prefix: within, ...(cursor ? { cursor } : {}) });
      out.push(...page.objects.map((o) => o.key.slice(ROOT.length)));
      if (!page.truncated || !page.cursor) return out.sort();
      cursor = page.cursor;
    }
  }

  /** One page of at most 1,000 from a random place on (what lies there has random names of these signs), and where that reaches the end, the first page too. */
  async someOlder(prefix: string, before: number): Promise<string[]> {
    const within = this.within(prefix);
    const pages = [await this.bucket.list({ prefix: within, startAfter: within + hex(crypto.getRandomValues(new Uint8Array(8)).buffer) })];
    if (!pages[0]!.truncated) pages.push(await this.bucket.list({ prefix: within }));
    return [...new Set(pages.flatMap((p) => p.objects.filter((o) => o.uploaded.getTime() < before).map((o) => o.key.slice(ROOT.length))))];
  }

  private within(prefix: string): string { return ROOT + (prefix ? `${checkBlobKey(prefix)}/` : ''); }
}
