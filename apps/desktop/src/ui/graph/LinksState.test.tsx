import { act, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PaperLinks } from '@researchbase/domain/graph/links';
import { SimulatedCore } from '../../demo/simulatedCore';
import { ReaderView } from '../reader/ReaderView';
import { DiscoverScreen } from '../screens/Discover';
import { GraphPanel } from './GraphPanel';
import { renderWithCore } from './testUtils';

// Links that could not be read, or have not come yet, are never shown as "there are none" (review M39-02, M39-08).
const NONE = /No links to papers in your library are known|0 connected papers|No links are known/;
const places: [string, () => React.ReactElement][] = [
  ['the graph', () => <GraphPanel workIds={['w-lattice']} scopeLabel="A project" />],
  ['the rings of the first pass', () => <ReaderView tabKey="t1" workId="w-lattice" />],
  ['Discover, in the library', () => <DiscoverScreen params={{ scope: 'local', seed: 'w-lattice' }} />],
];
beforeEach(() => { localStorage.clear(); Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 }); });

describe.each(places)('%s', (_, ui) => {
  const show = async (paperLinks: () => Promise<PaperLinks>) => {
    const core = new SimulatedCore({ persist: false });
    await core.setMode('w-lattice', 'pass1');
    core.paperLinks = paperLinks;
    renderWithCore(ui(), core);
    await act(async () => undefined);
    return document.body.textContent!;
  };
  it('says that the links could not be read, and why', async () => {
    const text = await show(async () => { throw new Error('The database is busy.'); });
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join()).toContain('The links could not be read, so none are shown: The database is busy.');
    expect(text).not.toMatch(NONE);
  });
  it('says that they are being read', async () => {
    const text = await show(() => new Promise(() => {}));
    expect(text).toContain('Reading the links…');
    expect(text).not.toMatch(NONE);
  });
  it('says that there may be more while reference lists are looked through, and nothing once they are', async () => {
    expect(await show(async () => ({ edges: [], listed: [], looking: true }))).toContain('There may be more links.');
  });
  it('says nothing of it when they are all there', async () => {
    expect(await show(async () => ({ edges: [], listed: [] }))).not.toMatch(/Reading the links|could not be read, so|may be more links/);
  });
});
