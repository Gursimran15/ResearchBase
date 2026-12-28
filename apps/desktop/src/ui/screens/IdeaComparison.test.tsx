import { act, fireEvent, screen } from '@testing-library/react';
import { digest } from '@researchbase/domain/ai/pass3';
import { ideaText } from '@researchbase/domain/ideas/novelty';
import type { IdeaComparison as Comparison } from '@researchbase/domain/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderWithCore } from '../graph/testUtils';
import { remoteFake } from '../groups/testCore';
import { setUnshown } from '../reader/aiPrefs';
import { IdeaComparison } from './IdeaComparison';

// What a model said of an idea is never shown as a finding that it is new (TC-AI-03, REQ-IDEA-04).
const snap = new SimulatedCore({ persist: false }).getSnapshot();
const base = snap.ideas[0]!;
const idea = { ...base, linkedWorkIds: ['w-lattice'], fields: { ...base.fields, novelty: '' } };
const said: Comparison = {
  id: 'c', ideaId: idea.id, model: 'model-a', place: 'local', at: '2026-12-19T08:00:00Z', compared: ['w-lattice'], left: 0, of: digest(ideaText(idea)),
  points: [{ workId: 'w-lattice', relation: 'same', text: 'It keeps a <b>second</b> store', quote: 'We keep a second store.', about: ['w-lattice'] }],
};
const on = { ...snap.settings, aiEnabled: true, aiMode: 'cloud-allowed' as const };
const show = (comparison: Partial<Comparison> | null, o: { idea?: typeof idea; settings?: object; calls?: object } = {}) =>
  renderWithCore(<IdeaComparison idea={o.idea ?? idea} />, remoteFake({ ideaComparisons: comparison ? [{ ...said, ...comparison }] : [], settings: { ...on, ...o.settings } }, { ...o.calls }) as never);
const text = () => screen.getByRole('region', { name: 'Compared by a model' }).textContent;
const button = (name: string | RegExp) => screen.getByRole('button', { name });
beforeEach(() => localStorage.clear());

describe('what a model said of an idea', () => {
  it('is called provisional and says that no other paper was looked at, whatever it found', () => {
    for (const points of [said.points, []]) {
      const { unmount } = show({ points });
      expect(text()).toContain('Provisional');
      expect(text()).toContain('from what you have of 1 linked paper. No other paper was looked at, so it does not say that the idea is new.');
      expect(text()!.includes('There is no point to show.')).toBe(points.length === 0);
      unmount();
    }
  });

  it('says when the idea has changed since, and what was left out', () => {
    const { unmount } = show({});
    expect(text()).not.toMatch(/has changed since|left out/);
    unmount();
    show({ left: 2 }, { idea: { ...idea, title: 'Another idea' } });
    expect(text()).toContain('The idea has changed since.');
    expect(text()).toContain('2 points left out: only points with a quotation that is in what was given are shown, and at most twelve.');
  });

  it('is not offered where AI is off, or without a linked paper', () => {
    for (const settings of [{ aiEnabled: false }, { aiMode: 'disabled' }]) {
      const { unmount } = show(null, { settings });
      expect(screen.queryByRole('region', { name: 'Compared by a model' })).toBeNull();
      unmount();
    }
    show(null, { idea: { ...idea, linkedWorkIds: [] } });
    expect(button('Compare with the linked papers')).toBeDisabled();
  });

  it('goes into the field with a click, once', async () => {
    const takeIdeaPoint = vi.fn(async () => undefined);
    const { unmount } = show({}, { calls: { takeIdeaPoint } });
    await act(async () => { fireEvent.click(button('Add to Novelty: It keeps a <b>second</b> store')); });
    expect(takeIdeaPoint).toHaveBeenCalledExactlyOnceWith(idea.id, 'It keeps a <b>second</b> store');
    unmount();
    // As the core writes it: words, without markup.
    show({}, { idea: { ...idea, fields: { ...idea.fields, novelty: 'Mine\nIt keeps a < b>second< /b> store' } } });
    expect(button('In Novelty: It keeps a <b>second</b> store')).toBeDisabled();
  });

  it('is shown before it leaves this computer, also where questions are sent without (review M38-05)', async () => {
    const ready = (place: 'local' | 'cloud') => ({ ok: true, id: 'prepared-1', place, host: 'models.example', model: 'model-a', mode: 'cloud-allowed', confirm: false, scope: 'selection', scopes: [{ id: 'selection', label: 'nuggets and notes' }], messages: [{ role: 'user', content: 'All of it' }], tokens: 10, left: [], cut: [] });
    setUnshown('cloud', true);
    setUnshown('local', true);
    const calls = (place: 'local' | 'cloud') => ({ prepareIdeaAi: vi.fn(async () => ready(place)), sendAi: vi.fn(async () => ({ ok: true, fragmentIds: [] })), cancelAi: vi.fn() });
    const away = calls('cloud');
    const { unmount } = show(null, { calls: away });
    await act(async () => { fireEvent.click(button('Compare with the linked papers')); });
    expect(await screen.findByRole('dialog', { name: 'Before it is sent' })).toHaveTextContent('All of it');
    expect(away.sendAi).not.toHaveBeenCalled();
    // Nothing to choose about that.
    expect(screen.queryByRole('checkbox', { name: /^Send without showing it/ })).toBeNull();
    await act(async () => { fireEvent.click(button('Send to model-a')); });
    expect(away.sendAi).toHaveBeenCalledExactlyOnceWith('prepared-1', true);
    unmount();
    const here = calls('local');
    show(null, { calls: here });
    await act(async () => { fireEvent.click(button('Compare with the linked papers')); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(here.sendAi).toHaveBeenCalledExactlyOnceWith('prepared-1', false);
  });
});
