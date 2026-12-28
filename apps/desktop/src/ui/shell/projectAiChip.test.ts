import { describe, expect, it } from 'vitest';
import { projectAiChip } from './StatusBar';

// Run 5 audit UX-03: the project's AI chip says what holds now, as the status bar does, with the project's rule in its title.
describe('the project page’s AI chip', () => {
  it('AI off for the person: off, whatever the project allows', () => {
    expect(projectAiChip({ aiEnabled: false, aiMode: 'cloud-allowed' }, 'cloud-confirm')).toEqual({ label: 'AI off', off: true, title: "This project's AI rule: cloud, ask each time. AI is turned off in Settings › AI and privacy; the rule applies once it is on." });
  });
  it('the project forbids it', () => {
    expect(projectAiChip({ aiEnabled: true, aiMode: 'cloud-allowed' }, 'disabled')).toMatchObject({ label: 'AI off for this project', off: true });
  });
  it('the stricter of the two holds, and the title says when the person’s own is the stricter', () => {
    expect(projectAiChip({ aiEnabled: true, aiMode: 'cloud-allowed' }, 'local-only')).toEqual({ label: 'AI: local only', off: false, title: "This project's AI rule: local only." });
    expect(projectAiChip({ aiEnabled: true, aiMode: 'local-only' }, 'cloud-allowed')).toEqual({ label: 'AI: local only', off: false, title: "This project's AI rule: cloud allowed. Your own setting, local only, is stricter and holds." });
  });
});
