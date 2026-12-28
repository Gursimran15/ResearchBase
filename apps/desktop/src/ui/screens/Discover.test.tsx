import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { navProbe, renderWithCore } from '../graph/testUtils';
import { DiscoverScreen, discoveryPayload, PAGE_SIZE } from './Discover';

beforeEach(() => localStorage.clear());

describe('discoveryPayload', () => {
  it('sends public identifiers only and withholds unpublished or identifier-less seeds', () => {
    const p = discoveryPayload(
      [
        { id: 'a', doi: '10.5555/x', status: 'published', title: 'A' },
        { id: 'b', arxiv: '2601.00001', status: 'preprint', title: 'B' },
        { id: 'c', doi: '10.5555/secret', status: 'unpublished', title: 'Secret draft' },
        { id: 'd', status: 'under-review', title: 'No identifier' },
      ],
      ['citing'],
    );
    expect(p.payload.identifiers).toEqual(['doi:10.5555/x', 'arxiv:2601.00001']);
    expect(p.sentIds).toEqual(['a', 'b']);
    expect(p.withheld).toEqual([
      { id: 'c', title: 'Secret draft', why: 'unpublished' },
      { id: 'd', title: 'No identifier', why: 'no public identifier' },
    ]);
    // Titles never appear in what is sent.
    expect(JSON.stringify(p.payload)).not.toMatch(/Secret|draft|No identifier/);
  });

  it('handles no seeds', () => {
    const p = discoveryPayload([], ['reference']);
    expect(p.payload.identifiers).toEqual([]);
    expect(p.withheld).toEqual([]);
  });
});

function ranked() {
  return within(screen.getByRole('region', { name: 'Ranked results' }))
    .queryAllByRole('checkbox')
    .map((c) => c.closest('[data-result-id]')!.getAttribute('data-result-id'));
}

