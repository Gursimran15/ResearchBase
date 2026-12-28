import { act, fireEvent, screen, within } from '@testing-library/react';
import { SimulatedCore } from '../../demo/simulatedCore';
import { LibraryScreen } from '../screens/Library';
import { renderLib } from './testHarness';

/** A demonstration whose projection says that keys are shared, and that settles them as the core does (the rules: core, rc1Library.test.ts). */
function withShared() {
  const core = new SimulatedCore({ persist: false });
  const real = core.getSnapshot.bind(core);
  const [a, b] = real().works.filter((w) => !w.group).slice(0, 2).map((w) => w.work);
  let shared = [{ key: 'anoncaches', workIds: [a!.id, b!.id], same: false }, { key: 'sample2020trees', workIds: [a!.id, b!.id], same: true }];
  let [from, to] = [real(), real()];
  const show = () => { from = real(); to = { ...from, sharedKeys: shared }; return to; };
  show();
  vi.spyOn(core, 'getSnapshot').mockImplementation(() => (real() === from ? to : show()));
  const settle = vi.spyOn(core, 'settleSharedKey').mockImplementation((async (key: string) => {
    shared = shared.filter((s) => s.key !== key);
    (core as unknown as { changed(): void }).changed();
  }) as never);
  return { core, settle, a: a!, b: b! };
}
const click = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };

describe('citation keys that may mean several papers (U-31, U-37)', () => {
  it('the library says so, names the papers of each, and goes quiet once all are decided', async () => {
    const { core, settle, a, b } = withShared();
    renderLib(<LibraryScreen params={{}} />, core);
    expect(screen.getByText(/2 citation keys may mean more than one paper/)).toBeVisible();
    await click(screen.getByRole('button', { name: 'Decide…' }));
    const dialog = screen.getByRole('dialog');
    const same = within(dialog).getByRole('region', { name: 'Key sample2020trees' });
    expect(same).toHaveTextContent(a.title);
    expect(same).toHaveTextContent(b.title);
    // Two papers cannot both keep a key: not knowing is no answer there.
    expect(within(same).queryByRole('button', { name: /I do not know/ })).toBeNull();
    await click(within(same).getByRole('button', { name: `sample2020trees means “${b.title}”` }));
    expect(settle).toHaveBeenLastCalledWith('sample2020trees', b.id);
    await click(within(dialog).getByRole('button', { name: 'I do not know what anoncaches means' }));
    expect(settle).toHaveBeenLastCalledWith('anoncaches', null);
    expect(dialog).toHaveTextContent('Every citation key means one paper now.');
    await click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(screen.queryByText(/may mean more than one paper/)).toBeNull();
  });

  it('a refusal is shown and the key stays', async () => {
    const { core, settle, a } = withShared();
    settle.mockRejectedValueOnce(new Error('Choose one of the papers shown with this key.'));
    renderLib(<LibraryScreen params={{}} />, core);
    await click(screen.getByRole('button', { name: 'Decide…' }));
    await click(screen.getByRole('button', { name: `anoncaches means “${a.title}”` }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose one of the papers');
    expect(screen.getByRole('region', { name: 'Key anoncaches' })).toBeVisible();
  });
});
