import { PlaceError, type ObjectPlace } from '@researchbase/core/service/backupPlace';
import { AppSession, type AppCredential, type AppRegistration } from './appSignIn';
import { Graph, GraphError, part, sleep } from './graph';
import type { GatewayWith } from './signIn';

/**
 * A library of a SharePoint site as a place for a group server's files (REQ-MS-02, REQ-MS-04). It knows nothing of the
 * group: it is given sealed bytes under names that say nothing (`packages/server/src/node/sealedBlobs.ts`). The library
 * should hold nothing else, and people need no access to it.
 */
export interface SharePointOptions {
  registration: AppRegistration;
  credential: () => AppCredential | Promise<AppCredential>;
  /** The library's identifier in Graph. */
  drive: string;
  gateway: GatewayWith;
  links: GatewayWith;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /**
   * For a server, whose members wait: the longest one operation may take. After it, and when the service asks for quiet,
   * the place does not answer, at once, until that time is over (review M44-07). A command has no such limit.
   */
  limitMs?: number;
}

/** A server does not let a member wait for a pause longer than this. */
const SHORT_WAIT_MS = 5_000;
/** How long an answer of the library itself counts. */
const THERE_MS = 60_000;

/** SharePoint takes longer names only where the whole address stays short enough. */
const NAME_MAX = 250;
/** Much more than one object of a group server; a longer one is none of its. */
const OBJECT_MAX = 64 * 2 ** 20;

export function sharePoint(o: SharePointOptions): ObjectPlace {
  if (!/^[A-Za-z0-9!_.-]{1,200}$/.test(o.drive)) throw new PlaceError('not-set-up', 'This is not the identifier of a library. Copy it from Graph’s list of a site’s libraries; it looks like b!….');
  const session = new AppSession(o);
  const graph = new Graph({ gateway: o.gateway, links: o.links, token: (refused) => session.token(refused), sleep: o.sleep ?? sleep, ...(o.now ? { now: o.now } : {}), ...(o.limitMs ? { longestWaitMs: SHORT_WAIT_MS } : {}) });
  const root = `drives/${part(o.drive)}/root`;
  /** Folders that are there: each is made once, for an upload does not make it. */
  const made = new Set<string>();
  const name = (n: string) => {
    if (!/^[a-z0-9][a-z0-9._-]*[a-z0-9_-]$/.test(n) || n.length > NAME_MAX) throw new Error('not a name for an object');
    return n;
  };
  const inside = (folder: string | null) => (folder === null ? root : `${root}:/${part(name(folder))}`);
  const at = (folder: string | null, n: string) => `${inside(folder)}${folder === null ? ':' : ''}/${part(name(n))}`;
  const unless = <T>(code: string, otherwise: T) => (e: unknown): T => { if (e instanceof GraphError && e.code === code) return otherwise; throw e; };

  const clock = o.now ?? Date.now;
  let thereUntil = 0;
  const noLibrary = () => new GraphError('not-allowed', 'This library does not exist, or the application was not given access to it. Check the identifier, or ask an administrator for access.');
  /**
   * An object is missing only where the library itself answers: one that was deleted with its site, and can be brought
   * back, has lost no file (review M44-05).
   */
  const there = async (signal?: AbortSignal) => {
    if (clock() < thereUntil) return;
    await graph.ask('GET', `${root}?$select=id`, undefined, signal).catch((e: unknown) => { throw e instanceof GraphError && e.code === 'missing' ? noLibrary() : e; });
    thereUntil = clock() + THERE_MS;
  };
  /** One operation within its time. */
  const within = async <T>(f: (signal?: AbortSignal) => Promise<T>): Promise<T> => {
    if (!o.limitMs) return f();
    const signal = AbortSignal.timeout(o.limitMs);
    try {
      return await f(signal);
    } catch (e) {
      throw signal.aborted && e instanceof GraphError && e.code === 'cancelled' ? new GraphError('busy', 'Microsoft did not answer in time. Try again later.') : e;
    }
  };

  const make = async (folder: string, signal?: AbortSignal) => {
    if (made.has(folder)) return;
    await graph.ask('POST', `${root}/children`, { name: name(folder), folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }, signal).then(() => undefined, unless('exists', undefined));
    made.add(folder);
  };
  return {
    list: (folder) => within(async (signal) => {
      const all = await graph.entries(inside(folder), signal).catch(unless('missing', null));
      // The library itself has to be there; a folder in it may not be.
      if (all === null && folder === null) throw noLibrary();
      if (all === null) await there(signal);
      return { files: (all?.files ?? []).map((f) => f.name), folders: all?.folders ?? [] };
    }),
    get: (folder, n) => within(async (signal) => {
      const pieces: Uint8Array[] = [];
      const size = await graph.download(at(folder, n), (p) => { pieces.push(p); }, { most: OBJECT_MAX, ...(signal ? { signal } : {}) }).catch(unless('missing', null));
      if (size === null) {
        await there(signal);
        return null;
      }
      return pieces.length === 1 ? pieces[0]! : new Uint8Array(Buffer.concat(pieces));
    }),
    put: (folder, n, bytes) => within(async (signal) => {
      const send = async () => {
        if (folder !== null) await make(folder, signal);
        await graph.upload(at(folder, n), n, bytes.byteLength, async (from, many) => bytes.subarray(from, from + many), signal ? { signal } : {});
      };
      try {
        await send();
      } catch (e) {
        // The folder was taken away since.
        if (!(e instanceof GraphError) || e.code !== 'missing' || folder === null || !made.delete(folder)) throw e;
        await send();
      }
    }),
    remove: (folder, n) => within(async (signal) => {
      const it = await graph.item(`${at(folder, n)}?$select=id,name,size`, signal).catch(unless('missing', null));
      if (it) await graph.remove(`drives/${part(o.drive)}/items/${part(it.id)}`, signal);
      else await there(signal);
    }),
  };
}
