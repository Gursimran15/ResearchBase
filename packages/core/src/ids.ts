import { randomBytes } from 'node:crypto';

let lastMs = 0;
let seq = 0;

/**
 * UUIDv7 (RFC 9562): 48-bit Unix milliseconds, version 7, 12 bits that increase within one millisecond, variant,
 * 62 random bits. Identifiers created on one device sort by creation time (DATA_MODEL).
 */
export function uuidv7(now: number = Date.now()): string {
  if (now === lastMs) seq = (seq + 1) & 0xfff;
  else { lastMs = now; seq = randomBytes(2).readUInt16BE(0) & 0x7ff; }
  const b = randomBytes(16);
  b.writeUIntBE(now, 0, 6);
  b[6] = 0x70 | (seq >> 8);
  b[7] = seq & 0xff;
  b[8] = 0x80 | (b[8]! & 0x3f);
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
