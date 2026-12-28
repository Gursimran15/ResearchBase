/// <reference types="node" />
import { expect, test } from '@playwright/test';
import { getCurrentFuseWire, FuseState, FuseV1Options } from '@electron/fuses';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { appDir, ended, RELEASE_ON_MAC, removeDir, stopProgram, tempData } from './launch';

// The release build cannot be driven by Playwright (its inspector fuse is off), so it is checked from outside:
// fuses read back from the binary, Node mode and inspector refused, and a real start that creates the database.
// Paths of this platform's packaged builds (review M1-15: not Windows-only).
const variantDir = (variant: string) => {
  const root = path.join(appDir, 'release', variant);
  const sub = fs.existsSync(root) ? fs.readdirSync(root).find((d) => d.startsWith('ResearchBase-')) : undefined;
  return sub ? path.join(root, sub) : path.join(root, 'missing');
};
const exeIn = (dir: string) => path.join(dir, process.platform === 'win32' ? 'ResearchBase.exe' : process.platform === 'darwin' ? 'ResearchBase.app/Contents/MacOS/ResearchBase' : 'researchbase');
const asarIn = (dir: string) => path.join(dir, process.platform === 'darwin' ? 'ResearchBase.app/Contents/Resources' : 'resources', 'app.asar');
const releaseExe = exeIn(variantDir('release'));

const portOpen = (port: number) => new Promise<boolean>((resolve) => {
  const s = net.connect(port, '127.0.0.1');
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});

// Each program is ended by stopProgram (launch.ts): SIGTERM, then SIGKILL after 15 s, logged when needed.
const stop = (child: ReturnType<typeof spawn>, dir?: string) => stopProgram(child, 'release', dir ? path.join(dir, 'logs', 'researchbase.log') : undefined);

test.describe('release build (all fuses set)', () => {
  test.skip(process.env.RB_PACKAGED !== '1', 'packaged release build only');

  test('fuses read back from the binary', async () => {
    const wire = await getCurrentFuseWire(process.platform === 'darwin' ? path.join(variantDir('release'), 'ResearchBase.app') : releaseExe);
    const on = (o: FuseV1Options) => wire[o] === FuseState.ENABLE;
    expect({
      runAsNode: on(FuseV1Options.RunAsNode), nodeOptions: on(FuseV1Options.EnableNodeOptionsEnvironmentVariable), inspect: on(FuseV1Options.EnableNodeCliInspectArguments),
      cookieEncryption: on(FuseV1Options.EnableCookieEncryption), asarIntegrity: on(FuseV1Options.EnableEmbeddedAsarIntegrityValidation), onlyAsar: on(FuseV1Options.OnlyLoadAppFromAsar),
      fileProtocol: on(FuseV1Options.GrantFileProtocolExtraPrivileges), v8Snapshot: on(FuseV1Options.LoadBrowserProcessSpecificV8Snapshot),
    }).toEqual({ runAsNode: false, nodeOptions: false, inspect: false, cookieEncryption: true, asarIntegrity: true, onlyAsar: true, fileProtocol: false, v8Snapshot: false });
  });

  test('the release and test builds carry the same application archive', () => {
    const hash = (variant: string) => createHash('sha256').update(fs.readFileSync(asarIn(variantDir(variant)))).digest('hex');
    expect(hash('release')).toBe(hash('test'));
  });

  test('ELECTRON_RUN_AS_NODE does not turn the application into Node', async () => {
    const dir = tempData();
    try {
      // Not spawnSync: it blocks the worker, and with it the test's limit, until the program has ended (see stop()).
      // The code is a script whose path comes before any switch: Node stops reading its options at a script's name, so
      // a build that had become Node would run it whatever follows; after `-e`, a switch is refused as a bad option
      // before any code runs, and the check could not fail (review R5-7a-h-01: "bad option", exit 9, confirmed).
      const script = path.join(dir, 'node-ran.js');
      fs.writeFileSync(script, 'process.stdout.write("NODE_RAN")');
      const child = spawn(releaseExe, [script, ...RELEASE_ON_MAC], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', RB_DATA_DIR: dir, RB_HIDDEN: '1' } });
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (d: Buffer) => { stdout += String(d); });
      child.stderr?.on('data', (d: Buffer) => { stderr += String(d); });
      try {
        await ended(child, 8000);
      } finally {
        await stop(child, dir);
      }
      expect(stderr).not.toContain('bad option');
      expect(stdout).not.toContain('NODE_RAN');
    } finally { removeDir(dir); }
  });

  test('starts, the core creates the database, and --inspect opens no port', async () => {
    const dir = tempData();
    const started = Date.now();
    const child = spawn(releaseExe, ['--inspect=9339', ...RELEASE_ON_MAC], { stdio: 'ignore', env: { ...process.env, RB_DATA_DIR: dir, RB_HIDDEN: '1' } });
    try {
      await expect.poll(() => fs.existsSync(path.join(dir, 'data', 'workspaces')) && fs.readdirSync(path.join(dir, 'data', 'workspaces')).length === 1, { timeout: 20_000 }).toBe(true);
      console.log(`[release] start to personal workspace created: ${Date.now() - started} ms`);
      const open = await new Promise<boolean>((resolve) => {
        const s = net.connect(9339, '127.0.0.1');
        s.once('connect', () => { s.destroy(); resolve(true); });
        s.once('error', () => resolve(false));
      });
      expect(open).toBe(false);
      expect(child.exitCode).toBeNull();
    } finally {
      await stop(child, dir);
      removeDir(dir);
    }
  });

  test('refuses to start with a remote-debugging switch, and the port stays closed (review M1-05, scenario 1)', async () => {
    const dir = tempData();
    const child = spawn(releaseExe, ['--remote-debugging-port=9340', ...RELEASE_ON_MAC], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, RB_DATA_DIR: dir, RB_HIDDEN: '1' } });
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => { stderr += String(d); });
    try {
      let everOpen = false;
      const until = Date.now() + 8000;
      while (Date.now() < until && child.exitCode === null) {
        everOpen ||= await portOpen(9340);
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(everOpen).toBe(false);
      expect(child.exitCode).toBe(2);
      expect(stderr).toContain('remote debugging is not available');
      expect(fs.existsSync(path.join(dir, 'data'))).toBe(false);
    } finally {
      await stop(child, dir);
      removeDir(dir);
    }
  });

  test('without RB_DATA_DIR the data goes to the local, not the roaming, application-data folder (scenario 5)', async () => {
    test.skip(process.platform !== 'win32', 'LOCALAPPDATA and APPDATA are Windows folders');
    const local = tempData();
    const roaming = tempData();
    const env = { ...process.env, LOCALAPPDATA: local, APPDATA: roaming, RB_HIDDEN: '1' } as Record<string, string>;
    delete env.RB_DATA_DIR;
    const child = spawn(releaseExe, [], { stdio: 'ignore', env });
    try {
      const ws = path.join(local, 'ResearchBase', 'data', 'workspaces');
      await expect.poll(() => fs.existsSync(ws) && fs.readdirSync(ws).length === 1, { timeout: 20_000 }).toBe(true);
      expect(fs.existsSync(path.join(local, 'ResearchBase', 'data', 'app.db'))).toBe(true);
      expect(fs.readdirSync(roaming)).toEqual([]);
    } finally {
      await stop(child);
      removeDir(local);
      removeDir(roaming);
    }
  });
});

