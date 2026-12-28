import { fireEvent, screen } from '@testing-library/react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from '../dialogs/testHarness';
import { ProjectsScreen } from '../screens/Projects';

describe('a disabled button says why (Run 4 W10.3)', () => {
  it('the reason is shown next to the button and names it, and goes when it no longer holds', async () => {
    renderLib(<ProjectsScreen />, new SimulatedCore({ persist: false }));
    fireEvent.click(await screen.findByRole('button', { name: /New project/ }));
    const create = await screen.findByRole('button', { name: 'Create project' });
    expect(create).toBeDisabled();
    expect(create).toHaveAccessibleDescription('Give the project a name first.');
    expect(screen.getByRole('note')).toHaveTextContent('Give the project a name first.');
    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Synthetic project' } });
    expect(create).toBeEnabled();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('every primary button that waits for something else than its own work gives a reason', () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.tsx') && !p.endsWith('.test.tsx')) files.push(p); } };
    walk(join(__dirname, '..'));
    const silent: string[] = [];
    for (const f of files) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i, all) => {
        const at = line.includes('disabled=') ? i : -1;
        if (at < 0) return;
        const before = all.slice(Math.max(0, i - 3), i + 1).join('\n');
        const button = before.slice(before.lastIndexOf('<button'), before.length);
        if (!/btn-primary/.test(button)) return;
        const cond = /disabled=\{(.*?)\}\s*(?:onClick|>|$|type|style|aria)/.exec(line)?.[1] ?? '';
        // Disabled only while its own work runs: the label says so ("Importing…").
        if (/^(busy|saving|building|adding !== null|action\.disabled|!ready)$/.test(cond.trim())) return;
        // The label itself names what is missing ("Tick the papers to save"), marked data-why="label".
        if (/aria-describedby=|title=|data-why="label"/.test(button)) return;
        silent.push(`${f.slice(f.indexOf('ui'))}:${i + 1}`);
      });
    }
    expect(silent).toEqual([]);
  });
});
