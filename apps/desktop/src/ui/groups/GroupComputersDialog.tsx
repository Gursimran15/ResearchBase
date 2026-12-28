import { useEffect, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { computerName, isRemovalSignIn, type GroupComputer, type GroupComputers } from '@researchbase/domain/groups';
import type { GroupSignInOptions } from '../../remote/remoteCore';
import { Dialog } from '../components/Dialog';
import { shortDate } from '../format';
import { IN_BROWSER, ProviderChoice, useStep } from './GroupDialogs';
import type { GroupsCore } from './GroupsPanel';

/** The person's own computers at a group server: for one that was lost, sold or given away. */
export function GroupComputersDialog({ core, origin, onClose }: { core: GroupsCore; origin: string; onClose: () => void }) {
  const [list, setList] = useState<GroupComputers | null>(null);
  const [remove, setRemove] = useState<{ computer: GroupComputer; providers: GroupSignInOptions['providers'] } | null>(null);
  const [issuer, setIssuer] = useState('');
  const [note, setNote] = useState('');
  const [inBrowser, setInBrowser] = useState(false);
  const { busy, problem, run } = useStep();
  const host = new URL(origin).host;
  const load = () => void run(() => core.groupComputers(origin), setList);
  useEffect(load, [core, origin]);
  const stop = () => { if (inBrowser) void core.groupCancelSignIn().catch(() => undefined); };
  const ask = (computer: GroupComputer) => {
    setNote('');
    void run(() => core.groupProviders(origin), (providers) => { setIssuer(providers[0]?.issuer ?? ''); setRemove({ computer, providers }); });
  };
  const yes = (computer: GroupComputer) => {
    setInBrowser(true);
    void run(async () => {
      try {
        await core.groupRemoveComputer(origin, computer.id, issuer);
      } finally {
        setInBrowser(false);
      }
      return core.groupComputers(origin).catch(() => null);
    }, (v) => {
      setRemove(null);
      setNote(`“${computerName(computer.name)}” was removed. The server refuses it from now on.`);
      setList(v ?? (list && { ...list, computers: list.computers.map((c) => (c.id === computer.id ? { ...c, state: 'removed' } : c)) }));
    });
  };
  const inUse = list?.computers.filter((c) => c.state === 'in-use') ?? [];
  const earlier = list?.computers.filter((c) => c.state !== 'in-use') ?? [];
  return (
    <Dialog
      title={remove ? `Remove “${computerName(remove.computer.name)}”?` : 'Your computers'}
      onClose={() => { stop(); onClose(); }}
      footer={remove ? (
        <>
          <button type="button" className="btn" onClick={() => { stop(); setRemove(null); }}>Back</button>
          <WhyNot when={!busy && !issuer} id="why-groupcomputersdialog-49">{'The group server has not said where to sign in. Check the connection in Group settings.'}</WhyNot>
          <button type="button" className="btn btn-primary" aria-describedby={(!busy && !issuer) ? 'why-groupcomputersdialog-49' : undefined} disabled={busy || !issuer} onClick={() => yes(remove.computer)}>Sign in and remove it</button>
        </>
      ) : <button type="button" className="btn" onClick={onClose}>Close</button>}
    >
      <div className="stack">
        {remove ? (
          <>
            <p>The server refuses that computer at once, in every group on <strong className="mono">{host}</strong>. When it next connects, it locks the groups and removes its copies of their papers, with changes made there that were not sent. Until then, whoever has it can read what is on it.</p>
            <p>You sign in once more, so that nobody who only found this computer open can do this.</p>
            <ProviderChoice options={remove.providers} issuer={issuer} onChange={setIssuer} />
          </>
        ) : (
          <>
            <p>Signed in at <strong className="mono">{host}</strong>{list?.account ? <> as {list.account}</> : null}. Remove one you lost or gave away.</p>
            {list && (
              <ul className="stack" aria-label="Signed in" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {inUse.map((c) => (
                  <li key={c.id} className="row-wrap">
                    <span>{computerName(c.name) || 'Unnamed computer'}{c.here && <strong> (this computer)</strong>}</span>
                    <span className="small muted">signed in {shortDate(c.since)}</span>
                    {!c.here && <button type="button" className="btn btn-sm" aria-label={`Remove… ${computerName(c.name)}, signed in ${shortDate(c.since)}`} disabled={busy} onClick={() => ask(c)}>Remove…</button>}
                  </li>
                ))}
              </ul>
            )}
            {earlier.length > 0 && (
              <details>
                <summary className="small">Earlier sign-ins ({earlier.length})</summary>
                <ul className="small" aria-label="Earlier sign-ins">
                  {earlier.map((c) => <li key={c.id}>{computerName(c.name) || 'Unnamed computer'}, signed in {shortDate(c.since)}: {c.state === 'removed' ? 'removed' : isRemovalSignIn(c.name) ? 'signed out; no papers were copied with it' : 'signed out; copies of papers may still be on it'}</li>)}
                </ul>
              </details>
            )}
          </>
        )}
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
        {!list && problem && <button type="button" className="btn btn-sm" disabled={busy} onClick={load}>Try again</button>}
        <p className="small" role="status">{inBrowser ? IN_BROWSER : !list && busy ? 'Asking the server…' : note}</p>
      </div>
    </Dialog>
  );
}
