// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LogFile } from './logFile';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-log-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('LogFile (review M3-04: rotation while the application runs)', () => {
  it('rotates while running: the log stays below its limit plus one line, with one earlier file', () => {
    const file = path.join(dir, 'logs', 'researchbase.log');
    const log = new LogFile(file, 1000);
    for (let i = 0; i < 200; i++) log.write('main', `line ${i} ${'x'.repeat(40)}`);
    const size = fs.statSync(file).size;
    expect(size).toBeLessThanOrEqual(1000 + 80);
    expect(fs.existsSync(`${file}.1`)).toBe(true);
    expect(fs.statSync(`${file}.1`).size).toBeLessThanOrEqual(1000 + 80);
    // The newest line is in the current file, and no line is lost between the two files' boundary.
    const current = fs.readFileSync(file, 'utf8').trim().split('\n');
    const earlier = fs.readFileSync(`${file}.1`, 'utf8').trim().split('\n');
    expect(current.at(-1)).toContain('line 199 ');
    const n = (l: string) => Number(/line (\d+) /.exec(l)![1]);
    expect(n(current[0]!)).toBe(n(earlier.at(-1)!) + 1);
    // Only two files are kept.
    expect(fs.readdirSync(path.dirname(file)).sort()).toEqual(['researchbase.log', 'researchbase.log.1']);
    log.close();
  });

  it('rotates a log left over the limit by an earlier session when it opens', () => {
    const file = path.join(dir, 'researchbase.log');
    fs.writeFileSync(file, 'y'.repeat(5000));
    const log = new LogFile(file, 1000);
    log.write('main', 'first line of this session');
    log.close();
    expect(fs.readFileSync(`${file}.1`, 'utf8')).toBe('y'.repeat(5000));
    expect(fs.readFileSync(file, 'utf8')).toMatch(/^\S+ \[main\] first line of this session\n$/);
  });

  it('writes one entry per non-empty line, cut at 2,000 characters, and never throws', () => {
    const file = path.join(dir, 'researchbase.log');
    const log = new LogFile(file, 10_000);
    log.write('core', `a\r\n\nb\n${'z'.repeat(3000)}`, new Date('2026-12-18T10:00:00Z'));
    log.close();
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    expect(lines.slice(0, 2)).toEqual(['2026-12-18T10:00:00.000Z [core] a', '2026-12-18T10:00:00.000Z [core] b']);
    expect(lines[2]!.length).toBe('2026-12-18T10:00:00.000Z [core] '.length + 2000);
    // A folder in place of the file: the write fails quietly, and nothing is renamed or created (review M4-08).
    // In a folder of its own: the computer's temporary folder also changes by itself.
    const folder = path.join(dir, 'taken', 'researchbase.log');
    fs.mkdirSync(folder, { recursive: true });
    const blocked = new LogFile(folder, 10);
    expect(() => blocked.write('main', 'nowhere')).not.toThrow();
    expect(fs.statSync(folder).isDirectory()).toBe(true);
    expect(fs.readdirSync(path.dirname(folder))).toEqual(['researchbase.log']);
  });

  it('writes the lines of one call in one write (review M4-08)', () => {
    const file = path.join(dir, 'researchbase.log');
    const log = new LogFile(file, 10_000_000);
    log.write('main', 'opened');
    const writes = vi.spyOn(fs, 'writeSync');
    log.write('core', Array.from({ length: 1000 }, (_, i) => `line ${i}`).join('\n'));
    expect(writes).toHaveBeenCalledTimes(1);
    log.close();
    expect(fs.readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1001);
  });

  it('keeps writing to the current file when the rename for a rotation fails, and does not retry it on every write (review M4-08)', () => {
    const file = path.join(dir, 'researchbase.log');
    fs.writeFileSync(`${file}.1`, 'the earlier log\n');
    const log = new LogFile(file, 1000);
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
    for (let i = 0; i < 100; i++) log.write('main', `line ${i} ${'x'.repeat(40)}`);
    // Every line is in the current file, and the rename was tried far less often than once per write.
    expect(fs.readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(100);
    // At most one attempt per eighth of the limit the file grew past it (with the real limit of 2 MB, every 256 KB).
    const grown = fs.statSync(file).size - 1000;
    expect(rename.mock.calls.length).toBeGreaterThan(0);
    expect(rename.mock.calls.length).toBeLessThanOrEqual(Math.ceil(grown / 125) + 1);
    expect(rename.mock.calls.length).toBeLessThan(100 / 2);
    // The earlier file is kept while the rename fails (review M5-10).
    expect(fs.readFileSync(`${file}.1`, 'utf8')).toBe('the earlier log\n');
    // Once the rename works again, the next rotation happens.
    rename.mockRestore();
    for (let i = 100; i < 140; i++) log.write('main', `line ${i} ${'x'.repeat(40)}`);
    expect(fs.existsSync(`${file}.1`)).toBe(true);
    expect(fs.statSync(file).size).toBeLessThanOrEqual(1000 + 80);
    log.close();
  });
});
