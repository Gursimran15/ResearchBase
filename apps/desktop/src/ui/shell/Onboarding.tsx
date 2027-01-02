import { useState } from 'react';
import { useCore, useIsDemo, useSnap } from '../core';
import { useNav } from '../nav';
import type { CoreSnapshot } from '@researchbase/domain/client';

/** Onboarding options that need a capability of the core; local use needs none. */
const NEEDS: Record<string, string> = { join: 'groupWorkspaces', create: 'groupWorkspaces', server: 'groupWorkspaces', zotero: 'zotero', microsoft: 'microsoft' };
const offered = (snap: CoreSnapshot, id: string) => !NEEDS[id] || snap.capabilities === undefined || snap.capabilities[NEEDS[id]!] === true;
import { Dialog } from '../components/Dialog';

/** First start (REQ-UX-04). Continue locally is the default and needs no account. */
export function Onboarding() {
  const core = useCore();
  const snap = useSnap();
  const demo = useIsDemo();
  const nav = useNav();
  const [problem, setProblem] = useState<string | null>(null);
  type Choice = Parameters<typeof core.completeOnboarding>[0];
  // A refusal is shown here, never left unhandled (review M10-05).
  const choose = async (id: Choice) => {
    setProblem(null);
    try {
      await core.completeOnboarding(id);
      if (demo) return;
      if (id === 'zotero') nav.goArea('library', { dialog: 'zotero' });
      if (id === 'join' || id === 'create') nav.goArea('sync', { dialog: id });
      if (id === 'server') nav.goArea('sync');
      if (id === 'microsoft') nav.goArea('settings', { section: 'integrations' });
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'That choice is not available.');
    }
  };
  const group = snap.workspaces.find((w) => w.kind === 'group');
  const options = [
    { id: 'local', title: 'Continue locally', text: 'Everything stays on this computer. No account, network or server. You can join a group later.' },
    { id: 'join', title: 'Join a research group', text: group ? `You have been invited to ${group.name}. Sign in with your institution or another provider.` : 'Use an invitation from your group’s administrator.' },
    { id: 'create', title: 'Create a group', text: 'In a folder your group already shares, or on a server your group runs. Nothing is created or paid for without your explicit action.' },
    { id: 'zotero', title: 'Connect Zotero', text: 'Import selected collections, with their hierarchy and citation keys.' },
    { id: 'microsoft', title: 'Connect a Microsoft account', text: 'Optional: encrypted copies of your own backups in OneDrive. Needs a registration at Microsoft. Never required for a group.' },
    { id: 'server', title: 'Connect to a server', text: 'For groups that run their own server.' },
  ] as const;
  return (
    <Dialog title={demo ? `Welcome to ResearchBase, ${snap.me.name.split(' ')[0]}` : 'Welcome to ResearchBase'} onClose={() => void choose('local')} wide>
      <p className="muted">How do you want to start? The others can be added later: Zotero in the Library, groups and their servers under Sync and storage.</p>
      <div className="onboard-options">
        {options.map((o, i) => (
          <button key={o.id} type="button" className={`onboard-option ${i === 0 ? 'is-default' : ''}`} onClick={() => void choose(o.id)} data-autofocus={i === 0 ? true : undefined} disabled={!offered(snap, o.id)}>
            <strong>
              {o.title}
              {i === 0 ? ' (default)' : ''}
            </strong>
            <span className="muted small">{offered(snap, o.id) ? o.text : 'Not in this version yet.'}</span>
          </button>
        ))}
      </div>
      {problem && <p className="callout small" role="alert">{problem}</p>}
    </Dialog>
  );
}
