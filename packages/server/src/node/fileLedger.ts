import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Kept, LedgerStore } from '../ledger';
import { renameRetrying, syncFolder, writeDurably } from './fileBlobs';

/**
 * The access ledger as a file (`ledger.ts`). It names members and their emails, so it is readable by the server's
 * account only where the system has modes. Best kept on another disk than the database: what it is for is the day the
 * database is lost.
 */
export class FileLedger implements LedgerStore {
  constructor(private readonly file: string) {}

  async read(): Promise<Kept | null> {
    try {
      return { text: fs.readFileSync(this.file, 'utf8') };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  async write(text: string): Promise<void> {
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.tmp-ledger-${randomUUID()}`);
    try {
      writeDurably(tmp, new TextEncoder().encode(text), 0o600);
      await renameRetrying(tmp, this.file);
      syncFolder(dir);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}
