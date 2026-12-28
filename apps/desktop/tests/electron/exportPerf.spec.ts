/// <reference types="node" />
// "Export everything" with a large library (REQ-GEN-10, review M31-01): the time it takes and the most memory each
// process holds meanwhile, with RB_EXPORT_MB megabytes of PDFs. Runs only with RB_PERF=1, alone, in a visible window;
// writes test-results/perf/export-<MB>.json. Another program (Python's zipfile) opens the archive, sums every entry
// and compares the digest of each PDF with the manifest.
import { expect, test, type ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appDir, launch, removeDir, tempData } from './launch';

test.skip(process.env.RB_PERF !== '1', 'measurement; run with RB_PERF=1');
test.setTimeout(1_800_000);

const TOTAL = Number(process.env.RB_EXPORT_MB ?? 500);
const EACH = 50;

/** One page of text and a stream no page names, so the file has its size; different each time. */
function largePdf(title: string, bytes: number): Buffer {
  const text = `BT /F1 12 Tf 60 740 Td (${title}) Tj ET`;
  const objs = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>'),
    Buffer.from(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
    Buffer.concat([Buffer.from(`<< /Length ${bytes} >>\nstream\n`), randomBytes(bytes), Buffer.from('\nendstream')]),
  ];
  const parts = [Buffer.from('%PDF-1.7\n')];
  let at = parts[0]!.length;
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  objs.forEach((o, i) => {
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]);
    xref += `${String(at).padStart(10, '0')} 00000 n \n`;
    parts.push(b);
    at += b.length;
  });
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}

const CHECK = `
import hashlib, json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
m = json.loads(z.read('manifest.json'))
n = 0
for p in m['papers']:
    for f in p['files']:
        h = hashlib.sha256()
        with z.open(f['path']) as s:
            for b in iter(lambda: s.read(1 << 20), b''): h.update(b)
        assert h.hexdigest() == f['sha256'], f['path']
        n += 1
print(n)
`;

/** The most each kind of process holds, read four times a second in the main process. */
const watch = (app: ElectronApplication) => app.evaluate(({ app: a }) => {
  const g = globalThis as unknown as { __peak: Record<string, number>; __watch: ReturnType<typeof setInterval> };
  g.__peak = {};
  const look = () => {
    for (const m of a.getAppMetrics()) {
      const kind = m.name ?? m.type;
      g.__peak[kind] = Math.max(g.__peak[kind] ?? 0, Math.round((m.memory.privateBytes ?? m.memory.workingSetSize) / 1024));
    }
  };
  look();
  g.__watch = setInterval(look, 250);
});
const peak = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __peak: Record<string, number> }).__peak);

test(`export everything with ${TOTAL} MB of PDFs`, async () => {
  const dataDir = tempData();
  const { app, page } = await launch(dataDir, { RB_HIDDEN: '0' });
  try {
    const chosen = path.join(dataDir, 'chosen');
    fs.mkdirSync(chosen);
    await app.evaluate((_e, dir) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { savePath: (name: string) => `${dir}/${name}` }; }, chosen);
    await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
    const n = Math.round(TOTAL / EACH);
    const files = Array.from({ length: n }, (_, i) => {
      const p = path.join(dataDir, `Large paper ${i + 1}.pdf`);
      fs.writeFileSync(p, largePdf(`Large paper ${i + 1}`, EACH * 1024 * 1024));
      return p;
    });
    await page.getByRole('button', { name: /^import/i }).first().click();
    await page.getByTestId('import-input').setInputFiles(files);
    await page.getByRole('button', { name: `Import ${n}` }).click();
    await expect(page.getByRole('dialog', { name: 'Import PDFs' })).toBeHidden({ timeout: 900_000 });
    await expect.poll(() => page.evaluate(async () => {
      const r = await (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ value: { works: { versions: { version: { text?: { state: string } } }[] }[] } }> } }).rb.call('getSnapshot', []);
      return r.value.works.filter((w) => !['pending', 'running', undefined].includes(w.versions[0]?.version.text?.state)).length;
    }), { timeout: 600_000, intervals: [1000] }).toBe(n);
    for (const f of files) fs.rmSync(f);
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('button', { name: 'Backup and restore' }).click();
    await page.getByRole('button', { name: 'Export everything…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Export everything' });
    await watch(app);
    const before = await peak(app);
    const t0 = Date.now();
    await dialog.getByRole('button', { name: 'Save researchbase-library.zip' }).click();
    const said = dialog.getByRole('status');
    let outcome = '';
    // Above one archive's limit the PDFs come in further ones, each saved before the next is made.
    const several = TOTAL > 2000;
    await expect.poll(async () => {
      outcome = (await said.textContent().catch((e: Error) => `window: ${e.message}`)) ?? '';
      const done = await app.evaluate(() => (globalThis as unknown as { __rbStats?: { downloads: unknown[] } }).__rbStats?.downloads.length ?? 0);
      return (several ? /^All \d+ archives were saved/.test(outcome) : done > 0) || /could not|at most|Stopped|window:/.test(outcome);
    }, { timeout: 900_000, intervals: [250] }).toBe(true);
    const ms = Date.now() - t0;
    const downloads = await app.evaluate(() => (globalThis as unknown as { __rbStats?: { downloads: unknown[] } }).__rbStats?.downloads);
    const after = await peak(app);
    const archives = fs.readdirSync(chosen).map((name) => path.join(chosen, name));
    const size = archives.reduce((sum, a) => sum + fs.statSync(a).size, 0);
    const checked = archives.reduce((sum, a) => sum + Number(execFileSync('python', ['-I', '-c', CHECK, a], { encoding: 'utf8' })), 0);
    const result = { packaged: process.env.RB_PACKAGED === '1', files: n, totalMB: TOTAL, ms, outcome, downloads, archives: archives.length, archiveMB: Math.round(size / 1024 / 1024), filesChecked: checked, memoryBeforeMB: before, memoryPeakMB: after };
    const dir = path.join(appDir, 'test-results', 'perf');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `export-${TOTAL}.json`), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    expect(checked).toBe(n);
  } finally {
    await app.close().catch(() => undefined);
    removeDir(dataDir);
  }
});
