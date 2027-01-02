/// <reference types="node" />
// Check for updates in the application itself (ADR 0064, REQ-UPD-01 to 03 and 05, TC-UPD-01 to 04). GitHub is a stand-in of
// this test on this computer, answering in the form its API documents, with a release signed by a key the test makes; no
// real service is asked. Only an unpacked build can be given the stand-in, the key and an installation kind; it then
// records what it would install instead of installing. What an installed package does is the rehearsal's (§9.6).
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { manifestFileName, releaseFileName, signatureFileName } from '../../../../packages/domain/src/update/version';
import { appDir, launch, removeDir, tempData } from './launch';
import { releaseStandIn, signedRelease, type ReleaseStandIn } from './updateStandIn';

const PACKAGED = process.env.RB_PACKAGED === '1';

/** The version this build is, and the one the stand-in offers after it. */
const RUNNING = (JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')) as { version: string }).version;
const VERSION = '1.0.0-rc.8';
const NAME = releaseFileName(VERSION, 'windows-installer');
const keys = generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');

let dataDir: string;
let app: ElectronApplication;
let page: Page;
let server: ReleaseStandIn;
/** The installer the release signs, and the bytes the download host serves (another, to try a changed file). */
const signed = Buffer.from(`The installer of ResearchBase ${VERSION}, a stand-in of this test.`);
let served: Buffer;
let asked: string[];

async function start(env: Record<string, string> = {}): Promise<void> {
  ({ app, page } = await launch(dataDir, { RB_TEST_SERVICES_PORT: String(server.port), RB_TEST_UPDATE_TARGET: 'windows-installer', RB_TEST_UPDATE_KEY: publicKey, ...env }));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
}

test.beforeEach(async () => {
  dataDir = tempData();
  served = signed;
  server = await releaseStandIn({ version: VERSION, notes: 'Internal Research Group Reading.\nA check for updates.', files: () => signedRelease(VERSION, { [NAME]: signed }, keys.privateKey, { [NAME]: served }) });
  asked = server.asked;
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  await server.close();
  removeDir(dataDir);
});

const installs = () => app.evaluate(() => (globalThis as unknown as { __rbStats: { updateInstalls: { target: string; file: string }[] } }).__rbStats.updateInstalls);
const updates = () => page.getByTestId('updates');

test('from Help: checks, shows the notes, downloads, backs the library up and hands the checked installer to the main process', async () => {
  test.skip(PACKAGED, 'a packaged build takes no stand-in, key or installation kind');
  await start();
  await page.keyboard.press('F1');
  await page.getByTestId('help-screen').getByRole('button', { name: 'Check for updates' }).click();
  await expect(updates()).toContainText(`ResearchBase ${RUNNING} · Windows, installed with the installer`);
  // Nothing is asked of GitHub until the person checks.
  expect(asked).toEqual([]);
  await updates().getByRole('button', { name: 'Check for updates' }).click();
  const offer = page.getByTestId('update-offer');
  await expect(offer.getByRole('heading', { name: `ResearchBase ${VERSION} is available` })).toBeVisible();
  await expect(offer.getByLabel('What is new')).toHaveText('Internal Research Group Reading.\nA check for updates.');
  expect(asked.filter((a) => a.startsWith('objects.'))).toEqual([`objects.githubusercontent.com/assets/${manifestFileName(VERSION)}`, `objects.githubusercontent.com/assets/${signatureFileName(VERSION)}`]);
  await offer.getByRole('button', { name: /^Download/ }).click();
  await expect(offer.getByText(/the installer replaces this version without uninstalling it/)).toBeVisible();
  expect(fs.readFileSync(path.join(dataDir, 'data', 'updates', NAME))).toEqual(signed);
  await offer.getByRole('button', { name: 'Install and restart' }).click();
  await expect(page.getByTestId('update-said')).toContainText(`Installing ResearchBase ${VERSION}. ResearchBase closes and starts again when it is done. A backup made before it is at `);
  expect(await installs()).toEqual([{ target: 'windows-installer', file: NAME }]);
  const backups = fs.readdirSync(path.join(dataDir, 'data', 'backups')).filter((n) => fs.existsSync(path.join(dataDir, 'data', 'backups', n, 'update.json')));
  expect(backups).toHaveLength(1);
  expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'data', 'backups', backups[0]!, 'update.json'), 'utf8'))).toMatchObject({ before: VERSION, from: RUNNING });
});

