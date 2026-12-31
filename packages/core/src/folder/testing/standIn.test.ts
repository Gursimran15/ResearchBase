import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FolderError } from '../folderFs';
import { ALL_FAULTS, NO_FAULTS, StandIn, conflictName, type Faults } from './standIn';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function three(seed = 1, faults: Faults = NO_FAULTS, style: 'onedrive' | 'drive' | 'dropbox' = 'onedrive') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-standin-')));
  dirs.push(base);
  const roots = { A: path.join(base, 'A'), B: path.join(base, 'B'), C: path.join(base, 'C') };
  return { s: new StandIn(roots, { seed, faults, style }), roots };
}
const put = (root: string, rel: string, text: string) => {
  const f = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const texts = (m: Map<string, Uint8Array>) => new Map([...m].map(([k, v]) => [k.toLowerCase(), new TextDecoder().decode(v)]));
const contents = (m: Map<string, Uint8Array>) => [...m.values()].map((v) => new TextDecoder().decode(v)).sort();

describe('the stand-in synchronizer (a simulation, not a provider)', () => {
  it('without faults, a file written on one device reaches the others byte for byte', () => {
    const { s, roots } = three();
    put(roots.A, 'charter/one.rbc', 'statement');
    s.settle();
    for (const d of ['A', 'B', 'C']) expect(texts(s.filesOf(d))).toEqual(new Map([['charter/one.rbc', 'statement']]));
  });

  it('two devices changing one file at once: both versions stay, one under a conflict copy, on every device', () => {
    for (const style of ['onedrive', 'drive', 'dropbox'] as const) {
      const { s, roots } = three(7, NO_FAULTS, style);
      put(roots.A, 'wiki.txt', 'base');
      s.settle();
      put(roots.A, 'wiki.txt', 'from A');
      put(roots.B, 'wiki.txt', 'from B');
      s.settle();
      const want = s.cloudFiles();
      expect(want.size, style).toBe(2);
      expect(contents(want), style).toEqual(['from A', 'from B']);
      for (const d of ['A', 'B', 'C']) expect(contents(s.filesOf(d)), `${style} ${d}`).toEqual(['from A', 'from B']);
      expect(s.log.some((l) => l.includes('conflict')), style).toBe(true);
    }
  });

  it('conflict copies are named in each provider\u2019s style, never over a name already taken', () => {
    expect(conflictName('ops/ab/x.rbpack', 'LAPTOP', 'onedrive', () => false)).toBe('ops/ab/x-LAPTOP.rbpack');
    expect(conflictName('x.rbpack', 'LAPTOP', 'drive', (p) => p === 'x (1).rbpack')).toBe('x (2).rbpack');
    expect(conflictName('x', 'LAPTOP', 'dropbox', () => false)).toBe("x (LAPTOP's conflicted copy)");
  });

  it('a deletion reaches every device; a deletion concurrent with a change loses to the change', () => {
    const { s, roots } = three(3);
    put(roots.A, 'a.rbc', 'a');
    put(roots.A, 'b.rbc', 'b');
    s.settle();
    fs.rmSync(path.join(roots.B, 'a.rbc'));
    fs.rmSync(path.join(roots.C, 'b.rbc'));
    put(roots.A, 'b.rbc', 'b changed');
    s.settle();
    for (const d of ['A', 'B', 'C']) expect(texts(s.filesOf(d)), d).toEqual(new Map([['b.rbc', 'b changed']]));
  });

  it('a device offline keeps its changes and takes the others\u2019 when it is back', () => {
    const { s, roots } = three(5);
    s.setOffline('C', true);
    put(roots.A, 'from-a.rbc', 'a');
    put(roots.C, 'from-c.rbc', 'c');
    s.settle();
    expect(texts(s.filesOf('B')).has('from-c.rbc')).toBe(false);
    s.setOffline('C', false);
    s.settle();
    for (const d of ['A', 'B', 'C']) expect(contents(s.filesOf(d)), d).toEqual(['a', 'c']);
  });

  it('a truncated delivery is visible for a round, then whole', () => {
    const { s, roots } = three(11, { ...NO_FAULTS, partial: 1 });
    put(roots.A, 'files/aa/f.rbf', '0123456789');
    let sawPartial = false;
    for (let i = 0; i < 10; i++) {
      s.step();
      const b = s.filesOf('B').get('files/aa/f.rbf');
      if (b && new TextDecoder().decode(b) === '01234') sawPartial = true;
    }
    expect(sawPartial).toBe(true);
    s.settle();
    for (const d of ['B', 'C']) expect(texts(s.filesOf(d)).get('files/aa/f.rbf')).toBe('0123456789');
  });

  it('a placeholder fails its first read through the port, then reads', async () => {
    const { s, roots } = three(2, { ...NO_FAULTS, placeholder: 1 });
    put(roots.A, 'keys/k.rbk', 'wrapped');
    s.settle();
    const f = s.fsFor('B');
    let failures = 0;
    for (;;) {
      try {
        expect(new TextDecoder().decode(await f.read('keys/k.rbk'))).toBe('wrapped');
        break;
      } catch (e) {
        expect((e as FolderError).failure).toBe('placeholder');
        failures++;
      }
    }
    expect(failures).toBeGreaterThanOrEqual(1);
    expect(failures).toBeLessThanOrEqual(2);
  });

  it('a locked file fails as locked until its lock ends', async () => {
    const { s, roots } = three(4);
    put(roots.A, 'charter/c.rbc', 'x');
    s.settle();
    s.lock('B', 'charter/c.rbc', 2);
    const f = s.fsFor('B');
    await expect(f.read('charter/c.rbc')).rejects.toMatchObject({ failure: 'locked' });
    s.step();
    s.step();
    expect(new TextDecoder().decode(await f.read('charter/c.rbc'))).toBe('x');
  });

  it('a full disk refuses writes through the port and holds back the provider\u2019s downloads until there is room', async () => {
    const { s, roots } = three(6);
    s.setQuota('B', 4);
    await expect(s.fsFor('B').write('ops/aa/p.rbpack', new Uint8Array(10))).rejects.toMatchObject({ failure: 'full' });
    put(roots.A, 'big.rbf', '0123456789');
    for (let i = 0; i < 5; i++) s.step();
    expect(s.filesOf('B').size).toBe(0);
    s.setQuota('B', null);
    s.settle();
    expect(texts(s.filesOf('B')).get('big.rbf')).toBe('0123456789');
  });

  it('a name delivered in another case is the same file: it is not sent back as a new one', () => {
    const { s, roots } = three(8, { ...NO_FAULTS, caseVariant: 1 });
    put(roots.A, 'charter/abc.rbc', 'x');
    s.settle();
    expect([...s.filesOf('B').keys()]).toEqual(['charter/ABC.RBC']);
    expect([...s.cloudFiles().keys()]).toEqual(['charter/abc.rbc']);
  });

  // Where the disk ignores case, a delivery through a name in another case writes over the file under its own name.
  const ignoresCase = (() => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-case-'));
    try { fs.writeFileSync(path.join(d, 'x'), ''); return fs.existsSync(path.join(d, 'X')); } finally { fs.rmSync(d, { recursive: true, force: true }); }
  })();
  it.runIf(ignoresCase)('on a disk that ignores case, a delivery cut short through a name in another case stays the provider\u2019s: it is finished, never sent as the device\u2019s change (R6-7)', () => {
    const { s, roots } = three(5, { ...NO_FAULTS, partial: 1, caseVariant: 1 });
    put(roots.A, 'ops/jj/p.rbpack', 'version one');
    s.settle();
    expect([...s.filesOf('B').keys()]).toEqual(['ops/jj/P.RBPACK']);
    // B's application gives the file its right case; while B is offline, A changes it. Back online, B's deletion of the
    // name it knew loses, and the new version reaches B cut short, through the name in another case.
    fs.renameSync(path.join(roots.B, 'ops', 'jj', 'P.RBPACK'), path.join(roots.B, 'ops', 'jj', 'p.rbpack'));
    s.setOffline('B', true);
    put(roots.A, 'ops/jj/p.rbpack', 'version two, a longer one');
    s.step();
    s.setOffline('B', false);
    s.settle();
    // Both deliveries to B came cut short through the name in another case: the first, and the one after the rename (R6-7c-03).
    expect(s.log.filter((l) => /^\d+ B got ops\/jj\/p\.rbpack as ops\/jj\/P\.RBPACK \(partial\)$/.test(l)), s.log.join('\n')).toHaveLength(2);
    const half = createHash('sha256').update('version two, a longer one'.slice(0, 12)).digest('hex').slice(0, 12);
    expect(s.log.filter((l) => l.endsWith(half)), 'the cut-short bytes were never sent').toEqual([]);
    for (const d of ['A', 'B', 'C']) expect([...texts(s.filesOf(d)).values()], d).toEqual(['version two, a longer one']);
  });

  it('a pack put again by another device reaches a device through its old name in another case, cut short: the provider finishes it and never sends it as the device\u2019s change, on any disk (R6-7b-01)', () => {
    // The sequence of R6-7's evidence (§6). A group's files are named by their content, so the pack's bytes stay the
    // same; where case is kept, the old name is a file of its own beside the renamed one, holding the same bytes.
    const pack = 'one pack, named by its content';
    const { s, roots } = three(5, { ...NO_FAULTS, partial: 1, caseVariant: 1 });
    put(roots.A, 'ops/jj/p.rbpack', pack);
    s.settle();
    expect([...s.filesOf('B').keys()]).toEqual(['ops/jj/P.RBPACK']);
    // B's application gives the file its right case; while B is offline, A deletes the pack and puts it again.
    fs.renameSync(path.join(roots.B, 'ops', 'jj', 'P.RBPACK'), path.join(roots.B, 'ops', 'jj', 'p.rbpack'));
    s.setOffline('B', true);
    fs.rmSync(path.join(roots.A, 'ops', 'jj', 'p.rbpack'));
    s.step();
    put(roots.A, 'ops/jj/p.rbpack', pack);
    s.step();
    s.setOffline('B', false);
    s.settle();
    expect(s.log.some((l) => /^\d+ B delete-lost ops\/jj\/p\.rbpack$/.test(l)), s.log.join('\n')).toBe(true);
    // Both deliveries to B came cut short through the name in another case: the first, and the one after the rename (R6-7c-03).
    expect(s.log.filter((l) => /^\d+ B got ops\/jj\/p\.rbpack as ops\/jj\/P\.RBPACK \(partial\)$/.test(l)), s.log.join('\n')).toHaveLength(2);
    const half = createHash('sha256').update(pack.slice(0, Math.floor(pack.length / 2))).digest('hex').slice(0, 12);
    expect(s.log.filter((l) => l.endsWith(half)), 'the cut-short bytes were never sent').toEqual([]);
    for (const d of ['A', 'B', 'C']) {
      expect(s.filesOf(d).size, `${d} holds the pack`).toBeGreaterThan(0);
      for (const [rel, bytes] of s.filesOf(d)) expect([d, rel, new TextDecoder().decode(bytes)]).toEqual([d, rel, pack]);
    }
    expect([...texts(s.cloudFiles()).keys()]).toEqual(['ops/jj/p.rbpack']);
  });

  it('a name in another case models a disk that ignores case: where case is kept, the marker and the sealed files arrive under their own names (R6-7c-01)', () => {
    const { s, roots } = three(8, { ...NO_FAULTS, caseVariant: 1 });
    put(roots.A, 'researchbase-group.json', 'marker');
    put(roots.A, 'files/aa/f.rbf', 'sealed file');
    put(roots.A, 'charter/abc.rbc', 'statement');
    s.settle();
    const expected = ignoresCase
      ? ['RESEARCHBASE-GROUP.JSON', 'charter/ABC.RBC', 'files/aa/F.RBF']
      : ['charter/ABC.RBC', 'files/aa/f.rbf', 'researchbase-group.json'];
    for (const d of ['B', 'C']) expect([...s.filesOf(d).keys()].sort(), d).toEqual(expected);
    expect([...s.cloudFiles().keys()].sort()).toEqual(['charter/abc.rbc', 'files/aa/f.rbf', 'researchbase-group.json']);
  });

  it('someone deleting a file in the cloud folder removes it everywhere', () => {
    const { s, roots } = three(9);
    put(roots.A, 'x.rbc', 'x');
    s.settle();
    s.lose('x.rbc');
    s.settle();
    for (const d of ['A', 'B', 'C']) expect(s.filesOf(d).size, d).toBe(0);
  });

  it('a run is repeated by its seed, and another seed orders it otherwise', () => {
    const run = (seed: number) => {
      const { s, roots } = three(seed, ALL_FAULTS);
      for (let i = 0; i < 6; i++) put(roots[(['A', 'B', 'C'] as const)[i % 3]!], `ops/a${i}/p.rbpack`, `pack ${i}`);
      s.settle();
      return s.log.map((l) => l.replace(/^\d+ /, ''));
    };
    expect(run(42)).toEqual(run(42));
    expect(run(42)).not.toEqual(run(43));
  });

  it('with every fault at once, three devices writing many files converge, and no content is lost', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { s, roots } = three(seed, ALL_FAULTS);
      const written: string[] = [];
      for (let round = 0; round < 4; round++) {
        for (const [i, d] of (['A', 'B', 'C'] as const).entries()) {
          const text = `seed ${seed} round ${round} by ${d}`;
          put(roots[d], `ops/${String(round)}${i}/p${round}.rbpack`, text);
          written.push(text);
          // A shared file every device also changes, so conflicts happen under delays and reordering.
          put(roots[d], 'shared.txt', `${text} shared`);
          written.push(`${text} shared`);
        }
        s.step();
        s.step();
      }
      s.settle();
      const cloud = contents(s.cloudFiles());
      for (const d of ['A', 'B', 'C']) expect(contents(s.filesOf(d)), `seed ${seed} ${d}`).toEqual(cloud);
      // Every own file arrives. Every version of the shared file a device wrote was uploaded, as the file or as a
      // copy, unless that same device wrote over it before it was sent; the synchronizer overwrote none.
      for (const t of written.filter((w) => !w.endsWith('shared'))) expect(cloud, `seed ${seed}`).toContain(t);
      for (const t of written.filter((w) => w.endsWith('shared'))) {
        const h = createHash('sha256').update(t).digest('hex').slice(0, 12);
        const by = t.split(' by ')[1]!.split(' ')[0]!;
        const sent = s.log.some((l) => / (put|conflict) shared\.txt/.test(l) && l.endsWith(h));
        const replacedByItsWriter = s.log.some((l) => l.includes(` ${by} replaced-unsent shared.txt ${h}`));
        expect(sent || replacedByItsWriter, `seed ${seed}: ${t}`).toBe(true);
      }
      expect(s.log.some((l) => l.includes('conflict shared.txt')), `seed ${seed}`).toBe(true);
    }
  });
});
