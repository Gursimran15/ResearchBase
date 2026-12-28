import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { serverProofText } from '@researchbase/domain/keyAccounts';
import { DeviceKeys } from './deviceKeys';
import { answerHost, HostClient, signInPage, type HostRequest } from './hostRequests';
import type { Protector } from './secretVault';

/** Both sides joined as the two processes' channel joins them, with copies passing between. */
function joined(over: Partial<Parameters<typeof answerHost>[1]> = {}) {
  const kept = new Map<string, string>();
  const logged: string[] = [];
  /** Every attempt, whatever it was given. */
  const opened: string[] = [];
  const host = {
    secrets: { get: (k: string) => kept.get(k) ?? null, set: (k: string, v: string) => { kept.set(k, v); }, delete: (k: string) => { kept.delete(k); } },
    openBrowser: async (u: URL) => { opened.push(String(u)); return true; },
    chooseFolder: async (): Promise<string | null> => 'D:\\copies',
    log: (t: string) => { logged.push(t); },
    ...over,
  };
  const client: HostClient = new HostClient((m) => { void answerHost(structuredClone(m), host).then((a) => client.take(structuredClone(a))); });
  return { client, kept, logged, opened };
}

describe('what the core asks of the main process', () => {
  it('keeps, gives and forgets a secret, each answer to its own question', async () => {
    const { client, kept } = joined();
    await client.secrets.set('a', '1');
    await client.secrets.set('b', '2');
    expect(await Promise.all([client.secrets.get('b'), client.secrets.get('a'), client.secrets.get('c')])).toEqual(['2', '1', null]);
    await client.secrets.delete('a');
    expect([...kept.keys()]).toEqual(['b']);
  });

  it('gives the folder the person chose, or nothing', async () => {
    expect(await joined().client.chooseFolder()).toBe('D:\\copies');
    expect(await joined({ chooseFolder: async () => null }).client.chooseFolder()).toBeNull();
  });

  it('opens a sign-in page only at a safe address, and says when the person declined', async () => {
    const { client, opened } = joined();
    expect(await client.openSignInPage('https://login.example.org/authorize?state=s')).toBe(true);
    expect(opened).toEqual(['https://login.example.org/authorize?state=s']);
    for (const bad of ['file:///C:/x', 'javascript:alert(1)', 'http://login.example.org/', 'https://u:p@login.example.org/', 'ms-settings:privacy', 'http://127.0.0.1.example.org/', 'no address']) {
      expect(signInPage(bad), bad).toBeNull();
      await expect(client.openSignInPage(bad), bad).rejects.toThrow();
    }
    expect(opened).toHaveLength(1);
    expect(signInPage('http://127.0.0.1:9000/auth')?.port).toBe('9000');
    expect(await joined({ openBrowser: async () => false }).client.openSignInPage('https://login.example.org/')).toBe(false);
  });

  it('M23-09: giving the sign-in up ends the question, and an “Open” that comes too late opens nothing', async () => {
    let asked = 0;
    let closed = 0;
    const question = (_u: URL, signal: AbortSignal) => new Promise<boolean>((r) => { asked++; signal.addEventListener('abort', () => { closed++; r(false); }); });
    const { client, logged } = joined({ openBrowser: question });
    const given = new AbortController();
    const first = client.openSignInPage('https://login.example.org/', given.signal);
    const other = client.openSignInPage('https://other.example.org/');
    await vi.waitFor(() => expect(asked).toBe(2));
    given.abort();
    expect(await first).toBe(false);
    // Only its own question.
    expect(closed).toBe(1);
    expect(await Promise.race([other, Promise.resolve('still asked')])).toBe('still asked');
    expect(await client.openSignInPage('https://login.example.org/', given.signal)).toBe(false);
    expect([asked, logged]).toEqual([2, []]);
  });

  it('a failure is told as one, and its text, which may hold a secret, is neither logged nor sent back', async () => {
    const { client, logged } = joined({ secrets: { get: () => null, set: (_k, v) => { throw new Error(`disk full while writing ${v}`); }, delete: () => {} } });
    await expect(client.secrets.set('a', 'the-secret')).rejects.toThrow('This computer could not do that.');
    expect(logged).toHaveLength(1);
    expect(logged[0]).not.toContain('the-secret');
  });

  it('this computer’s keys through the channel: each request answered, a refusal with its code only, and no answer carries a private key (review R4-W5S2-07)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-host-keys-'));
    try {
      const protector: Protector = { available: () => true, encrypt: (t) => Buffer.from('k1:' + Buffer.from(t).toString('base64')), decrypt: (d) => { const x = d.toString(); if (!x.startsWith('k1:')) throw new Error('not ours'); return Buffer.from(x.slice(3), 'base64').toString(); } };
      const keys = new DeviceKeys(dir, protector, () => {});
      const answers: unknown[] = [];
      const host = { secrets: { get: () => null, set: () => {}, delete: () => {} }, openBrowser: async () => true, chooseFolder: async () => null, log: () => {}, keys };
      const client: HostClient = new HostClient((m) => { void answerHost(structuredClone(m), host).then((a) => { answers.push(a); client.take(structuredClone(a)); }); });
      const k = client.deviceKey;
      const pair = crypto.generateKeyPairSync('ed25519');
      const serverKey = (pair.publicKey.export({ format: 'jwk' }) as { x: string }).x;
      const at = 'https://group.example.org';
      expect([await k.available(), await k.readable(), await k.publicKey(serverKey)]).toEqual([true, true, null]);
      const commitment = await k.commit(serverKey);
      expect(commitment).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const value = await k.proofValue(at, serverKey);
      const proof = crypto.sign(null, Buffer.from(serverProofText(at, value)), pair.privateKey).toString('base64url');
      const signed = await k.sign({ origin: at, serverKey, proof, challenge: 'a-challenge', create: false });
      expect(signed).toMatchObject({ publicKey: await k.publicKey(serverKey) });
      // A second signature with the same proof: refused, with its code, which the core turns into words.
      await expect(k.sign({ origin: at, serverKey, proof, challenge: 'a-challenge', create: false })).rejects.toMatchObject({ code: 'no-proof', message: 'This computer could not do that.' });
      await k.bind(serverKey, commitment, 'w'.repeat(22), 'm'.repeat(22));
      expect(await k.value(serverKey, 'w'.repeat(22), 'm'.repeat(22))).toMatch(/^[A-Za-z0-9_-]{43}$/);
      await k.setSession(serverKey, 's'.repeat(22));
      expect(await k.lastSession(serverKey)).toBe('s'.repeat(22));
      // Start again is refused while the keys can be read; with both copies unreadable it sets them aside.
      await expect(k.startAgain()).rejects.toMatchObject({ code: 'invalid' });
      for (const f of ['device-keys.bin', 'device-keys.bin.prev']) fs.writeFileSync(path.join(dir, f), 'k2:another account');
      expect(await k.readable()).toBe(false);
      await expect(k.commit(serverKey)).rejects.toMatchObject({ code: 'unreadable' });
      await k.startAgain();
      expect(await k.readable()).toBe(true);
      // No answer, of any request, carries the private key.
      const text = JSON.stringify(answers);
      expect(text).not.toMatch(/privateKey|MC4CAQAwBQYDK2Vw/);
      await k.forget(serverKey);
      expect(await k.publicKey(serverKey)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores what is no answer, an answer to nothing, and a request it does not know', async () => {
    const { client, logged } = joined();
    for (const m of [null, 'x', { type: 'init' }, { type: 'host:answer' }]) expect(client.take(m)).toBe(false);
    expect(client.take({ type: 'host:answer', id: 99, ok: true, value: 'x' })).toBe(true);
    const a = await answerHost({ type: 'host', id: 5, op: 'shell:run', key: 'x' } as unknown as HostRequest, { secrets: { get: () => 'x', set: () => {}, delete: () => {} }, openBrowser: async () => true, chooseFolder: async () => null, log: (t) => logged.push(t) });
    expect(a).toEqual({ type: 'host:answer', id: 5, ok: false });
  });
});
