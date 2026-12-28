import { useEffect, useState } from 'react';
import { Bot } from 'lucide-react';
import type { WhyServed } from '@researchbase/domain/ai/grants';
import type { Id } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { isRemote } from '../../remote/remoteCore';

const PART_WORDS: Record<WhyServed['parts'][number], string> = { details: 'details', abstract: 'abstract', text: 'text', passages: 'passages', notes: 'your notes' };

/**
 * Whether AI applications on this computer can read this paper now (Run 5 G-3: AI-accessible or restricted, shown
 * where it matters), from the same rule the server applies (ADR 0057, `whyServedFor`). Null: not known, shown as
 * nothing.
 */
export function aiReach(why: WhyServed | null): { label: string; title: string; readable: boolean } | null {
  if (!why) return null;
  if (why.served) {
    return { label: 'AI applications can read it', readable: true, title: `What they can read: ${why.parts.map((p) => PART_WORDS[p]).join(', ')}. Settings › AI applications says which, and what was read.` };
  }
  const reason = [why.refusal, why.action].filter(Boolean).join(' ');
  if (why.grants.length) return { label: 'Shared with AI applications, not readable now', readable: false, title: reason || 'Settings › AI applications says why.' };
  return { label: 'Not shared with AI applications', readable: false, title: 'AI applications read only what you share with Share with AI applications…, on the paper’s actions in the library.' };
}

/** The reader's line about AI applications; only in the desktop application, where they can connect. */
export function AiReach({ workId }: { workId: Id }) {
  const core = useCore();
  const snap = useSnap();
  const remote = isRemote(core) ? core : null;
  const [why, setWhy] = useState<WhyServed | null>(null);
  const [asked, setAsked] = useState(0);
  // Grants are made and revoked elsewhere (the library, Settings): asked again when the window comes back to the front.
  useEffect(() => {
    const again = () => setAsked((n) => n + 1);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);
  useEffect(() => {
    if (!remote) return;
    let live = true;
    remote.whyServedFor(workId).then((w) => { if (live) setWhy(w); }, () => { if (live) setWhy(null); });
    return () => { live = false; };
  }, [remote, workId, snap.settings, snap.serving, asked]);
  const r = aiReach(why);
  if (!r) return null;
  return (
    <span className={`row small ${r.readable ? '' : 'muted'}`} title={r.title} data-testid="ai-reach">
      <Bot size={13} aria-hidden /> {r.label}
    </span>
  );
}
