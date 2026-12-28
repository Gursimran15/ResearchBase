import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { SimulatedCore } from '../demo/simulatedCore';
import { App } from '../ui/App';
import { CoreProvider } from '../ui/core';
import { NavProvider } from '../ui/nav';
import { renderLib } from '../ui/dialogs/testHarness';
import { find, nameOf, roleOf } from './find';
import { leaveTour, runningTour, startTour, type Tour } from './model';
import { TourPanel } from './TourPanel';

beforeEach(() => {
  localStorage.clear();
  leaveTour();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
});

const TEST_TOURS: Tour[] = [
  {
    id: 't', area: 'library', title: 'A test tour', minutes: 1,
    steps: [
      { say: 'First, a control that is there.', target: { role: 'button', name: 'Import' }, show: 'click', until: { visible: { role: 'menuitem', name: 'Add by DOI or arXiv ID…' } } },
      { say: 'Then one that is not.', target: { role: 'button', name: 'No such control' } },
      { say: 'The end.' },
    ],
  },
];
const withTours = (core = new SimulatedCore({ persist: false }), demo = true) =>
  render(<CoreProvider core={core} demo={demo}><NavProvider persist={false}><App /><TourPanel tours={TEST_TOURS} /></NavProvider></CoreProvider>);

describe('finding a control by role and name (ADR 0053 §2)', () => {
  it('roles from tags and attributes, names from labels, aria and text; hidden ones are not found', () => {
    document.body.innerHTML = `
      <button aria-label="Close">×</button><button><svg aria-hidden="true"></svg> Import <span aria-hidden="true">⌄</span></button>
      <label for="q">Search library</label><input id="q" type="search"><label>Year from <input type="text"></label>
      <span id="h">Papers</span><table role="grid" aria-labelledby="h"><tr><th>Title</th></tr><tr><td>One</td></tr></table>
      <div hidden><button>Hidden</button></div><a>no href</a><a href="#x">A link</a>`;
    expect(find({ role: 'button', name: 'Close' })).not.toBeNull();
    expect(find({ role: 'button', name: 'Import' })).not.toBeNull();
    expect(find({ role: 'searchbox', name: 'Search library' })).not.toBeNull();
    expect(find({ role: 'textbox', name: 'Year from' })).not.toBeNull();
    expect(nameOf(find({ role: 'row', within: { role: 'grid', name: 'Papers' }, index: 1 })!)).toBe('One');
    expect(find({ role: 'button', name: 'Hidden' })).toBeNull();
    expect(find({ role: 'link', name: 'A link' })).not.toBeNull();
    expect(roleOf(document.querySelector('a:not([href])')!)).toBeNull();
    document.body.innerHTML = '';
  });
});

