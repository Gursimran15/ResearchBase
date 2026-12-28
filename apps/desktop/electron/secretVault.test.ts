import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aiKeyName } from '@researchbase/core/service/ai';
import { webSearch } from '@researchbase/core/adapters/webSearch';
import { discoveryKeyName } from '@researchbase/core/adapters/scholarly';
import { SecretVault, type Protector } from './secretVault';

const A = 'server-session:https://lab.example.org';
const B = 'server-session:http://127.0.0.1:8787';
let dir: string;
let file: string;
let logged: string[];
/** Not a real protection: it only makes the kept text differ from the value, and can be switched off. */
const protector = (on = { value: true }, mark = 'k1:'): Protector => ({
  available: () => on.value,
  encrypt: (t) => Buffer.from(mark + [...t].reverse().join('')),
  decrypt: (d) => {
    const t = d.toString();
    if (!t.startsWith(mark)) throw new Error('another key');
    return [...t.slice(mark.length)].reverse().join('');
  },
});
const vault = (p: Protector) => new SecretVault(file, p, (t) => logged.push(t));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-vault-'));
  file = path.join(dir, 'secrets.json');
  logged = [];
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('kept sign-ins', () => {
  it('has a place for every name the core gives to a key', () => {
    const v = vault(protector());
    for (const name of [aiKeyName('https://models.example'), webSearch({ kind: 'brave', address: '' })!.keyName, webSearch({ kind: 'searxng', address: 'http://127.0.0.1:8888' })!.keyName, 'cloud-session:https://login.microsoftonline.com', 'backup-key:personal-library', 'server-preps', discoveryKeyName('openalex'), discoveryKeyName('semanticscholar')]) {
      v.set(name, 'synthetic');
      expect(v.get(name), name).toBe('synthetic');
    }
  });

  it('outlast a restart, encrypted on disk, each server its own', () => {
    const v = vault(protector());
    v.set(A, 'token-for-a');
    v.set(B, 'token-for-b');
    v.set(A, 'token-for-a-2');
    const again = vault(protector());
    expect([again.get(A), again.get(B)]).toEqual(['token-for-a-2', 'token-for-b']);
    expect(fs.readFileSync(file, 'utf8')).not.toMatch(/token-for/);
    again.delete(A);
    expect([vault(protector()).get(A), vault(protector()).get(B)]).toEqual([null, 'token-for-b']);
    expect(fs.readdirSync(dir)).toEqual(['secrets.json']);
  });

  it('without the system’s protection nothing is written, and one kept earlier does not come back', () => {
    const on = { value: true };
    vault(protector(on)).set(A, 'older');
    on.value = false;
    const v = vault(protector(on));
    expect(v.lasting).toBe(false);
    expect(v.get(A)).toBeNull();
    v.set(A, 'this run only');
    expect(v.get(A)).toBe('this run only');
    expect(fs.readFileSync(file, 'utf8')).not.toContain(Buffer.from('this run only').toString('base64'));
    on.value = true;
    expect(vault(protector(on)).get(A)).toBeNull();
  });

  it('a file from another account, or a damaged one, means signing in again, not a failure', () => {
    vault(protector()).set(A, 'token-for-a');
    const other = vault(protector(undefined, 'k2:'));
    expect(other.get(A)).toBeNull();
    fs.writeFileSync(file, '{"v":1,"items":');
    expect(other.get(A)).toBeNull();
    other.set(A, 'new');
    expect(other.get(A)).toBe('new');
    expect(logged).toHaveLength(3);
    expect(logged.join()).not.toMatch(/token|lab\.example/);
  });

  it('is kept although another program holds the file for a moment; any other failure is told at once', () => {
    const fail = (code: string, times: number) => {
      let n = 0;
      const rename = ((a: string, b: string) => { if (n++ < times) throw Object.assign(new Error(code), { code }); fs.renameSync(a, b); }) as typeof fs.renameSync;
      return { v: new SecretVault(file, protector(), (t) => logged.push(t), rename), tries: () => n };
    };
    const held = fail('EPERM', 3);
    held.v.set(A, 'kept');
    expect([held.tries(), vault(protector()).get(A)]).toEqual([4, 'kept']);
    const full = fail('ENOSPC', 99);
    expect(() => full.v.set(A, 'lost')).toThrow('ENOSPC');
    expect([full.tries(), vault(protector()).get(A)]).toEqual([1, 'kept']);
    const never = fail('EBUSY', 99);
    expect(() => never.v.set(A, 'lost')).toThrow('EBUSY');
    expect(never.tries()).toBe(7);
  });

  it('has the system’s key made at the start, without writing anything, and a failure there stops nothing', () => {
    let made = 0;
    const p = protector();
    vault({ ...p, encrypt: (t) => { made++; return p.encrypt(t); } }).prepare();
    expect(made).toBe(1);
    vault({ ...p, available: () => false, encrypt: () => { made++; throw new Error('unavailable'); } }).prepare();
    expect(made).toBe(1);
    expect(() => vault({ ...p, encrypt: () => { throw new Error('locked'); } }).prepare()).not.toThrow();
    expect(logged).toHaveLength(1);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('keeps nothing but a server’s session and a model server’s key, of bounded size', () => {
    const v = vault(protector());
    const key = 'ai-key:http://localhost:11434';
    v.set(key, 'synthetic');
    expect(v.get(key)).toBe('synthetic');
    v.delete(key);
    expect(v.get(key)).toBeNull();
    fs.rmSync(file, { force: true });
    for (const k of ['', '__proto__', 'server-session:file:///x', `${A}/path`, 'other:https://lab.example.org', 'ai-key:https://api.example.com/v1', 'ai-key:', 'cloud-session:', 'cloud-session:https://login.microsoftonline.com/common', 'backup-key:other', 'backup-key:https://x.example', 'discovery-key:crossref', 'discovery-key:openalex2']) expect(() => v.set(k, 'x'), k).toThrow();
    expect(() => v.set(A, '')).toThrow();
    expect(() => v.set(A, 'x'.repeat(9_000))).toThrow();
    expect(fs.existsSync(file)).toBe(false);
  });
});
