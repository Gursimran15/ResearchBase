import { StringDecoder } from 'node:string_decoder';

/** Messages on the pipe: one JSON object per line, each at most this long (ADR 0051 §2). */
export const MOST_FRAME = 64 * 1024;

/**
 * Cuts what arrives into lines. A line longer than `MOST_FRAME` ends the connection: `onTooLong` is called and nothing
 * more is read.
 */
export function lineReader(onLine: (line: string) => void, onTooLong: () => void): (chunk: Buffer | string) => void {
  let kept = '';
  let over = false;
  // A character whose bytes come in two chunks is kept until it is whole (review R4-M7-09).
  const decoder = new StringDecoder('utf8');
  return (chunk) => {
    if (over) return;
    kept += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let at: number;
    while ((at = kept.indexOf('\n')) >= 0) {
      const line = kept.slice(0, at);
      kept = kept.slice(at + 1);
      if (Buffer.byteLength(line) > MOST_FRAME) { over = true; onTooLong(); return; }
      if (line.trim()) onLine(line);
    }
    if (Buffer.byteLength(kept) > MOST_FRAME) { over = true; onTooLong(); }
  };
}

/** One message as a line; a message that would be too long is refused before it is sent. */
export function frame(message: unknown): string {
  const line = JSON.stringify(message);
  if (Buffer.byteLength(line) > MOST_FRAME) throw new RangeError('message too long');
  return `${line}\n`;
}