describe('the tour panel (TC-UX-10)', () => {
  it('starts in the tour’s area with the focus on it; a step is announced; Next waits with its reason; Show me does the step and the tour moves on', async () => {
    renderLib(<App />);
    expect(await screen.findByRole('heading', { name: /Good to see you/ })).toBeInTheDocument();
    act(() => startTour('library'));
    const panel = await screen.findByRole('region', { name: 'The library' });
    await waitFor(() => expect(document.activeElement).toBe(panel));
    expect(await screen.findByRole('grid', { name: 'Papers' })).toBeInTheDocument();
    expect(screen.getByText(/This is your library/)).toHaveAttribute('aria-live', 'polite');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Step 2 of 7');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show me' })).toBeEnabled());
    const next = screen.getByRole('button', { name: 'Next' });
    expect(next).toBeDisabled();
    expect(next).toHaveAccessibleDescription('Do this step first, or choose Show me.');
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(await screen.findByText('Step 3 of 7')).toBeInTheDocument();
  });

  it('a control not on screen is said, with Skip this step; Back goes back', async () => {
    withTours();
    fireEvent.click(await screen.findByRole('button', { name: 'Library' }));
    await screen.findByRole('grid', { name: 'Papers' });
    act(() => startTour('t'));
    await screen.findByText('Step 1 of 3');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show me' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    await screen.findByText('Step 2 of 3');
    expect(await screen.findByText(/looks for the button “No such control”, which is not on screen/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Skip this step' }));
    expect(await screen.findByText('Step 3 of 3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Step 2 of 3')).toBeInTheDocument();
  });

  it('Escape in the panel leaves the tour; F6 goes between the panel and the application', async () => {
    withTours();
    const search = await screen.findByRole('button', { name: 'Library' });
    search.focus();
    act(() => startTour('t'));
    const panel = await screen.findByRole('region', { name: 'A test tour' });
    await waitFor(() => expect(document.activeElement).toBe(panel));
    fireEvent.keyDown(window, { key: 'F6' });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(window, { key: 'F6' });
    expect(document.activeElement).toBe(panel);
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(runningTour()).toBeNull();
    expect(screen.queryByRole('region', { name: 'A test tour' })).toBeNull();
  });

  it('by keyboard alone: Next keeps the focus, the same live region says each step, and a gone button gives the focus to the panel (review R4-4-04)', async () => {
    const user = userEvent.setup();
    renderLib(<App />);
    act(() => startTour('graph'));
    const panel = await screen.findByRole('region', { name: 'The graph' });
    await waitFor(() => expect(document.activeElement).toBe(panel));
    const live = panel.querySelector('[aria-live="polite"]')!;
    expect(live).toHaveTextContent('The graph shows your papers');
    const next = screen.getByRole('button', { name: 'Next' });
    next.focus();
    await user.keyboard('{Enter}');
    await screen.findByText('Step 2 of 5');
    // The same nodes: the button kept the focus, and the live region's text changed in place.
    expect(document.activeElement).toBe(next);
    expect(panel.querySelector('[aria-live="polite"]')).toBe(live);
    expect(live).toHaveTextContent('Narrow it to some years');
    expect(screen.getByRole('region', { name: 'The graph' })).toBe(panel);
    await user.keyboard('{Enter}');
    await screen.findByText('Step 3 of 5');
    expect(document.activeElement).toBe(next);
    expect(live).toHaveTextContent('Fit puts the whole graph on screen');
  });

  it('Next pressed into a step that waits leaves the focus on what can be used, never a disabled Next (review R4-4b-03)', async () => {
    const user = userEvent.setup();
    renderLib(<App />);
    act(() => startTour('library'));
    const panel = await screen.findByRole('region', { name: 'The library' });
    await screen.findByRole('grid', { name: 'Papers' });
    const next = screen.getByRole('button', { name: 'Next' });
    next.focus();
    await user.keyboard('{Enter}');
    await screen.findByText('Step 2 of 7');
    // The step waits for the Import menu: Next is disabled from its first picture, and the focus is on Show me.
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show me' })));
    expect(panel.contains(document.activeElement)).toBe(true);
    // The step before's look is never shown: no "not on screen" for this step's control, which is there.
    expect(screen.queryByText(/which is not on screen/)).toBeNull();
    // Show me by Enter: the menu opens and has the focus, as a menu does; the step after is about it.
    await user.keyboard('{Enter}');
    await screen.findByText('Step 3 of 7');
    expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
    // F6, pressed where the focus is, goes back to the panel, where nothing disabled has the focus.
    fireEvent.keyDown(document.activeElement!, { key: 'F6' });
    expect(document.activeElement).toBe(panel);
  });

  it('the panel never takes the focus from where the person works, while the step is looked at again and again', async () => {
    renderLib(<App />);
    act(() => startTour('library'));
    await screen.findByRole('region', { name: 'The library' });
    const search = await screen.findByRole('searchbox', { name: 'Search library' });
    fireEvent.pointerDown(search);
    search.focus();
    search.blur();
    // The focus is on the document now, after the person was working outside the panel: it stays there.
    await new Promise((r) => setTimeout(r, 400));
    expect(document.activeElement).toBe(document.body);
  });

  it('a tour started again from a later step begins again at its first step and area (review R4-4b)', async () => {
    renderLib(<App />);
    act(() => startTour('library'));
    const panel = await screen.findByRole('region', { name: 'The library' });
    await screen.findByRole('grid', { name: 'Papers' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Step 2 of 7');
    fireEvent.click(screen.getByRole('button', { name: 'Wiki' }));
    act(() => startTour('library'));
    await screen.findByText('Step 1 of 7');
    await screen.findByRole('grid', { name: 'Papers' });
    const again = screen.getByRole('region', { name: 'The library' });
    await waitFor(() => expect(document.activeElement).toBe(again));
    expect(again).not.toBe(panel);
  });

  it('a focused button gone with its step (Skip this step, at the last step) gives the focus to the panel, not the document', async () => {
    const user = userEvent.setup();
    withTours();
    fireEvent.click(await screen.findByRole('button', { name: 'Library' }));
    await screen.findByRole('grid', { name: 'Papers' });
    act(() => startTour('t'));
    const panel = await screen.findByRole('region', { name: 'A test tour' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show me' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    await screen.findByText('Step 2 of 3');
    const skip = await screen.findByRole('button', { name: 'Skip this step' });
    skip.focus();
    await user.keyboard('{Enter}');
    await screen.findByText('Step 3 of 3');
    expect(skip.isConnected).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(panel));
  });

  it('Finish keeps the tour as taken in the settings; Help › Tours shows it and can forget it', async () => {
    const { core } = renderLib(<App />);
    act(() => startTour('graph'));
    await screen.findByRole('region', { name: 'The graph' });
    for (let i = 0; i < 4; i++) {
      await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Finish' }));
    await waitFor(() => expect(core.getSnapshot().settings.tours?.done).toEqual(['graph']));
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tours' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tours' });
    expect(dialog).toHaveTextContent('The graph1 min taken');
    fireEvent.click(screen.getByRole('button', { name: 'Forget the tours taken and turned down' }));
    await waitFor(() => expect(core.getSnapshot().settings.tours?.done).toEqual([]));
    fireEvent.click(screen.getByRole('button', { name: 'Start the tour: Research ideas' }));
    expect(await screen.findByRole('region', { name: 'Research ideas' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Tours' })).toBeNull();
  });
});

describe('the offer at the first visit to an area (ADR 0053 §3)', () => {
  it('outside the demonstration: offered once, taking no focus; Not now is kept; Start starts the tour', async () => {
    const core = new SimulatedCore({ persist: false });
    render(<CoreProvider core={core} demo={false}><NavProvider persist={false}><App /></NavProvider></CoreProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Library' }));
    const offer = await screen.findByRole('region', { name: 'Tour offer' });
    expect(offer.contains(document.activeElement)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(core.getSnapshot().settings.tours?.declined).toEqual(['library']));
    expect(screen.queryByRole('region', { name: 'Tour offer' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Wiki' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start the tour' }));
    expect(await screen.findByRole('region', { name: 'The wiki' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Tour offer' })).toBeNull();
  });

  it('not in the demonstration', async () => {
    renderLib(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Library' }));
    await screen.findByRole('grid', { name: 'Papers' });
    expect(screen.queryByRole('region', { name: 'Tour offer' })).toBeNull();
  });
});