test('a download that is not the signed file is refused and deleted, and nothing is installed', async () => {
  test.skip(PACKAGED, 'a packaged build takes no stand-in, key or installation kind');
  served = Buffer.from(signed.toString().replace('stand-in', 'changed!'));
  await start();
  await page.keyboard.press('F1');
  await page.getByTestId('help-screen').getByRole('button', { name: 'Check for updates' }).click();
  await updates().getByRole('button', { name: 'Check for updates' }).click();
  await page.getByTestId('update-offer').getByRole('button', { name: /^Download/ }).click();
  await expect(page.getByTestId('update-said')).toContainText('SHA-256');
  await expect(page.getByTestId('update-offer').getByRole('button', { name: 'Install and restart' })).toHaveCount(0);
  expect(fs.existsSync(path.join(dataDir, 'data', 'updates', NAME))).toBe(false);
  expect(await installs()).toEqual([]);
});

test('an update that did not take place is told at the next start, leading to the updates', async () => {
  test.skip(PACKAGED, 'a packaged build takes no stand-in, key or installation kind');
  fs.mkdirSync(path.join(dataDir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'data', 'update-started.json'), JSON.stringify({ version: VERSION, from: RUNNING, at: '2027-01-01T10:00:00.000Z' }));
  await start();
  const notice = page.locator('.toast').filter({ hasText: `The update to ${VERSION} did not take place` });
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'See the update…' }).click();
  await expect(page.getByTestId('update-said')).toContainText(`The update to ${VERSION} did not take place, and this version is still installed.`);
  // Read once: the next start says nothing of it.
  expect(fs.existsSync(path.join(dataDir, 'data', 'update-started.json'))).toBe(false);
});

// ADR 0064 §9.2: a packaged build takes its keys, its release source and its installation kind from the build only.
test('a packaged build ignores a test’s key, installation kind and stand-in', async () => {
  test.skip(!PACKAGED, 'only a packaged build is asked here');
  await start({ RB_TEST_UPDATE_TARGET: 'linux-deb' });
  await page.keyboard.press('F1');
  await page.getByTestId('help-screen').getByRole('button', { name: 'Check for updates' }).click();
  // How it was installed is the build's own finding: a packaged test build is a folder, never the .deb asked for.
  const kind = { win32: 'Windows, unpacked from the ZIP', darwin: 'macOS, ', linux: 'This copy was not installed from a release file' }[process.platform as 'win32' | 'darwin' | 'linux'];
  await expect(updates()).toContainText(kind);
  await expect(updates()).not.toContainText('the .deb package');
  // The build's own keys: while it carries none, it says so, whatever key the test offered.
  const keysFile = fs.readFileSync(path.join(appDir, '..', '..', 'packages', 'core', 'src', 'update', 'updateKeys.ts'), 'utf8');
  const carriesNone = /UPDATE_KEYS: readonly UpdateKey\[\] = \[\];/.test(keysFile);
  await expect(updates().getByRole('note')).toHaveCount(carriesNone ? 1 : 0);
  if (carriesNone) await expect(updates().getByRole('note')).toContainText('This build carries no key to check updates with');
  // Review R7-3-05: what main gave the core, whether the build carries keys or not: no test key and no stand-in.
  const given = await app.evaluate(() => (globalThis as unknown as { __rbStats: { coreGiven: unknown } }).__rbStats.coreGiven);
  expect(given).toEqual({ servicesPort: false, updateTestKey: false, updateTarget: { win32: 'windows-zip', darwin: process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64', linux: null }[process.platform as 'win32' | 'darwin' | 'linux'] });
  expect(asked).toEqual([]);
});