/**
 * Review M2-01: TC-PERF-02's start-up and idle memory on the release executable itself, with no driver attached,
 * measured from outside. Start-up: from spawning the process to the log line main writes when the interface has
 * rendered the shell with the first projection (its own clock: process uptime). Idle memory: private bytes of every
 * process of the application, two minutes after start. The library is seeded first, so its files are in the file
 * cache: a warm start. Windows only (process tree and private bytes via PowerShell).
 */
test.describe('release build measurement (TC-PERF-02)', () => {
  test.skip(process.env.RB_PACKAGED !== '1' || process.env.RB_PERF !== '1' || process.platform !== 'win32', 'packaged release build, RB_PERF=1, Windows');
  test.setTimeout(900_000);

  test('start-up to the shell and idle memory with the target library', async () => {
    const { LocalCore } = await import('../../../../packages/core/src/service/localCore');
    const { seedLargeLibrary } = await import('../../../../packages/core/src/perf/seed');
    const dir = tempData();
    try {
      const seeding = await LocalCore.open({ dataDir: path.join(dir, 'data') });
      await seedLargeLibrary(seeding, Number(process.env.RB_PERF_WORKS ?? 10_000), Number(process.env.RB_PERF_ANNOTATIONS ?? 50_000));
      await seeding.updateSettings({ onboarded: true });
      seeding.close();
      const logFile = path.join(dir, 'logs', 'researchbase.log');
      const shownTimes = () => (fs.existsSync(logFile) ? [...fs.readFileSync(logFile, 'utf8').matchAll(/startup: shell shown (\d+) ms/g)].map((m) => Number(m[1])) : []);
      const starts: { wallMs: number; uptimeMs: number }[] = [];
      let idle: { processes: number; privateMB: number; workingSetMB: number; byName: Record<string, number> } | null = null;
      for (let run = 0; run < 3; run++) {
        const before = shownTimes().length;
        const t0 = Date.now();
        const child = spawn(releaseExe, [], { stdio: 'ignore', env: { ...process.env, RB_DATA_DIR: dir, RB_HIDDEN: '0' } });
        try {
          await expect.poll(() => shownTimes().length, { timeout: 120_000, intervals: [50] }).toBe(before + 1);
          starts.push({ wallMs: Date.now() - t0, uptimeMs: shownTimes().at(-1)! });
          if (run === 2) {
            await new Promise((r) => setTimeout(r, Math.max(0, 120_000 - (Date.now() - t0))));
            const ps = `$root=${child.pid}; $all=Get-CimInstance Win32_Process; $ids=@($root); do { $n=$ids.Count; $ids += @($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object { $_.ProcessId }) } while ($ids.Count -ne $n); Get-Process -Id $ids | Select-Object Id,ProcessName,PrivateMemorySize64,WorkingSet64 | ConvertTo-Json`;
            const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 60_000 });
            const rows = ([] as { Id: number; ProcessName: string; PrivateMemorySize64: number; WorkingSet64: number }[]).concat(JSON.parse(out.stdout));
            const mb = (n: number) => Math.round(n / 1048576);
            idle = {
              processes: rows.length, privateMB: mb(rows.reduce((n, r) => n + r.PrivateMemorySize64, 0)), workingSetMB: mb(rows.reduce((n, r) => n + r.WorkingSet64, 0)),
              byName: Object.fromEntries(rows.map((r) => [`${r.ProcessName}-${r.Id}`, mb(r.PrivateMemorySize64)])),
            };
          }
        } finally {
          await stop(child);
        }
      }
      const result = { build: 'packaged release variant, no driver attached', warmStart: true, platform: `${process.platform}-${process.arch}`, starts, idleAfter120s: idle };
      console.log(`TC-PERF-02-release ${JSON.stringify(result)}`);
      const outDir = path.join(appDir, 'test-results', 'perf');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'tc-perf-02-release.json'), JSON.stringify(result, null, 2));
      expect(starts).toHaveLength(3);
    } finally {
      removeDir(dir);
    }
  });
});