describe('DiscoverScreen', () => {
  it('confirms the exact payload once, then shows paged results and both guard sections', async () => {
    renderWithCore(<DiscoverScreen params={{ seed: 'w-lattice,w-sizeaware,w-rov,w-draft' }} />);
    expect(screen.getByLabelText('What is sent')).toHaveTextContent('Withheld: “Admission and Eviction under One Budget (working draft)” (unpublished)');
    fireEvent.click(screen.getByRole('button', { name: /^Search$/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Send this request?' });
    const payload = within(dialog).getByLabelText('Request payload').textContent!;
    expect(payload).toMatch(/doi:10\.5555/);
    expect(payload).not.toMatch(/working draft/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send and search' }));
    await waitFor(() => expect(ranked().length).toBe(PAGE_SIZE));
    const first = ranked();
    expect(screen.getByText(/Page 1 of 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    const second = ranked();
    expect(second.length).toBeGreaterThan(0);
    expect(second.some((id) => first.includes(id))).toBe(false);
    // Guard sections are always visible and not paged away.
    expect(within(screen.getByRole('region', { name: 'Outside your interests' })).getAllByRole('checkbox').length).toBe(5);
    expect(within(screen.getByRole('region', { name: 'Random from below the cut' })).getAllByRole('checkbox').length).toBeGreaterThan(0);
    // Second search: no repeated confirmation.
    fireEvent.click(screen.getByRole('button', { name: /Search again/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('relation filters narrow results; unticking all disables Search', async () => {
    renderWithCore(<DiscoverScreen params={{ seed: 'w-lattice' }} />);
    fireEvent.click(screen.getByRole('button', { name: /^Search$/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send and search' }));
    await waitFor(() => expect(ranked().length).toBeGreaterThan(0));
    const all = ranked().length;
    fireEvent.click(screen.getByRole('checkbox', { name: 'Same authors' }));
    expect(ranked().length).toBeLessThan(all);
    for (const name of ['References of the seeds', 'Papers citing the seeds', 'Shared references', 'Recent related work']) fireEvent.click(screen.getByRole('checkbox', { name }));
    expect(screen.getByRole('button', { name: /Search again/ })).toBeDisabled();
  });

  it('an open Discover follows to the Local scope when the links of other papers are asked for', async () => {
    function Two() {
      const [params, set] = useState<Record<string, string>>({ seed: 'w-lattice' });
      return <><button type="button" onClick={() => set({ scope: 'local', seed: 'w-sizeaware' })}>other</button><DiscoverScreen params={params} /></>;
    }
    renderWithCore(<Two />);
    expect(screen.queryByText(/Nothing was sent/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'other' }));
    expect(await screen.findByText(/Nothing was sent/)).toBeInTheDocument();
  });

  it('asks for the papers that are similar to a seed too', async () => {
    const core = new SimulatedCore({ persist: false });
    const asked = vi.spyOn(core, 'paperLinks');
    renderWithCore(<DiscoverScreen params={{ scope: 'local', seed: 'w-lattice' }} />, core);
    await waitFor(() => expect(asked).toHaveBeenCalledWith(['w-lattice'], 'around'));
  });

  it('says how many links are drawn and how many papers more are linked (U-23)', async () => {
    const core = new SimulatedCore({ persist: false });
    const [a, b] = core.getSnapshot().works.map((w) => w.work.id).filter((id) => id !== 'w-lattice') as [string, string];
    vi.spyOn(core, 'paperLinks').mockResolvedValue({ edges: [{ from: 'w-lattice', to: a, kind: 'cites' }, { from: b, to: 'w-lattice', kind: 'cites' }, { from: a, to: b, kind: 'cites' }] } as never);
    renderWithCore(<DiscoverScreen params={{ scope: 'local', seed: 'w-lattice' }} />, core);
    expect(await screen.findByText(/3 links drawn; 2 more papers of your library linked with yours\. Nothing was sent/)).toBeInTheDocument();
  });

  it('offline: explains, sends nothing and offers the Local scope', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.setOnline(false);
    renderWithCore(<DiscoverScreen params={{ seed: 'w-lattice' }} />, core);
    fireEvent.click(screen.getByRole('button', { name: /^Search$/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(/needs a network connection/);
    fireEvent.click(screen.getByRole('button', { name: /Use the Local scope/ }));
    expect(screen.getByText(/Nothing was sent/)).toBeInTheDocument();
    expect((await screen.findAllByText(/cited by a seed|cites a seed/)).length).toBeGreaterThan(0);
  });

  it('previews and imports selected results into a project and folder', async () => {
    const { core } = renderWithCore(<DiscoverScreen params={{ seed: 'w-lattice' }} />);
    fireEvent.click(screen.getByRole('button', { name: /^Search$/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send and search' }));
    const box = await screen.findByRole('checkbox', { name: /Select Ghost Entries/ });
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: /Preview and import/ }));
    const dialog = screen.getByRole('dialog', { name: 'Import 1 paper' });
    fireEvent.change(within(dialog).getByLabelText('Project'), { target: { value: 'p-cache' } });
    fireEvent.change(within(dialog).getByLabelText('Folder'), { target: { value: 'c-cache-found' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /^Import 1/ }));
    });
    const w = core.getSnapshot().works.find((x) => x.work.title.startsWith('Ghost Entries'));
    expect(w).toBeTruthy();
    expect(w!.projectIds).toContain('p-cache');
    expect(w!.collectionIds).toContain('c-cache-found');
    expect(w!.work.importedFrom).toBe('discover');
    // Imported papers drop out of later results.
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /Select Ghost Entries/ })).toBeNull());
  });

  it('marks results already in the library and imports them as a merge', async () => {
    renderWithCore(<DiscoverScreen params={{ seed: 'w-sizeaware' }} />);
    fireEvent.click(screen.getByRole('button', { name: /^Search$/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send and search' }));
    const row = (await screen.findByRole('checkbox', { name: /Select Compact Frequency Sketches/ })).closest('[data-result-id]') as HTMLElement;
    expect(within(row).getByText('In your library')).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Preview and import/ }));
    expect(within(screen.getByRole('dialog')).getByText('Merge with existing')).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: /Open/ }));
    const t = navProbe.active!.target;
    expect(t.kind === 'paper' && t.workId).toBe('w-sketch');
  });

  it('the survey recipe turns every relation on', async () => {
    renderWithCore(<DiscoverScreen params={{}} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Recent related work' }));
    expect(screen.getByRole('checkbox', { name: 'Recent related work' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /Survey recipe/ }));
    expect(screen.getByRole('dialog')).toHaveTextContent(/Pass 1 on the top/);
    fireEvent.click(screen.getByRole('button', { name: 'Set up Discover for a survey' }));
    expect(screen.getByRole('checkbox', { name: 'Recent related work' })).toBeChecked();
  });
});
