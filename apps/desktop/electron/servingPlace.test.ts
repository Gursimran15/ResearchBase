import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extensionFile, servingPlace } from './servingPlace';

// Review R4-M7-11: the refusals that ADR 0051 §2 rests on. Paths are made up.
const home = path.resolve('/home/someone');
const at = (...p: string[]) => path.join(home, ...p);
describe('where serving may be kept', () => {
  it('in the user’s own folder, not synchronised: allowed, with the extension beside the bundles', () => {
    expect(servingPlace(at('AppData', 'Roaming', 'ResearchBase'), home, at('app', 'dist-electron'))).toEqual({ root: at('AppData', 'Roaming', 'ResearchBase'), extension: at('app', 'dist-electron', 'researchbase.mcpb') });
  });
  it('the home folder itself, a folder outside it, another drive and a synchronised folder are refused', () => {
    for (const root of [home, path.resolve('/srv/research'), path.resolve('/home/someone-else/ResearchBase'), 'D:\\ResearchBase']) expect(servingPlace(root, home, at('x')), root).toMatchObject({ refused: expect.stringContaining('outside your own user folder') });
    for (const root of [at('OneDrive', 'ResearchBase'), at('OneDrive - Some University', 'ResearchBase'), at('Dropbox', 'ResearchBase')]) expect(servingPlace(root, home, at('x')), root).toMatchObject({ refused: expect.stringContaining('synchronised with a cloud') });
  });
  it('in an installed application the extension is in its resources, outside the archive', () => {
    const resources = path.resolve('/opt/ResearchBase/resources');
    expect(extensionFile(path.join(resources, 'app.asar'))).toBe(path.join(resources, 'researchbase.mcpb'));
  });
});
