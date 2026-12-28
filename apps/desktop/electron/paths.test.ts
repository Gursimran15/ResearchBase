// @vitest-environment node
// TC-PKG-03 "data paths in local app data" (review, criteria table): where the application keeps its data.
import path from 'node:path';
import { dataRoot, looksCloudSynced } from './paths';

describe('dataRoot', () => {
  const home = path.join(path.sep, 'home', 'ana');
  it('uses the local, non-roaming application-data folder on Windows', () => {
    const local = path.join('C:', 'Users', 'ana', 'AppData', 'Local');
    const roaming = path.join('C:', 'Users', 'ana', 'AppData', 'Roaming');
    expect(dataRoot({ LOCALAPPDATA: local, APPDATA: roaming }, 'win32', home)).toBe(path.join(local, 'ResearchBase'));
    expect(dataRoot({ APPDATA: roaming }, 'win32', home)).toBe(path.join(home, 'AppData', 'Local', 'ResearchBase'));
    expect(dataRoot({ LOCALAPPDATA: local }, 'win32', home)).not.toContain('Roaming');
  });
  it('uses Application Support on macOS and XDG data on Linux', () => {
    expect(dataRoot({}, 'darwin', home)).toBe(path.join(home, 'Library', 'Application Support', 'ResearchBase'));
    expect(dataRoot({}, 'linux', home)).toBe(path.join(home, '.local', 'share', 'researchbase'));
    expect(dataRoot({ XDG_DATA_HOME: path.join(home, 'data') }, 'linux', home)).toBe(path.join(home, 'data', 'researchbase'));
  });
  it('never uses Documents, and RB_DATA_DIR overrides everything', () => {
    for (const p of ['win32', 'darwin', 'linux'] as const) expect(dataRoot({}, p, home)).not.toMatch(/Documents/);
    expect(dataRoot({ RB_DATA_DIR: path.join(home, 'portable') }, 'win32', home)).toBe(path.resolve(home, 'portable'));
  });
});

describe('looksCloudSynced', () => {
  it('recognises known synchronized folders and leaves local ones alone', () => {
    for (const p of ['C:\\Users\\ana\\OneDrive\\ResearchBase', '/Users/ana/Dropbox/rb', '/Users/ana/Library/Mobile Documents/com~apple~CloudDocs/rb', 'G:\\Google Drive\\rb', 'C:\\Users\\ana\\OneDrive - Example\\rb']) expect(looksCloudSynced(p), p).toBe(true);
    for (const p of ['C:\\Users\\ana\\AppData\\Local\\ResearchBase', '/home/ana/.local/share/researchbase', '/Users/ana/Library/Application Support/ResearchBase']) expect(looksCloudSynced(p), p).toBe(false);
  });
});
