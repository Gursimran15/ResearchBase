import type { Kept, LedgerStore } from '../ledger';
import type { R2Bucket } from './platform';

const KEY = 'access-ledger.json';

/**
 * The access ledger beside the files in R2, which is not the record database. The server runs in many places at once, so a
 * copy is written only over the one that was read: R2 refuses it when another place wrote meanwhile.
 */
export class R2Ledger implements LedgerStore {
  readonly shared = true;
  constructor(private readonly bucket: R2Bucket) {}

  async read(): Promise<Kept | null> {
    const o = await this.bucket.get(KEY);
    return o && { text: await o.text(), version: o.etag };
  }

  async write(text: string, over: Kept | null): Promise<boolean> {
    return (await this.bucket.put(KEY, text, { onlyIf: over?.version ? { etagMatches: over.version } : { etagDoesNotMatch: '*' } })) !== null;
  }
}
