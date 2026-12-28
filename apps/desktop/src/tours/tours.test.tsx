import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { SimulatedCore } from '../demo/simulatedCore';
import { App } from '../ui/App';
import { renderLib } from '../ui/dialogs/testHarness';
import { describe as say, find } from './find';
import { leaveTour, met, startTour } from './model';
import { TOURS } from './tours';

beforeEach(() => {
  localStorage.clear();
  leaveTour();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
});

/**
 * Every tour to its end in the window, with the demonstration's core, pressing *Show me* at each step (ADR 0053 §4).
 * A step whose control is missing or whose condition never comes true fails with the tour and the step named.
 */
describe('every tour runs to its end (TC-UX-10)', () => {
  for (const tour of TOURS.filter((t) => !t.appOnly)) {
    it(`${tour.id}: ${tour.steps.length} steps`, async () => {
      renderLib(<App />, new SimulatedCore({ persist: false }));
      act(() => startTour(tour.id));
      const panel = await screen.findByRole('region', { name: tour.title });
      await waitFor(() => expect(document.activeElement).toBe(panel));
      for (const [n, step] of tour.steps.entries()) {
        const where = `tour “${tour.id}”, step ${n + 1} (“${step.say.slice(0, 40)}…”)`;
        await waitFor(() => expect(screen.getByText(`Step ${n + 1} of ${tour.steps.length}`), where).toBeInTheDocument());
        if (step.target) await waitFor(() => expect(find(step.target!), `${where}: ${say(step.target!)} not found`).not.toBeNull());
        if (step.show) {
          await waitFor(() => expect(screen.getByRole('button', { name: 'Show me' }), `${where}: Show me`).toBeEnabled());
          fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
        }
        if (step.until) await waitFor(() => expect(met(step.until!), `${where}: its condition did not come true`).toBe(true));
        if (n === tour.steps.length - 1) {
          fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
          break;
        }
        // A condition that came true moves the tour on by itself; otherwise Next does, once it is enabled.
        const moved = () => screen.queryByText(`Step ${n + 2} of ${tour.steps.length}`) !== null;
        await waitFor(() => expect(moved() || !(screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled, `${where}: neither moved on nor Next enabled`).toBe(true));
        if (!moved()) fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      }
      await waitFor(() => expect(screen.queryByRole('region', { name: tour.title })).toBeNull());
    });
  }
});
