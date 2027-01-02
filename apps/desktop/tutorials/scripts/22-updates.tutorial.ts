import { generateKeyPairSync } from 'node:crypto';
import { tutorial, expect, PERSON, type Director } from '../tutorial';
import { TOURS } from '../../src/tours/tours';
import { releaseFileName } from '../../../../packages/domain/src/update/version';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { appDir } from '../../tests/electron/launch.ts';

/**
 * Check for updates (D-236, ADR 0064, REQ-UPD-01 to 03 and 05): where the updater is, what a check asks, the release
 * notes, the signature and the checks of the file, the backup before installing, channels and automatic checks, and how a
 * version without the updater is upgraded once by hand. GitHub is a small server of this recording on this computer,
 * answering as GitHub's API does, with a release signed by a key made for the recording: the narration says so, and
 * nothing is asked of GitHub. Installing is recorded, not run (the development build's test installation kind), so no
 * installer starts: the narration says that too.
 */
const running = (JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8')) as { version: string }).version;
/** The next release candidate after this one, which the stand-in offers. */
const next = running.replace(/rc\.(\d+)$/, (_m, n: string) => `rc.${Number(n) + 1}`);
const NAME = releaseFileName(next, 'windows-installer');
const keys = generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const NOTES = `ResearchBase ${next}, an example release of this video.\n\n- Faster search in large libraries.\n- The reader remembers the zoom of each paper.\n- Corrections to the graph's list view.`;
/**
 * The tests' stand-in for GitHub, loaded when the video is made: its module reaches the core's gateway, whose syntax the
 * tutorials' stricter type check does not take, so it is typed here by what this script uses.
 */
type StandIn = { port: number; close(): Promise<void> };
type StandInModule = {
  releaseStandIn(o: { version: string; notes: string; files: () => Record<string, Buffer> }): Promise<StandIn>;
  signedRelease(version: string, signed: Record<string, Buffer>, key: typeof keys.privateKey): Record<string, Buffer>;
};
const STAND_IN: string = '../../tests/electron/updateStandIn';
let server: StandIn | null = null;

tutorial({
  id: '22-updates',
  title: 'Keeping ResearchBase up to date',
  summary: 'Check for a new version from Help or Settings, read its notes, download it, and install it: what ResearchBase checks first, the backup it makes, stable and prerelease versions, automatic checks, and upgrading once by hand from a version without this. In this video a small server on this computer stands in for GitHub, and nothing is installed.',
  routes: ['updates'],
  covers: ['feature:check-updates', 'feature:update-notes', 'feature:update-install', 'feature:update-channels', 'feature:update-auto', 'recovery:update-backup', 'recovery:manual-upgrade'],
  setup: async (d: Director) => {
    const { releaseStandIn, signedRelease } = (await import(STAND_IN)) as StandInModule;
    server = await releaseStandIn({ version: next, notes: NOTES, files: () => signedRelease(next, { [NAME]: Buffer.from(`An installer of this video, standing for ResearchBase ${next}.`) }, keys.privateKey) });
    const me = await d.actor('me', { env: { RB_TEST_SERVICES_PORT: String(server.port), RB_TEST_UPDATE_TARGET: 'windows-installer', RB_TEST_UPDATE_KEY: publicKey } });
    await me.call('completeOnboarding', ['local']);
    await me.call('setDisplayName', [PERSON]);
    await me.call('updateSettings', [{ tours: { done: [], declined: TOURS.map((t) => t.id) } }]);
    await me.call('addExample');
    await me.page.getByRole('button', { name: 'Home', exact: true }).click();
  },
}, async (d) => {
  const me = d.on;
  const p = me.page;
  try {
    const updates = p.getByTestId('updates');

    d.chapter('Where to check');
    await d.say('ResearchBase can look for a newer version of itself, download it, and install it. It asks nothing until you want it to.');
    await me.press('F1');
    const help = p.getByTestId('help-screen');
    await me.click(help.getByRole('button', { name: 'Check for updates' }), { settle: 1200 });
    await expect(updates).toBeVisible();
    await d.say(`In Help, Check for updates opens Settings, then Updates. It shows the version you have, ${running}, and how it was installed, which decides how an update is installed.`, {
      during: () => me.highlight(updates.locator('p.lead')),
    });
    await me.highlight(null);
    const section = p.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Updates', exact: true });
    await d.say('You’ll also find this page in Settings, in the list of sections, under Updates.', {
      during: () => me.highlight(section),
    });
    await me.highlight(null);
    await me.click(section, { settle: 600 });
    await expect(updates).toBeVisible();
    await d.say('In this video, a small server on this computer stands in for GitHub, with an example release signed by a key made for the video. Nothing goes to GitHub.');

    d.chapter('Check, and read what is new');
    await d.say('A check only asks GitHub which releases exist. Nothing from your library is sent.');
    await me.click(updates.getByRole('button', { name: 'Check for updates' }), { settle: 1500 });
    const offer = p.getByTestId('update-offer');
    await expect(offer.getByRole('heading', { name: `ResearchBase ${next} is available` })).toBeVisible({ timeout: 30_000 });
    await d.say(`There’s a newer version, ${next}. Its notes are shown just as the release page gives them.`, {
      during: () => me.highlight(offer.getByRole('region', { name: 'What is new' })),
    });
    await me.highlight(null);
    await d.say('Before offering it, ResearchBase checked the release’s signature against the keys it carries. A release that isn’t signed by one of them, or whose list of files was changed, isn’t offered at all.');

    d.chapter('Download and install');
    await me.click(offer.getByRole('button', { name: /^Download/ }), { settle: 1500 });
    const install = offer.getByRole('button', { name: 'Install and restart' });
    await expect(install).toBeVisible({ timeout: 60_000 });
    await d.say('The file is downloaded, and its size and checksum are compared with the signed list. If the file differs, it’s deleted, and nothing is installed.');
    await d.say('Before you install, ResearchBase tells you what installing does on this computer. Here, with the Windows installer, it replaces this version without uninstalling it first.', {
      during: () => me.highlight(offer.getByText(/the installer replaces this version without uninstalling it/)),
    });
    await me.highlight(null);
    await me.click(install, { settle: 2500 });
    await expect(p.getByTestId('update-said')).toContainText(`Installing ResearchBase ${next}.`, { timeout: 60_000 });
    await d.say('First, a backup of your whole library is made, just like Back up now, and listed with your other backups. Then ResearchBase would close and the installer would start.', {
      during: () => me.highlight(p.getByTestId('update-said')),
    });
    await me.highlight(null);
    await d.say('In this video, the installer isn’t started. On your computer, ResearchBase starts again as the new version, and brings your library up to date. If that fails, every database is put back as it was, and the start says what to do.');

    d.chapter('Channels and automatic checks');
    const channel = updates.getByRole('group', { name: 'Channel' });
    await d.say('Stable only offers finished versions. Prerelease also offers release candidates, which may still change. A release candidate uses Prerelease until you choose.', {
      during: () => me.highlight(channel),
    });
    await me.highlight(null);
    const auto = updates.getByRole('checkbox', { name: /Check for updates automatically/ });
    await me.click(auto, { settle: 800 });
    await expect(auto).toBeChecked();
    await d.say('Automatic checks are off unless you turn them on. Then ResearchBase checks at most once a day, tells you once about each new version, and never downloads or installs anything without you.');
    await me.click(auto, { settle: 600 });

    d.chapter('From a version without this');
    await d.say('Versions up to 1.0.0-rc.6 can’t update themselves. Install this version once by hand, over the old one, without uninstalling it, and your library stays. Later versions then come from here. The installation guide has every system’s steps.');
  } finally {
    await server?.close();
    server = null;
  }
});
