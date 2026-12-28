import fs from 'node:fs';
import type { BackupPlace, MakePlace } from '@researchbase/core/service/backupPlace';
import { Graph, part, sleep } from './graph';
import { MicrosoftSession, registrationProblem, signInToMicrosoft, type Kept, type SignInOptions } from './signIn';

/**
 * A person's OneDrive as a place for copies of their backups (REQ-MS-01): the application's own folder there and nothing
 * else of the drive, which is also all that the permission reaches.
 */
const KEPT = 'cloud-session:https://login.microsoftonline.com';
const FOLDER = 'me/drive/special/approot';

export const oneDriveWith = (wait: typeof sleep): MakePlace => (o): BackupPlace => {
  const signIn = (): SignInOptions => ({ registration: o.registration(), gateway: o.gateway, openBrowser: o.openBrowser });
  const store = {
    get: async (): Promise<Kept | null> => {
      try {
        const v = JSON.parse((await o.secrets.get(KEPT)) ?? 'null') as Partial<Kept> | null;
        return typeof v?.refreshToken === 'string' ? { refreshToken: v.refreshToken, account: typeof v.account === 'string' ? v.account : null } : null;
      } catch {
        return null;
      }
    },
    set: async (v: Kept | null) => { await (v ? o.secrets.set(KEPT, JSON.stringify(v)) : o.secrets.delete(KEPT)); },
  };
  const session = new MicrosoftSession(signIn, store);
  const graph = new Graph({ gateway: o.gateway, links: o.links, token: (refused) => session.token(refused), sleep: wait });
  const item = (id: string) => `me/drive/items/${part(id)}`;
  const folder = async (signal: AbortSignal) => item((await graph.item(`${FOLDER}?$select=id,name,size`, signal)).id);
  return {
    problem: registrationProblem,
    signIn: async (signal) => {
      const t = await signInToMicrosoft(signIn(), signal);
      await session.signedIn(t);
      return { account: t.account };
    },
    signOut: () => session.signOut(),
    signedIn: async () => (await store.get()) !== null,
    list: async (signal) => graph.children(await folder(signal), signal),
    put: async (name, file, { signal, sent }) => {
      const h = await fs.promises.open(file, 'r');
      try {
        const { size } = await h.stat();
        return await graph.upload(`${await folder(signal)}:/${part(name)}`, name, size, async (at, n) => {
          const b = new Uint8Array(n);
          for (let have = 0; have < n;) {
            const { bytesRead } = await h.read(b, have, n - have, at + have);
            if (!bytesRead) return b.subarray(0, have);
            have += bytesRead;
          }
          return b;
        }, { signal, sent });
      } finally {
        await h.close();
      }
    },
    get: async (id, into, { signal, got }) => {
      const h = await fs.promises.open(into, 'wx');
      try {
        let at = 0;
        await graph.download(item(id), async (p) => {
          await h.writeFile(p);
          got((at += p.byteLength));
        }, { signal });
      } finally {
        await h.close();
      }
    },
    remove: async (id, signal) => { await graph.remove(item(id), signal); },
  };
};
export const oneDrive: MakePlace = oneDriveWith(sleep);
