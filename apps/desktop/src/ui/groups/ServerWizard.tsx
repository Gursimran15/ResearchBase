import { useEffect, useId, useState } from 'react';
import { DEFAULT_STORAGE_GB, SERVER_NAME, type PreparedServer, type ServerKind } from '@researchbase/domain/serverPrep';
import type { GroupView } from '@researchbase/domain/groups';
import { WhyNot } from '../components/WhyNot';
import type { GroupsCore } from './GroupsPanel';
import { Command, ps } from './RunServerGuide';
import { SYSTEM, sh, TERMINAL, type System } from '../system';

/**
 * The administrator's wizard (ADR 0052 §4, §5): ResearchBase prepares a folder on this computer, the administrator
 * runs one script, pastes the address back, and the wizard creates the group with this computer's key. Nothing is done
 * at Cloudflare from here, and no Cloudflare credential is ever held.
 */

type WizardCore = Pick<GroupsCore, 'serverPrepared' | 'serverPrepare' | 'serverUpgrade' | 'serverFinish' | 'serverForget'>;

const said = (e: unknown) => (e instanceof Error && e.message ? e.message : 'That did not work.');
/** https and a name with nothing after it; with `loopback`, also a server on this computer, as for a trial. */
const isAddress = (s: string, loopback = false) => {
  try {
    const u = new URL(s.trim());
    const plain = u.pathname === '/' && !u.search && !u.hash && !u.username && !u.password;
    return plain && (u.protocol === 'https:' || (loopback && u.protocol === 'http:' && u.hostname === '127.0.0.1'));
  } catch {
    return false;
  }
};

/** The two lines that run the deploy script in the prepared folder, in the shell of this system (ADR 0056). */
export function deployCommand(folder: string, system: System): string {
  return system === 'windows' ? `Set-Location -LiteralPath ${ps(folder)}\nnode deploy.mjs` : `cd ${sh(folder)}\nnode deploy.mjs`;
}

