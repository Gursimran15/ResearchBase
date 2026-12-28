/// <reference types="node" />
/**
 * A group for the tutorials: the real group server of this repository, run on this computer (loopback only), and the
 * steps a person takes in the window to create, invite, join and approve. Used where a video's subject is what comes
 * after (video 10); video 13 shows the same steps on camera.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { repoRoot, type Actor } from './director.ts';

const SERVER = path.join(repoRoot, 'packages', 'server', 'dist', 'server.mjs');

export interface LocalServer {
  origin: string;
  /** Stops the server and forgets its data. */
  stop(): void;
  /** Stops it as if the computer it runs on went off, keeping its data; `resume` starts it again at the same address. */
  pause(): Promise<void>;
  resume(): Promise<void>;
}

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise((ok) => s.close(ok));
  return port;
}

/**
 * Starts the group server on 127.0.0.1 with sign-in by key; `creatorHash` is the SHA-256 of the creator's code. With
 * `filesFolder`, the server keeps its files in that folder, as in a folder Google Drive or OneDrive synchronizes (the
 * hybrid, ADR 0058 §7), with a key made by its own `backup-key` command outside it.
 */
export async function startLocalServer(creatorHash: string, opts: { filesFolder?: string } = {}): Promise<LocalServer> {
  if (!fs.existsSync(SERVER)) throw new Error('build the server first: npm run build -w @researchbase/server');
  const port = await freePort();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-tutorial-server-'));
  const hybrid: Record<string, string> = {};
  if (opts.filesFolder) {
    const keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-tutorial-key-')), 'files.key');
    const made = spawnSync(process.execPath, [SERVER, 'backup-key', keyFile], { encoding: 'utf8' });
    if (made.status !== 0) throw new Error(`backup-key failed: ${made.stderr}`);
    fs.mkdirSync(opts.filesFolder, { recursive: true });
    Object.assign(hybrid, { RB_FILES_FOLDER: opts.filesFolder, RB_FILES_KEY_FILE: keyFile });
  }
  let child: ChildProcess | null = null;
  const run = async () => {
    let log = '';
    child = spawn(process.execPath, [SERVER], {
      env: { ...process.env, RB_SERVER_DATA: data, RB_SERVER_PORT: String(port), RB_SIGN_IN: 'key', RB_CREATOR_CODE: creatorHash, ...hybrid },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const s of [child.stdout, child.stderr]) s!.on('data', (b: Buffer) => { log += String(b); });
    await expect.poll(() => log, { timeout: 20_000 }).toContain('listening');
  };
  const halt = async () => {
    const c = child as ChildProcess | null;
    if (!c || c.exitCode !== null || c.signalCode !== null) return;
    const gone = new Promise((r) => c.once('exit', r));
    c.kill();
    await gone;
  };
  await run();
  return {
    origin: `http://127.0.0.1:${port}`,
    stop: () => { const c = child as ChildProcess | null; if (c && c.exitCode === null) c.kill(); setTimeout(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 }), 1000); },
    pause: halt,
    resume: run,
  };
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export async function toGroups(a: Actor): Promise<void> {
  // Through the actor, so the cursor goes there on screen and the area counts as shown (COVERAGE.md).
  await a.click(a.page.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: /^Sync and storage/ }), { settle: 600 });
  await expect(a.page.getByRole('heading', { name: 'Groups' })).toBeVisible();
}

export const groupRow = (a: Actor, name: string) => a.page.getByRole('listitem').filter({ hasText: name }).first();

/** The owner creates the group at a server they were given a creator's code for. */
export async function createGroup(a: Actor, origin: string, group: string, code: string, person: string): Promise<void> {
  await toGroups(a);
  await a.page.getByRole('button', { name: 'Create a group on a server' }).click();
  const c = a.page.getByRole('dialog', { name: 'Create a group' });
  await c.getByLabel('Server address').fill(origin);
  await c.getByLabel('Name of the group').fill(group);
  await c.getByRole('button', { name: 'Continue' }).click();
  await c.getByLabel('Creator’s code').fill(code);
  await c.getByLabel('Your name, as the group will see it').fill(person);
  await c.getByRole('button', { name: 'Create' }).click();
  await expect(c).toBeHidden({ timeout: 30_000 });
  await expect(groupRow(a, group).getByText('Joined')).toBeVisible({ timeout: 30_000 });
}

export async function invite(owner: Actor, group: string): Promise<string> {
  await groupRow(owner, group).getByRole('button', { name: 'Members and projects…' }).click();
  const admin = owner.page.getByRole('dialog', { name: new RegExp(group) });
  await admin.getByRole('button', { name: 'Make an invitation' }).click();
  const link = await admin.getByLabel('Invitation link, shown only now').inputValue();
  await admin.getByRole('button', { name: 'Close' }).first().click();
  return link;
}

/** The member joins with the link; returns the check code their screen shows. */
export async function join(member: Actor, link: string, group: string, person: string): Promise<string> {
  await toGroups(member);
  await member.page.getByRole('button', { name: 'Join with an invitation' }).click();
  const j = member.page.getByRole('dialog', { name: 'Join a group' });
  await j.getByLabel('Invitation link').fill(link);
  await j.getByRole('button', { name: 'Continue' }).click();
  await j.getByLabel('Your name, as the group will see it').fill(person);
  await j.getByRole('button', { name: 'Join' }).click();
  await expect(j).toBeHidden({ timeout: 30_000 });
  const row = groupRow(member, group);
  await expect(row.getByText('Waiting for approval')).toBeVisible({ timeout: 30_000 });
  return (await row.locator('strong.mono').innerText()).trim();
}

export async function approve(owner: Actor, group: string, person: string, code: string): Promise<void> {
  await groupRow(owner, group).getByRole('button', { name: 'Members and projects…' }).click();
  const admin = owner.page.getByRole('dialog', { name: new RegExp(group) });
  const row = admin.getByRole('listitem', { name: person });
  await row.getByRole('button', { name: 'Approve…' }).click();
  await row.getByLabel(/read you the check code/).fill(code);
  await row.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(admin.getByRole('status').filter({ hasText: `${person} is a member now.` })).toBeVisible();
  await admin.getByRole('button', { name: 'Close' }).first().click();
}

/** Opens the owner's administration of the group, makes a project everyone sees, and allows files in it. */
export async function projectWithFiles(owner: Actor, group: string, project: string): Promise<void> {
  await groupRow(owner, group).getByRole('button', { name: 'Members and projects…' }).click();
  const admin = owner.page.getByRole('dialog', { name: new RegExp(group) });
  await admin.getByLabel('New project').fill(project);
  await admin.getByRole('button', { name: 'Create the project' }).click();
  await expect(admin.getByRole('list', { name: 'Projects' }).getByRole('listitem', { name: project })).toBeVisible();
  await admin.getByRole('combobox', { name: `Files in ${project}` }).selectOption('any-audience');
  await admin.getByRole('button', { name: `Change whether files may be shared in ${project}` }).click();
  await expect(admin.getByText('Whether files may be shared was changed.')).toBeVisible();
  await admin.getByRole('button', { name: 'Close' }).first().click();
}

export async function exchange(a: Actor): Promise<void> {
  await toGroups(a);
  await a.page.getByRole('button', { name: 'Exchange now' }).click();
  await expect(a.page.getByRole('button', { name: 'Exchange now' })).toBeEnabled({ timeout: 60_000 });
}
