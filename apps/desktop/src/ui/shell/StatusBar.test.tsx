import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AiPrivacyMode, PublicationStatus } from '@researchbase/domain/types';
import { SimulatedCore } from '../../demo/simulatedCore';
import { CoreProvider } from '../core';
import { remoteFake } from '../groups/testCore';
import { NavProvider, useNav } from '../nav';
import { StatusBar } from './StatusBar';

function Open({ workId }: { workId: string }) {
  const nav = useNav();
  return <button type="button" onClick={() => nav.openPaper(workId)}>open</button>;
}
/** The status bar with one paper open that is in two projects. */
function bar(o: { mine: AiPrivacyMode; on?: boolean; projects: [AiPrivacyMode, AiPrivacyMode]; status?: PublicationStatus; unsaid?: boolean; own?: AiPrivacyMode }): string {
  const base = new SimulatedCore({ persist: false }).getSnapshot();
  const [one, two] = base.projects;
  const { aiPolicy: _none, statusConfirmed: _said, ...work } = base.works.find((w) => w.work.id === 'w-lattice')!.work;
  const core = remoteFake({
    settings: { ...base.settings, aiEnabled: o.on ?? true, aiMode: o.mine },
    projects: [{ ...one!, aiPolicy: o.projects[0] }, { ...two!, aiPolicy: o.projects[1] }],
    works: [{ ...base.works.find((w) => w.work.id === 'w-lattice')!, work: { ...work, status: o.status ?? 'published', ...(o.unsaid ? {} : { statusConfirmed: { status: o.status ?? 'published', at: work.addedAt } }), ...(o.own ? { aiPolicy: o.own } : {}) }, projectIds: [one!.id, two!.id] }],
  });
  const { unmount } = render(<CoreProvider core={core} demo={false}><NavProvider persist={false}><Open workId="w-lattice" /><StatusBar onOpenPalette={() => undefined} /></NavProvider></CoreProvider>);
  act(() => screen.getByRole('button', { name: 'open' }).click());
  const text = screen.getByTitle('AI and privacy mode in force for the current item').textContent!;
  unmount();
  return text;
}

describe('the rule for AI in the status bar (REQ-AI-03)', () => {
  it('is the strictest of one’s own, the paper’s and those of all its projects', () => {
    const open: [AiPrivacyMode, AiPrivacyMode] = ['cloud-allowed', 'cloud-allowed'];
    expect(bar({ mine: 'cloud-allowed', projects: open })).toContain('AI: cloud allowed');
    expect(bar({ mine: 'cloud-allowed', projects: ['cloud-allowed', 'local-only'] })).toContain('AI: local only');
    expect(bar({ mine: 'lab-only', projects: open })).toContain('AI: group server only');
    expect(bar({ mine: 'cloud-allowed', projects: open, status: 'under-review' })).toContain('AI: local only');
    // Published by what a source says, and nobody's word (U-24).
    expect(bar({ mine: 'cloud-allowed', projects: open, unsaid: true })).toContain('AI: local only');
    expect(bar({ mine: 'cloud-allowed', projects: open, status: 'under-review', own: 'cloud-confirm' })).toContain('AI: cloud, ask each time');
    expect(bar({ mine: 'cloud-allowed', projects: open, own: 'disabled' })).toContain('AI off for this paper');
    expect(bar({ mine: 'cloud-allowed', projects: ['cloud-allowed', 'disabled'] })).toContain('AI off for this paper');
    expect(bar({ mine: 'cloud-allowed', on: false, projects: open })).toBe('AI off');
  });
});