export function ServerWizard({ core, kind, onCreated, system = SYSTEM }: { core: WizardCore; kind: ServerKind; onCreated: (g: GroupView) => void; system?: System }) {
  const id = useId();
  const [prepared, setPrepared] = useState<PreparedServer[]>([]);
  const [name, setName] = useState('');
  const [gb, setGb] = useState(String(DEFAULT_STORAGE_GB));
  const [origin, setOrigin] = useState('');
  const [current, setCurrent] = useState<PreparedServer | null>(null);
  const [address, setAddress] = useState('');
  const [group, setGroup] = useState('');
  const [person, setPerson] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [upgraded, setUpgraded] = useState<{ folder: string; kind: ServerKind; name: string } | null>(null);
  /** The prepared server whose forgetting waits for a second choice: it drops the only copy of its code (R4-3-07). */
  const [forgetting, setForgetting] = useState<string | null>(null);
  const [created, setCreated] = useState<GroupView | null>(null);

  const load = () => core.serverPrepared().then(setPrepared, () => setPrepared([]));
  useEffect(() => { void load(); }, []);

  const step = async <T,>(f: () => Promise<T>, then: (v: T) => void) => {
    setBusy(true);
    setProblem(null);
    try {
      then(await f());
    } catch (e) {
      setProblem(said(e));
    } finally {
      setBusy(false);
    }
  };

  const nameWrong = name !== '' && !SERVER_NAME.test(name);
  const gbWrong = !/^\d{1,5}$/.test(gb.trim()) || Number(gb) < 1 || Number(gb) > 10_000;
  const originWrong = kind === 'self-hosted' && !isAddress(origin);
  const cannotPrepare = !SERVER_NAME.test(name) ? 'Give the server a name first.' : gbWrong ? 'Give the storage limit in whole gigabytes.' : originWrong ? 'Give the address members will use.' : null;
  const prepare = () => void step(() => core.serverPrepare({ kind, name, storageGb: Number(gb), ...(kind === 'self-hosted' ? { origin: origin.trim() } : {}) }), (s) => {
    if (!s) return;
    setCurrent(s);
    if (kind === 'self-hosted') setAddress(new URL(origin.trim()).origin);
    void load();
  });
  const upgrade = () => void step(() => core.serverUpgrade(), (u) => { if (u) setUpgraded(u); });
  const cannotCreate = !isAddress(address, true) ? 'Paste the address first.' : !group.trim() ? 'Give the group a name.' : !person.trim() ? 'Give your name as the group will see it.' : null;
  const finish = () => void step(() => core.serverFinish(current!.id, address.trim(), group.trim(), person.trim()), (g) => { setCreated(g); void load(); });

  if (created) {
    return (
      <div className="stack" role="region" aria-label="The group was created">
        <div className="callout callout-ok small" role="status">The group {created.name} was created at {created.origin}, with you as its owner. This computer no longer keeps the creator’s code.</div>
        <ol className="stack steps" style={{ paddingLeft: 18 }}>
          <li><strong>Invite the first member:</strong> open the group’s <em>Members</em> and choose <em>Make an invitation</em>. Send the link; when they join, they read you a check code, by phone or in person, and you approve them with it.</li>
          <li><strong>Make a second owner</strong> as soon as one member is approved. Your key is on this computer only: if it is lost, the group has no owner, and only the server’s administrator could make a new one, with the steps of the guide.</li>
          <li><strong>Keep a copy of the whole folder,</strong> with its <span className="mono">server-key.json</span> and <span className="mono">operator.token</span>, in a safe place apart from this computer, and keep the folder itself here for upgrades. Never prepare a new folder for this server: a new folder has a new key, and every member would be shut out.</li>
        </ol>
        <div className="row"><button type="button" className="btn btn-primary" onClick={() => onCreated(created)}>Done</button></div>
      </div>
    );
  }

  if (current) {
    const command = deployCommand(current.folder, system);
    const terminal = TERMINAL[system];
    return (
      <div className="stack">
        <div className="callout callout-ok small" role="status">The folder is ready: <span className="mono">{current.folder}</span>. Nothing was sent anywhere.</div>
        <ol className="stack steps" style={{ paddingLeft: 18 }}>
          {kind === 'cloudflare' ? (
            <>
              <li><strong>A Cloudflare account</strong>, made by you at <a href="https://dash.cloudflare.com/sign-up" target="_blank" rel="noreferrer noopener">dash.cloudflare.com</a>. Cloudflare may ask for a payment method before it switches R2, its file storage, on; up to 10 GB are kept without charge.</li>
              <li><strong>Node.js</strong> from <a href="https://nodejs.org" target="_blank" rel="noreferrer noopener">nodejs.org</a>, installed with its default choices.</li>
              <li>
                <strong>Run the script</strong> in a terminal: {terminal.openIn}, then type <span className="mono">node deploy.mjs</span>. Or paste these two lines into {terminal.name}:
                <Command label="Deploy commands" text={command} />
                Your browser opens Cloudflare’s own sign-in page; ResearchBase never sees it. If a step fails, run the script again: nothing is made twice.
              </li>
              <li><strong>Paste the address</strong> the script shows at its end.</li>
            </>
          ) : (
            <>
              <li><strong>Copy the folder</strong> to the computer that is to run the server. It needs Node.js 22.13 or later.</li>
              <li><strong>Put a web server with a certificate</strong> in front of it, for <span className="mono">{address}</span>, as the folder’s README.txt and the guide <em>Self-hosting</em> show.</li>
              <li><strong>Start it</strong> in that folder: <Command label="Start command" text="node --env-file=server.env server/server.mjs" /></li>
              <li><strong>Come back here</strong> once it answers at its address.</li>
            </>
          )}
        </ol>
        <div className="field">
          <label htmlFor={`${id}-address`}>Address of the server</label>
          <input id={`${id}-address`} className="input mono" value={address} placeholder={kind === 'cloudflare' ? `https://${current.name}.….workers.dev` : 'https://…'} spellCheck={false} autoComplete="off" readOnly={busy} onChange={(e) => setAddress(e.target.value)} />
          {address.trim() !== '' && !isAddress(address, true) && <div className="callout callout-warn small" role="alert">The address starts with https:// and has nothing after the name.</div>}
        </div>
        <div className="field">
          <label htmlFor={`${id}-group`}>Name of the group</label>
          <input id={`${id}-group`} className="input" value={group} maxLength={200} readOnly={busy} onChange={(e) => setGroup(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`${id}-person`}>Your name, as the group will see it</label>
          <input id={`${id}-person`} className="input" value={person} maxLength={60} readOnly={busy} autoComplete="name" onChange={(e) => setPerson(e.target.value)} />
        </div>
        <div className="row">
          <button type="button" className="btn btn-primary" disabled={busy || cannotCreate !== null} aria-describedby={cannotCreate ? `${id}-why-create` : undefined} onClick={finish}>{busy ? 'Creating…' : 'Create the group'}</button>
          <WhyNot when={!busy && cannotCreate} id={`${id}-why-create`}>{cannotCreate ?? ''}</WhyNot>
        </div>
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
      </div>
    );
  }

  const waiting = prepared.filter((s) => s.kind === kind && s.creatorCode);
  return (
    <div className="stack">
      <p className="small">
        {kind === 'cloudflare'
          ? 'ResearchBase prepares a folder on this computer with the server and a script. You then make a Cloudflare account, run the script once, and paste the address it shows. Members never need a terminal or an account.'
          : 'ResearchBase prepares a folder with the server and its settings, for a computer of the group that is always on, with an address and a certificate. Members never need a terminal or an account.'}
      </p>
      {waiting.length > 0 && (
        <section className="stack" style={{ gap: 4 }} aria-label="Servers you prepared">
          <strong className="small">Servers you prepared, with no group yet</strong>
          <ul className="stack" style={{ gap: 4, paddingLeft: 18 }}>
            {waiting.map((s) => (
              <li key={s.id} className="stack" style={{ gap: 4 }}>
                <div className="row">
                  <span><strong>{s.name}</strong> <span className="small muted mono">{s.folder}</span></span>
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setCurrent(s)}>Continue with {s.name}</button>
                  <button type="button" className="btn btn-sm btn-ghost" disabled={busy || forgetting === s.id} onClick={() => setForgetting(s.id)}>Forget {s.name}</button>
                </div>
                {forgetting === s.id && (
                  <div className="callout callout-warn small stack" role="group" aria-label={`Forget ${s.name}?`}>
                    <span>
                      This computer keeps the only copy of the creator’s code of {s.name}, which creates its group. Once forgotten, a group can be created on that server only after a new code is set on it by hand, with the steps of the guide. The folder stays where it is.
                    </span>
                    <div className="row">
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setForgetting(null)}>Keep it</button>
                      <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void step(() => core.serverForget(s.id), () => { setForgetting(null); void load(); })}>Forget {s.name} and its code</button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="field">
        <label htmlFor={`${id}-name`}>Name of the server</label>
        <input id={`${id}-name`} className="input mono" value={name} maxLength={41} spellCheck={false} autoComplete="off" readOnly={busy} placeholder="reading-group" onChange={(e) => setName(e.target.value.trim())} />
        <div className="field-hint">{kind === 'cloudflare' ? 'Also part of its address at Cloudflare. ' : ''}3 to 41 lower-case letters, digits or dashes, starting with a letter.</div>
        {nameWrong && <div className="callout callout-warn small" role="alert">Use lower-case letters, digits and dashes only, starting with a letter, at least three.</div>}
      </div>
      <div className="field">
        <label htmlFor={`${id}-gb`}>Storage for files, in GB</label>
        <input id={`${id}-gb`} className="input" inputMode="numeric" value={gb} maxLength={5} readOnly={busy} onChange={(e) => setGb(e.target.value)} />
        <div className="field-hint">{kind === 'cloudflare' ? 'Cloudflare keeps up to 10 GB without charge.' : 'All the group’s files together.'}</div>
      </div>
      {kind === 'self-hosted' && (
        <div className="field">
          <label htmlFor={`${id}-origin`}>Address members will use</label>
          <input id={`${id}-origin`} className="input mono" value={origin} placeholder="https://rb.example.org" spellCheck={false} autoComplete="off" readOnly={busy} onChange={(e) => setOrigin(e.target.value)} />
        </div>
      )}
      <p className="small muted">You choose a folder next. Choose one that no cloud service synchronises, outside your library and outside any Git project: it will hold the server’s key.</p>
      <div className="row">
        <button type="button" className="btn btn-primary" disabled={busy || cannotPrepare !== null} aria-describedby={cannotPrepare ? `${id}-why-prepare` : undefined} onClick={prepare}>{busy ? 'Preparing…' : 'Choose a folder and prepare…'}</button>
        <WhyNot when={!busy && cannotPrepare} id={`${id}-why-prepare`}>{cannotPrepare ?? ''}</WhyNot>
        <button type="button" className="btn" disabled={busy} onClick={upgrade}>Upgrade a server I prepared…</button>
      </div>
      {upgraded && (
        <div className="callout callout-ok small" role="status">
          The server <strong>{upgraded.name}</strong> in <span className="mono">{upgraded.folder}</span> has this version now; its key and settings are as they were. {upgraded.kind === 'cloudflare' ? 'Run node deploy.mjs there again to put it at Cloudflare.' : 'Copy the server folder to its computer and start the server again.'}
        </div>
      )}
      {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
    </div>
  );
}
