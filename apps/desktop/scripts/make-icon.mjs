// Draws electron/icon/icon.ico (Windows) and icon.png (macOS's .icns is made from it on a Mac) from icon.svg, and the
// Linux menu's sizes, electron/icon/linux/<n>x<n>.png (ADR 0065 §3: 16 to 512 pixels under hicolor), in the installed
// Microsoft Edge. Run by hand after changing the drawing; the results are in Git. `--linux` draws only the Linux sizes.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '..', 'electron', 'icon');
const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
const browser = await chromium.launch({ channel: 'msedge' });
const draw = async (px) => {
  const page = await browser.newPage({ viewport: { width: px, height: px } });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${px}px;height:${px}px}</style>${svg}`);
  const png = await page.screenshot({ omitBackground: true });
  await page.close();
  return png;
};
const linux = path.join(dir, 'linux');
fs.mkdirSync(linux, { recursive: true });
for (const px of [16, 24, 32, 48, 64, 128, 256, 512]) fs.writeFileSync(path.join(linux, `${px}x${px}.png`), await draw(px));
console.log('the Linux sizes in electron/icon/linux');
if (process.argv.includes('--linux')) {
  await browser.close();
  process.exit(0);
}
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const images = [];
for (const px of sizes) images.push(await draw(px));
fs.writeFileSync(path.join(dir, 'icon.png'), await draw(1024));
await browser.close();

// An .ico is a list of entries and then the images, here PNGs.
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((px, i) => {
  const e = 6 + 16 * i;
  head[e] = head[e + 1] = px % 256;
  head.writeUInt16LE(1, e + 4);
  head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(images[i].length, e + 8);
  head.writeUInt32LE(at, e + 12);
  at += images[i].length;
});
fs.writeFileSync(path.join(dir, 'icon.ico'), Buffer.concat([head, ...images]));
console.log(`icon.ico with ${sizes.length} sizes, icon.png`);
