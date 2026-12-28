import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { coverage, interfaceLists, opened } from './coverage';

const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

describe('tutorial coverage (the plan’s coverage tracking)', () => {
  it('reads every area of the rail and every Settings section from the source, without the demonstration’s', () => {
    const { areas, sections } = interfaceLists(src('src/ui/App.tsx'), src('src/ui/screens/Settings.tsx'));
    expect(areas).toEqual(expect.arrayContaining(['Home', 'Library', 'Graph', 'Shared with me', 'Trash', 'Sync and storage', 'Settings', 'Help']));
    expect(sections).toEqual(expect.arrayContaining(['Appearance', 'AI and privacy', 'Backup and restore', 'Diagnostics', 'About']));
    expect(sections).not.toContain('Demonstration');
  });

  it('counts an area opened with a count beside its name, and names what no video opens', () => {
    expect(opened(['area:Trash 1', 'settings:About', 'area:Library', 'area:Shared with me12'], 'area')).toEqual(new Set(['Trash', 'Library', 'Shared with me']));
    const m = { id: '99-x', title: 'X', covers: ['feature:x'], shown: ['area:Library', 'settings:About'], chapters: [{ at: 0, title: 'Start' }], seconds: 61 };
    const r = coverage([m], { areas: ['Library', 'Wiki'], sections: ['About', 'Devices'] });
    expect(r.missing).toEqual(['area Wiki', 'Settings section Devices']);
    expect(r.text).toContain('| Library | 99-x |');
    expect(r.text).toContain('| Wiki | **in no video** |');
    expect(r.text).toContain('1:01. Chapters: 0:00 Start.');
    // A rail item that only opens a Settings section counts through that section.
    expect(coverage([m], { areas: ['Members and access'], sections: [] }).missing).toEqual(['area Members and access']);
    const s = coverage([{ ...m, shown: ['settings:Members and permissions'] }], { areas: ['Members and access'], sections: [] });
    expect(s.missing).toEqual([]);
    expect(s.text).toContain('| Members and access | 99-x (Settings › Members and permissions) |');
  });
});
