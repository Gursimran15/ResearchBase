import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DiscoveryView, FoundView } from '@researchbase/domain/client';
import { remoteFake } from '../../groups/testCore';
import { NavProvider } from '../../nav';
import { ReaderProvider, type ReaderCtxValue } from '../context';
import { FieldRing } from './FieldRing';

// The field around a paper in the first pass (READ-PONE-03, TC-RD-07). What the services say is tested in the core.
const found = (n: number, how: 'cited' | 'cites', o: Partial<FoundView> = {}): FoundView => ({
  id: `openalex:W${n}`, title: `Found ${n}`, authors: [], year: 2000, venue: '', doi: `10.5555/w${n}`, arxiv: null, citations: n, open: 'unknown', copy: null, topics: [], retracted: false, from: ['OpenAlex'], differs: [], score: 0.5, reasons: [], to: [{ workId: 'w1', how }],
  library: [], canOpen: true, fit: { score: 0, reasons: [], place: 0 }, apart: false, draw: 0, ...o,
});
const view = (o: Partial<DiscoveryView> = {}): DiscoveryView => ({ searchId: 's1', kind: 'around', streams: [], unknown: [], found: [], cut: 10, asked: { far: 5, below: 5 }, survey: null, full: false, named: [], ...o });
const show = (v: DiscoveryView, o: { group?: boolean; calls?: Record<string, unknown> } = {}) => {
  const calls = { previewDiscovery: vi.fn(async () => ({ ok: true, id: 's1', to: [{ name: 'OpenAlex', host: 'api.openalex.org' }], words: null, identifiers: [{ title: 'Mine', value: 'doi:10.5555/mine' }], withheld: [] })), startDiscovery: vi.fn(async () => v), moreDiscovery: vi.fn(async () => v), seeDiscovery: vi.fn(async () => v), closeDiscovery: vi.fn(), updatePass1: vi.fn(async () => undefined), planDiscovered: vi.fn(async () => { throw new Error('This search is not open any more.'); }), ...o.calls };
  const core = remoteFake({}, calls);
  const value = { core, snap: core.getSnapshot(), reader: { pass1: { neighbours: ['w-kept'] } }, wv: { work: { id: 'w1' }, ...(o.group ? { group: { name: 'Synthetic group' } } : {}) } } as unknown as ReaderCtxValue;
  const r = render(<NavProvider persist={false}><ReaderProvider value={value}><FieldRing core={core} /></ReaderProvider></NavProvider>);
  return { ...r, calls };
};
const look = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Look up the field around it' })); }); await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send and search' })); }); };
const items = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((i) => /Found \d+/.exec(i.textContent!)![0]);

describe('the outer ring', () => {
  it('asks by the paper’s identifier after showing it, and names the best known on both sides, people and places', async () => {
    const { calls } = show(view({
      found: [...[3, 9, 1, 7, 5, 8].map((n) => found(n, 'cited')), found(20, 'cites'), found(21, 'cites', { citations: null })],
      survey: { shared: [], waiting: 0, authors: [{ id: 'A1', name: 'Ada Example', papers: 4 }], venues: [] },
    }));
    expect(calls.previewDiscovery).not.toHaveBeenCalled();
    await look();
    expect(calls.previewDiscovery).toHaveBeenCalledExactlyOnceWith({ kind: 'around', workIds: ['w1'], relations: ['reference', 'citing'] });
    expect(items('Most cited of what it cites')).toEqual(['Found 9', 'Found 8', 'Found 7', 'Found 5', 'Found 3']);
    expect(items('Most cited of what cites it')).toEqual(['Found 20', 'Found 21']);
    expect(document.body.textContent).toContain('People who recur here: Ada Example (4)');
    expect(document.body.textContent).toContain('Places that recur here: none known to recur');
  });

  it('always names what was sent, and of how many the most cited are (review M41-06, M41-10)', async () => {
    const stream = (key: string, o: object = {}) => ({ key, label: key, service: 'OpenAlex', total: 120, seen: 50, more: true, ...o });
    const { unmount } = show(view({ found: [found(1, 'cited')], streams: [stream('reference'), stream('citing', { total: 3, seen: 3, more: false })] }));
    expect(document.body.textContent).toContain('Before the first such search you see what is sent; here it is always named.');
    await look();
    expect(document.body.textContent).toContain('Sent to OpenAlex: doi:10.5555/mine.');
    expect(items('Most cited of the first 50 of what it cites')).toEqual(['Found 1']);
    expect(document.body.textContent).toContain('Most cited of what cites it');
    unmount();
  });

  it('only a paper that is in the library can be kept as a neighbour; another is imported first', async () => {
    const { calls } = show(view({ found: [found(1, 'cited', { library: [{ workId: 'w-mine', reason: 'doi' }] as never }), found(2, 'cited'), found(3, 'cited', { library: [{ workId: 'w-like', reason: 'title' }] as never })] }));
    await look();
    expect(screen.getAllByRole('checkbox').map((c) => c.getAttribute('aria-label'))).toEqual(['Keep Found 1 as a neighbour']);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(calls.updatePass1).toHaveBeenCalledExactlyOnceWith('w1', { neighbours: ['w-kept', 'w-mine'] });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import Found 2' })); });
    expect(calls.planDiscovered).toHaveBeenCalledExactlyOnceWith('s1', ['openalex:W2']);
    expect(screen.getByRole('alert').textContent).toBe('This search is not open any more.');
  });

  it('says why nothing is known, also where a service failed', async () => {
    show(view({ unknown: [{ title: 'Mine', why: 'No service knows it', how: 'unknown' }], streams: [{ key: 'citing', label: 'What cites them', service: 'OpenAlex', total: null, seen: 0, more: true, problem: 'OpenAlex failed (500).' }] }));
    await look();
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toEqual(['No service knows it.', 'What cites them: OpenAlex failed (500).']);
    expect(document.body.textContent).toContain('Nothing is known of what it cites.');
  });

  it('a group’s paper is not used for a search, and that is said', () => {
    const { calls } = show(view(), { group: true });
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.body.textContent).toContain('This paper belongs to Synthetic group. Papers of a group are not used for searches outside.');
    expect(calls.previewDiscovery).not.toHaveBeenCalled();
  });
});
