import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { readSettings } from '../settings';
import { nodeClientKey, proxiedClientKey } from './clientKey';
import { openServer } from '../bootstrap';
import { DATA } from './admin';
import { FileLedger } from './fileLedger';
import { openFileStore } from './fileStore';
import { loadOrCreateKeyFile } from './keyFile';
import { SqliteDb } from './sqliteDb';

/**
 * Starts the group server on this computer (docs/V02_PLAN.md): `RB_SERVER_DATA` (a folder, created if needed, holding
 * `server.sqlite`, `server-key.json` and `files/`; required) and
 * `RB_SERVER_PORT` (default 8787). Sign-in needs `RB_SERVER_OIDC_ISSUER` and `RB_SERVER_OIDC_CLIENT_ID`, the group's
 * OpenID provider and the desktop application's client identifier there (D-41); without them the server answers that
 * sign-in is not set up. `RB_SERVER_PUBLIC_ORIGIN` is the address desktops connect to (default
 * `http://127.0.0.1:<port>`), which every sign-in is bound to (review M14-01). It listens on 127.0.0.1 only; exposing it to a network is a deployment step that needs TLS in
 * front of it (docs/SELF_HOSTING.md). Sign-in attempts are counted per client address as the socket gives it; with
 * `RB_SERVER_PROXY=1`, as the web server in front of it on this machine names it.
 *
 * The files lie in `files/`, or with `RB_SHAREPOINT_DRIVE` in a SharePoint library (`fileStore.ts`).
 *
 * `RB_SERVER_LEDGER` is the file of the access ledger (default `access-ledger.json` in the data folder; best on another
 * disk, ADR 0022). With a command (`backup`, `restore`, …; `admin.ts`) it does that instead of serving.
 */
export async function startServer(env: NodeJS.ProcessEnv): Promise<{ origin: string; listening: string; stop: (exit?: boolean) => Promise<void> }> {
  const data = env.RB_SERVER_DATA;
  if (!data) throw new Error('Set RB_SERVER_DATA to the folder that holds the server’s database and files.');
  const port = Number(env.RB_SERVER_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    // Port 0 (any free port) cannot work: sign-ins are bound to the address desktops use, which must be known (M15-04).
    throw new Error('RB_SERVER_PORT must be a port number from 1 to 65535.');
  }
  fs.mkdirSync(data, { recursive: true });
  const db = new SqliteDb(path.join(data, DATA.database));
  const keys = await loadOrCreateKeyFile(path.join(data, DATA.key));
  const log = (line: string) => process.stderr.write(`${new Date().toISOString()} ${line}\n`);
  // On this computer, desktops connect to its loopback address.
  const settings = readSettings(env, log, `http://127.0.0.1:${port}`);
  const proxy = env.RB_SERVER_PROXY?.trim();
  if (proxy && proxy !== '1') throw new Error('RB_SERVER_PROXY: 1, when a web server on this machine passes every request on, or nothing.');
  if (!env.RB_SERVER_LEDGER) log('the access ledger lies beside the database and would be lost with it: set RB_SERVER_LEDGER to a file on another disk');
  const blobs = await openFileStore(data, env, log);
  const { app, ledger, tidy } = await openServer({
    ledger: new FileLedger(env.RB_SERVER_LEDGER ?? path.join(data, DATA.ledger)),
    db, blobs, keys, log, ...settings, clientKey: proxy ? proxiedClientKey : nodeClientKey,
  });
  const server = await new Promise<ReturnType<typeof serve>>((ok, fail) => {
    const s = serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, () => ok(s));
    s.once('error', (e: NodeJS.ErrnoException) => fail(e.code === 'EADDRINUSE' ? new Error(`Port ${port} is taken by another program. Stop it, or set RB_SERVER_PORT to another port.`) : e));
  }).catch(async (e: unknown) => {
    // Nothing stays open in the folder of a server that did not start.
    await ledger?.close().catch(() => undefined);
    db.close();
    throw e;
  });
  const tidied = () => tidy().catch((e: unknown) => log(`old records could not be removed: ${e instanceof Error ? e.name : typeof e}`));
  void tidied();
  const daily = setInterval(() => void tidied(), 86_400_000).unref();
  // By a signal the process ends; a program that started the server in itself (a test of the trial) goes on.
  const stop = (exit = true) => new Promise<void>((done) => server.close(() => {
    clearInterval(daily);
    void ledger?.close().catch(() => log('the access ledger could not be written at the end')).finally(() => { db.close(); if (exit) process.exit(0); done(); });
  }) && void (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.());
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
  return { origin: settings.origin, listening: `http://127.0.0.1:${port}`, stop };
}
