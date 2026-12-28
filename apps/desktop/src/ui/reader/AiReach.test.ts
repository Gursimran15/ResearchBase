import { describe, expect, it } from 'vitest';
import type { WhyServed } from '@researchbase/domain/ai/grants';
import { aiReach } from './AiReach';

// Run 5 G-3: whether AI applications can read the paper, said in the reader from the server's own rule (ADR 0057).
const why = (o: Partial<WhyServed>): WhyServed => ({ served: false, parts: [], lines: [], refusal: null, action: null, grants: [], ...o });
const grant = { id: 'g1', target: 'paper' as const, targetId: 'w1', parts: ['details' as const], until: 'revoked' as const, madeAt: '2026-12-27T00:00:00Z' };

describe('the reader’s line about AI applications', () => {
  it('says nothing while it is not known', () => {
    expect(aiReach(null)).toBeNull();
  });

  it('readable: says so, and what they can read', () => {
    expect(aiReach(why({ served: true, parts: ['details', 'text', 'notes'], grants: [grant] }))).toEqual({
      label: 'AI applications can read it', readable: true,
      title: 'What they can read: details, text, your notes. Settings › AI applications says which, and what was read.',
    });
  });

  it('shared but refused by a rule: says it is not readable now, and the rule with what to do', () => {
    const r = aiReach(why({ grants: [grant], refusal: 'Sharing with AI applications is off.', action: 'Turn it on in Settings › AI applications.' }));
    expect(r).toEqual({ label: 'Shared with AI applications, not readable now', readable: false, title: 'Sharing with AI applications is off. Turn it on in Settings › AI applications.' });
  });

  it('not shared: says so, and how to share', () => {
    const r = aiReach(why({ refusal: 'Nothing covers this paper.' }));
    expect(r?.label).toBe('Not shared with AI applications');
    expect(r?.readable).toBe(false);
    expect(r?.title).toMatch(/Share with AI applications…/);
  });
});
