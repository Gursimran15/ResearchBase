import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FolderSync } from './folderSync';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-foldersync-'));
  made.push(root);
  const roots = { a: path.join(root, 'a'), b: path.join(root, 'b') };
  return { roots, sync: new FolderSync(roots) };
}
const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);

describe('the videos\u2019 stand-in for a provider\u2019s application', () => {
  it('copies a new and a changed file to the other computer, and a deletion', () => {
    const { roots, sync } = world();
    fs.mkdirSync(path.join(roots.a, 'ops'), { recursive: true });
    fs.writeFileSync(path.join(roots.a, 'ops', 'x'), 'one');
    sync.step();
    expect(read(path.join(roots.b, 'ops', 'x'))).toBe('one');
    fs.writeFileSync(path.join(roots.b, 'ops', 'x'), 'two');
    sync.step();
    expect(read(path.join(roots.a, 'ops', 'x'))).toBe('two');
    fs.rmSync(path.join(roots.a, 'ops', 'x'));
    sync.step();
    expect(read(path.join(roots.b, 'ops', 'x'))).toBeNull();
  });

  it('leaves a computer offline alone, and brings it up to date when it is back; files being written are not copied', () => {
    const { roots, sync } = world();
    sync.setOffline('b', true);
    fs.writeFileSync(path.join(roots.a, 'y'), 'from a');
    fs.writeFileSync(path.join(roots.a, '~rb-writing'), 'half');
    fs.writeFileSync(path.join(roots.b, 'z'), 'from b, offline');
    sync.step();
    expect([read(path.join(roots.b, 'y')), read(path.join(roots.a, 'z'))]).toEqual([null, null]);
    sync.setOffline('b', false);
    sync.step();
    expect([read(path.join(roots.b, 'y')), read(path.join(roots.a, 'z')), read(path.join(roots.b, '~rb-writing'))]).toEqual(['from a', 'from b, offline', null]);
  });
});
