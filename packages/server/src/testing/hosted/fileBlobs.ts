import type { BlobStore } from '../../blobs';
import { R2Blobs } from '../../hosted/r2Blobs';
import { newR2 } from './emulator';

/** Stands where `node/fileBlobs` does in `vitest.hosted.config.ts`: one bucket for each folder name. */
const byFolder = new Map<string, Promise<R2Blobs>>();
export class FileBlobs implements BlobStore {
  private readonly store: Promise<R2Blobs>;
  constructor(folder: string) {
    let b = byFolder.get(folder);
    if (!b) byFolder.set(folder, (b = newR2().then((x) => new R2Blobs(x))));
    this.store = b;
  }
  async put(key: string, bytes: Uint8Array, o?: { sha256?: string }) { return (await this.store).put(key, bytes, o); }
  async get(key: string, o?: { sha256?: string }) { return (await this.store).get(key, o); }
  async delete(key: string) { return (await this.store).delete(key); }
  async list(prefix: string) { return (await this.store).list(prefix); }
}
