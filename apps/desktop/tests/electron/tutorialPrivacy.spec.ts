// The tutorial recorder's privacy gate in the application's real window (review R4-4-01; ADR 0055 §5, TC-UX-11):
// this computer's user name in a text, its home folder in a field the program fills through a setter kept from before
// (as React keeps one for each field), and a key-like text are each blurred in the frame they first appear in, before
// it is painted; and without the redaction the recorder's check names what is in clear. After a reload the redaction
// is in the new document before it is painted (review R4-4b-01). Asks no service.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import os from 'node:os';
import { installRedaction, KEYLIKE_SOURCE, privateMarkers, shownInClear } from '../../tutorials/privacy';
import { launch, removeDir, tempData } from './launch';

let app: ElectronApplication | undefined;
let page: Page;
let dataDir: string;

test.beforeEach(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  if (dataDir) removeDir(dataDir);
});

test('a user name, a home folder set by the program in a field and a key are blurred in the frame they appear in', async () => {
  const markers = privateMarkers();
  const home = os.homedir();
  const user = os.userInfo().username;
  const key = `sk-ant-${'Zq7'.repeat(10)}`;
  // A field setter kept before the redaction is installed, as React's own.
  await page.evaluate(() => { (window as unknown as { __own: unknown }).__own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set; });

  // Without the redaction, the recorder's check names what is in clear.
  await page.evaluate((h) => { const p = document.createElement('p'); p.id = 'before'; p.textContent = `Library in ${h}`; document.body.append(p); }, home);
  expect(await page.evaluate(shownInClear, { blurred: [], markers, keySource: KEYLIKE_SOURCE })).toMatch(/user name, home folder or name/);
  await page.evaluate(() => document.getElementById('before')!.remove());

  await page.evaluate(installRedaction, { markers, keySource: KEYLIKE_SOURCE });
  // The field is there first, empty, and the redaction has seen it; its value comes later, as in an update.
  await page.evaluate(() => { const f = document.createElement('input'); f.id = 'field'; document.body.append(f); });
  await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
  const seen = await page.evaluate(([h, u, k]) => new Promise<{ id: string; filter: string; why: string | null }[]>((resolve) => {
    const main = document.body;
    const text = document.createElement('p');
    text.id = 'user';
    text.textContent = `Signed in as ${u}`;
    const field = document.getElementById('field') as HTMLInputElement;
    main.append(text);
    (window as unknown as { __own: (this: HTMLInputElement, v: string) => void }).__own.call(field, `${h}${h.includes('\\') ? '\\' : '/'}Backups`);
    const code = document.createElement('code');
    code.id = 'key';
    code.textContent = k;
    main.append(code);
    // The first animation frame after they appear: its callbacks run before that frame is painted.
    requestAnimationFrame(() => resolve([text, field, code].map((el) => ({ id: el.id, filter: getComputedStyle(el).filter, why: el.getAttribute('data-rb-redacted') }))));
  }), [home, user, key] as const);
  expect(seen).toEqual([
    { id: 'user', filter: 'blur(7px)', why: user.length >= 3 ? 'marker' : null },
    { id: 'field', filter: 'blur(7px)', why: 'marker' },
    { id: 'key', filter: 'blur(7px)', why: 'key' },
  ].filter((x) => x.why !== null));
  expect(await page.evaluate(shownInClear, { blurred: [], markers, keySource: KEYLIKE_SOURCE })).toBeNull();
});

test('after the window reloads, the redaction is in the new document before its first paint, and the check knows it is there (review R4-4b-01)', async () => {
  const markers = privateMarkers();
  const home = os.homedir();
  // As the recorder installs it: an init script for every later document, and in the present one.
  await page.addInitScript(installRedaction, { markers, keySource: KEYLIKE_SOURCE });
  await page.evaluate(installRedaction, { markers, keySource: KEYLIKE_SOURCE });
  // A probe, registered after it, that writes the home folder into the new document as soon as it has a body, and
  // notes how that text is drawn at the first animation frame (its callbacks run before that frame is painted).
  await page.addInitScript((h: string) => {
    const put = () => {
      const p = document.createElement('p');
      p.id = 'probe';
      p.textContent = `The library it replaced is kept, unchanged, in ${h}`;
      document.body.prepend(p);
      requestAnimationFrame(() => { (window as unknown as { __probe: string }).__probe = getComputedStyle(p).filter; });
    };
    if (document.body) put(); else document.addEventListener('DOMContentLoaded', put, { once: true });
  }, home);
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { __probe?: string }).__probe !== undefined);
  expect(await page.evaluate(() => (window as unknown as { __probe: string }).__probe)).toBe('blur(7px)');
  expect(await page.evaluate(shownInClear, { blurred: [], markers, keySource: KEYLIKE_SOURCE, requireRedaction: true })).toBeNull();
  // A window whose redaction is gone fails the recorder's check, whatever it shows.
  await page.evaluate(() => { delete (window as unknown as { __rbRedaction?: unknown }).__rbRedaction; });
  expect(await page.evaluate(shownInClear, { blurred: [], markers, keySource: KEYLIKE_SOURCE, requireRedaction: true })).toMatch(/redaction is not installed/);
});
