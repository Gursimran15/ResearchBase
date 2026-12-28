import fs from 'node:fs';
import path from 'node:path';

/**
 * The application log in the data folder (review M1-14): kept below `maxBytes` and one earlier file (`<file>.1`),
 * also while the application runs (review M2-12). Errors carry names and messages, never document text.
 *
 * Lines are appended synchronously: a log line is short and rare, and the rotation must see the true size. The first
 * version ended an asynchronous stream and read the size at once, before the stream had flushed, so a running
 * application could miss its rotation (review M3-04).
 */
export class LogFile {
  private fd: number | null = null;
  private bytes = 0;
  /** Size at which to rotate; raised after a rotation failed, so a rename that keeps failing is not tried on every write. */
  private rotateAt: number;

  constructor(readonly file: string, readonly maxBytes: number) {
    this.rotateAt = maxBytes;
  }

  /**
   * Appends each non-empty line of `text` with a time and its source, in one write per call (review M4-08: a burst of
   * output from the core is one chunk, not hundreds of writes in the main process). Never throws: the log is best
   * effort. The file stays below its limit plus one call's lines.
   */
  write(source: string, text: string, now = new Date()): void {
    const stamp = `${now.toISOString()} [${source}] `;
    let out = '';
    for (const line of text.split(/\r?\n/)) if (line) out += `${stamp}${line.slice(0, 2000)}\n`;
    if (!out) return;
    try {
      if (this.fd === null) this.open();
      else if (this.bytes > this.rotateAt) this.rotate();
      const entry = Buffer.from(out);
      fs.writeSync(this.fd!, entry);
      this.bytes += entry.byteLength;
    } catch {
      // A failed write never stops the application; the next one opens the file again.
      this.close();
    }
  }

  close(): void {
    if (this.fd !== null) {
      try { fs.closeSync(this.fd); } catch { /* already closed */ }
      this.fd = null;
    }
  }

  private open(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const stat = fs.statSync(this.file, { throwIfNoEntry: false });
    // Something other than a file in its place (a folder): nothing is renamed or created; the write fails quietly.
    if (stat && !stat.isFile()) throw new Error('the log path is not a file');
    this.bytes = stat ? stat.size : 0;
    this.rotateAt = this.maxBytes;
    if (this.bytes > this.maxBytes) this.renameAway();
    this.fd = fs.openSync(this.file, 'a');
  }

  private rotate(): void {
    // Closed first: Windows does not rename a file that is open.
    this.close();
    this.renameAway();
    this.fd = fs.openSync(this.file, 'a');
  }

  /** Moves the current file to `<file>.1`; if that fails, writing goes on in the current file (review M4-08). */
  private renameAway(): void {
    try {
      // The rename replaces an earlier `.1` itself (MoveFileEx with replace on Windows); removing it first would lose
      // it when the rename then fails (review M5-10).
      fs.renameSync(this.file, `${this.file}.1`);
      this.bytes = 0;
      this.rotateAt = this.maxBytes;
    } catch {
      this.rotateAt = this.bytes + Math.max(1, Math.floor(this.maxBytes / 8));
    }
  }
}
