import fs from 'node:fs';
import path from 'node:path';
import { SCRIPT_IN_EXTENSION, storedEntry } from './extensionScript';

/** A zip as build.mjs writes it: local headers, UTF-8 names, stored. */
function zip(files: [string, Uint8Array, number?][]): Uint8Array {
  const parts: Buffer[] = [];
  for (const [name, data, method = 0] of files) {
    const n = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    parts.push(local, n, Buffer.from(data));
  }
  parts.push(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  return new Uint8Array(Buffer.concat(parts));
}
const text = (s: string) => new TextEncoder().encode(s);

describe('the script taken out of the extension (ADR 0057)', () => {
  it('finds a stored entry after another', () => {
    const z = zip([['manifest.json', text('{}')], [SCRIPT_IN_EXTENSION, text('console.log(1)')]]);
    expect(new TextDecoder().decode(storedEntry(z, SCRIPT_IN_EXTENSION)!)).toBe('console.log(1)');
  });
  it('refuses a missing, compressed or cut entry', () => {
    expect(storedEntry(zip([['manifest.json', text('{}')]]), SCRIPT_IN_EXTENSION)).toBeNull();
    expect(storedEntry(zip([[SCRIPT_IN_EXTENSION, text('x'), 8]]), SCRIPT_IN_EXTENSION)).toBeNull();
    const z = zip([[SCRIPT_IN_EXTENSION, text('console.log(1)')]]);
    expect(storedEntry(z.subarray(0, 40), SCRIPT_IN_EXTENSION)).toBeNull();
    expect(storedEntry(new Uint8Array(0), SCRIPT_IN_EXTENSION)).toBeNull();
  });
  // Where the desktop application was built here, the real extension is read too.
  const built = path.resolve(__dirname, '../../../../apps/desktop/dist-electron/researchbase.mcpb');
  it.skipIf(!fs.existsSync(built))('reads the script of the extension build.mjs made', () => {
    const script = storedEntry(new Uint8Array(fs.readFileSync(built)), SCRIPT_IN_EXTENSION);
    expect(script).not.toBeNull();
    expect(new TextDecoder().decode(script!)).toContain('mcp-connection.json');
  });
});
