/**
 * The script inside the `.mcpb` extension, which build.mjs stores without compression (ADR 0051 §6). ChatGPT desktop and
 * Codex run it from a file of their own (ADR 0057), so ResearchBase takes it out of the extension it ships: one script
 * for every application, never a second copy built apart.
 */
export const SCRIPT_IN_EXTENSION = 'server/researchbase-mcp.cjs';

/** A stored entry of a zip, by name; null when it is missing or compressed. Reads local headers only. */
export function storedEntry(zip: Uint8Array, name: string): Uint8Array | null {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const want = new TextEncoder().encode(name);
  let at = 0;
  while (at + 30 <= zip.length && view.getUint32(at, true) === 0x04034b50) {
    const flags = view.getUint16(at + 6, true);
    const method = view.getUint16(at + 8, true);
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const extraLength = view.getUint16(at + 28, true);
    const start = at + 30 + nameLength + extraLength;
    // A size given after the data (flag 3) cannot be read from here; this zip never has one.
    if (flags & 0x08 || start + size > zip.length) return null;
    const n = zip.subarray(at + 30, at + 30 + nameLength);
    if (n.length === want.length && n.every((b, i) => b === want[i])) return method === 0 ? zip.slice(start, start + size) : null;
    at = start + size;
  }
  return null;
}
