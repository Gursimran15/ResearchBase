import { fireEvent, screen } from '@testing-library/react';
import { renderLib } from './dialogs/testHarness';
import { LibraryScreen } from './screens/Library';
import { SettingsScreen } from './screens/Settings';
import { HelpScreen } from './screens/Help';

/**
 * Advice that names a place in the application leads to a place that is there (U-09). Every text of the form "Library ›
 * Import" in the sources is followed here on the rendered screens; one that begins with a screen not known here fails.
 */
const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '../../../../packages/{core,domain}/src/**/*.ts', '!**/*.test.*'], { query: '?raw', import: 'default', eager: true });
const advice = new Set(Object.values(sources).flatMap((text) => [...text.matchAll(/\b([A-Z][a-z]+) › ([A-Z][A-Za-z]+(?: (?!can\b|and everything\b)[A-Za-z]+)*)(?: › ([A-Z][A-Za-z ]+?)(?= can\b|[.”"'<,;:(]))?/g)].map((m) => m.slice(1).filter(Boolean).join(' › '))));

/** The longest name of something on the screen that the words begin with. */
const named = (role: string, words: string) => screen.queryAllByRole(role).find((el) => { const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/[…\d]+.*$/, '').trim(); return name.length > 2 && words.startsWith(name); });

describe('advice on the screen can be followed (U-09)', () => {
  it('finds the advice at all', () => { expect(advice.size).toBeGreaterThan(4); });

  it.each([...advice])('%s', (path) => {
    const [first, second, third] = path.split(' › ') as [string, string, string?];
    expect(['Library', 'Settings', 'Help']).toContain(first);
    renderLib(first === 'Library' ? <LibraryScreen params={{}} /> : first === 'Help' ? <HelpScreen params={{}} /> : <SettingsScreen />);
    const at = named('button', second);
    expect(at, `${second} in ${first}`).toBeTruthy();
    fireEvent.click(at!);
    if (third) expect(named('menuitem', third), `${third} in ${second}`).toBeTruthy();
  });
});
