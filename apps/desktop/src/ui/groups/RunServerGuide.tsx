import { useId, useState } from 'react';
import { copyText } from '../dialogs/common';
import type { GroupView } from '@researchbase/domain/groups';
import type { GroupsCore } from './GroupsPanel';
import { ServerWizard } from './ServerWizard';
import { SYSTEM, TERMINAL, sh, type System } from '../system';

/**
 * Running a group server oneself (step 9 of the Run 3 plan, D-114): to try on this computer, or for several computers.
 * Every command is shown ready to copy, with the paths of this installation, and the application checks what it
 * leads to: whether a group server answers at the address, and whether it has a sign-in. A terminal stays necessary
 * for whoever runs the server (D-98).
 */

/** Prepared by the wizard (ADR 0052 §4, §5): at Cloudflare, or on a computer of the group; or by hand with a provider; or a trial. */
export type Way = 'cloudflare' | 'machine' | 'several' | 'trial';
/** The ways the wizard prepares, with no sign-in provider. */
export const WIZARD_WAYS: readonly Way[] = ['cloudflare', 'machine'];

/**
 * A value for PowerShell, taken literally (review M53-B-03): in single quotes nothing is expanded, and a quote is
 * doubled. PowerShell takes the typographic single quotes for quotes too.
 */
export const ps = (s: string) => `'${s.replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q)}'`;
/** A folder: `$HOME\…` stays the person's own folder, everything else is literal; no backslash at the end. */
export function psFolder(folder: string): string {
  let f = folder.trim();
  while (f.length > 3 && /[\\/]$/.test(f)) f = f.slice(0, -1);
  const home = /^(?:\$HOME|~)(?:[\\/]+(.*))?$/i.exec(f);
  if (home) return home[1] ? `(Join-Path $HOME ${ps(home[1])})` : '$HOME';
  return ps(f);
}
/**
 * A folder for a POSIX shell (macOS, Linux; ADR 0056 §7): `~/…` and `$HOME/…` stay the person's own folder, everything
 * else is literal; no slash at the end.
 */
export function shFolder(folder: string): string {
  let f = folder.trim();
  while (f.length > 1 && /[\\/]$/.test(f)) f = f.slice(0, -1);
  const home = /^(?:\$HOME|~)(?:[\\/]+(.*))?$/.exec(f);
  if (home) return home[1] ? `"$HOME"/${sh(home[1])}` : '"$HOME"';
  return sh(f);
}
const posix = (system: System) => system !== 'windows';
const join = (files: string, name: string, system: System) => `${files}${posix(system) ? '/' : '\\'}${name}`;
/** The folder this guide proposes first, as the system writes a folder. */
export const firstFolder = (way: Way, system: System) => posix(system)
  ? (way === 'trial' ? '~/ResearchBase trial' : '~/ResearchBase server')
  : (way === 'trial' ? '$HOME\\ResearchBase trial' : 'D:\\ResearchBase server');
const https = (s: string) => { try { const u = new URL(s.trim()); return u.protocol === 'https:' && !u.search && !u.hash && !u.username && !u.password ? u : null; } catch { return null; } };
/** The server's address: https and a name, nothing after it. */
const isServerAddress = (s: string) => https(s)?.pathname === '/';
/** An issuer as the server accepts it: https, without query, fragment or credentials; a path is usual (review M53-B-02). */
const isIssuer = (s: string) => https(s) !== null;

export function Command({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack" style={{ gap: 4 }}>
      {/* Focusable, so that a command wider than its box can be scrolled by keyboard (axe: scrollable-region-focusable). */}
      <pre className="code" aria-label={label} tabIndex={0}>{text}</pre>
      <div className="row">
        <button type="button" className="btn btn-sm" onClick={() => void copyText(text).then(setCopied)}>Copy{label ? ` ${label.toLowerCase()}` : ''}</button>
        <span className="small muted" role="status">{copied ? 'Copied.' : ''}</span>
      </div>
    </div>
  );
}

/** The commands for a trial on this computer; `files` is where this installation keeps the server's files. */
export function trialCommand(files: string | null, folder: string, system: System = 'windows'): string {
  const trial = files ? join(files, 'trial.mjs', system) : 'trial.mjs';
  return posix(system) ? `node ${sh(trial)} ${shFolder(folder)}` : `node ${ps(trial)} ${psFolder(folder)}`;
}

/**
 * The settings and the command for a server that several computers reach. With `shared`, a folder of the group's storage
 * that a provider's application synchronizes, the server keeps its files there, sealed (ADR 0058 §7): the key is made once,
 * in the server's own folder and never in the shared one.
 */
export function serverCommands(files: string | null, o: { folder: string; address: string; issuer: string; clientId: string; creators: string; shared?: string }, system: System = 'windows'): string {
  const server = files ? join(files, 'server.mjs', system) : 'server.mjs';
  const shared = o.shared?.trim();
  if (posix(system)) return [
    ...(shared ? [
      `[ -e ${shFolder(o.folder)}/files.key ] || node ${sh(server)} backup-key ${shFolder(o.folder)}/files.key`,
      `export RB_FILES_FOLDER=${shFolder(shared)}`,
      `export RB_FILES_KEY_FILE=${shFolder(o.folder)}/files.key`,
    ] : []),
    `export RB_SERVER_DATA=${shFolder(o.folder)}`,
    `export RB_SERVER_PUBLIC_ORIGIN=${sh(new URL(o.address.trim()).origin)}`,
    `export RB_SERVER_OIDC_ISSUER=${sh(o.issuer.trim())}`,
    `export RB_SERVER_OIDC_CLIENT_ID=${sh(o.clientId.trim())}`,
    `export RB_WORKSPACE_CREATORS=${sh(o.creators.trim())}`,
    'export RB_SERVER_PROXY=1',
    `node ${sh(server)}`,
  ].join('\n');
  const key = `(Join-Path ${psFolder(o.folder)} 'files.key')`;
  return [
    ...(shared ? [
      `if (-not (Test-Path -LiteralPath ${key})) { node ${ps(server)} backup-key ${key} }`,
      `$env:RB_FILES_FOLDER = ${psFolder(shared)}`,
      `$env:RB_FILES_KEY_FILE = ${key}`,
    ] : []),
    `$env:RB_SERVER_DATA = ${psFolder(o.folder)}`,
    `$env:RB_SERVER_PUBLIC_ORIGIN = ${ps(new URL(o.address.trim()).origin)}`,
    `$env:RB_SERVER_OIDC_ISSUER = ${ps(o.issuer.trim())}`,
    `$env:RB_SERVER_OIDC_CLIENT_ID = ${ps(o.clientId.trim())}`,
    `$env:RB_WORKSPACE_CREATORS = ${ps(o.creators.trim())}`,
    "$env:RB_SERVER_PROXY = '1'",
    `node ${ps(server)}`,
  ].join('\n');
}

export function caddyfile(address: string): string {
  let host = 'rb.example.org';
  try { host = new URL(address.trim()).hostname || host; } catch { /* the example */ }
  return `${host} {\n    reverse_proxy 127.0.0.1:8787\n}`;
}

/** Checks the address; the person goes on to create the group once a server with a sign-in answers there. */
export function ServerCheck({ core, address, onAddress, onReady, field = true }: { core: GroupsCore; address: string; onAddress: (a: string) => void; onReady: (origin: string | null) => void; field?: boolean }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const check = async () => {
    setBusy(true);
    setSaid(null);
    onReady(null);
    try {
      const r = await core.groupCheckServer(address.trim());
      if (r.signIn) {
        setSaid({ ok: true, text: `A ResearchBase group server answers at ${r.origin}, and people can sign in there.` });
        onReady(r.origin);
      } else {
        setSaid({ ok: false, text: 'A ResearchBase group server answers there, but it has no sign-in. Set RB_SERVER_OIDC_ISSUER and RB_SERVER_OIDC_CLIENT_ID as shown, stop the server with Ctrl+C and start it again.' });
      }
    } catch (e) {
      setSaid({ ok: false, text: e instanceof Error && e.message ? e.message : 'That did not work.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack" style={{ gap: 6 }}>
      {field && <div className="field">
        <label htmlFor={`${id}-address`}>Address of the server</label>
        <input id={`${id}-address`} className="input mono" value={address} spellCheck={false} autoComplete="off" onChange={(e) => { onAddress(e.target.value); onReady(null); setSaid(null); }} />
      </div>}
      <div className="row">
        <button type="button" className="btn btn-sm" disabled={busy || !address.trim()} onClick={() => void check()}>{busy ? 'Checking…' : 'Check the server'}</button>
      </div>
      {said && <div className={`callout small ${said.ok ? 'callout-ok' : 'callout-warn'}`} role={said.ok ? 'status' : 'alert'}>{said.text}</div>}
    </div>
  );
}

/** The steps to run a server; the caller adds the name of the group and the sign-in once the check succeeded. */
export function RunServerGuide({ core, files, way, onWay, address, onAddress, onReady, onCreated = () => undefined, system = SYSTEM }: {
  core: GroupsCore; files: string | null; way: Way; onWay: (w: Way) => void;
  address: string; onAddress: (a: string) => void; onReady: (origin: string | null) => void;
  /** The wizard created the group itself. */
  onCreated?: (g: GroupView) => void;
  /** Which commands and words to show (ADR 0056 §7); the person's own system unless a test says otherwise. */
  system?: System;
}) {
  const id = useId();
  const [folder, setFolder] = useState(firstFolder(way, system));
  const [issuer, setIssuer] = useState('');
  const [clientId, setClientId] = useState('');
  const [creators, setCreators] = useState('');
  const [shared, setShared] = useState('');
  const pick = (w: Way) => {
    onWay(w);
    setFolder(firstFolder(w, system));
    onAddress(w === 'trial' ? 'http://127.0.0.1:8787' : '');
    onReady(null);
  };
  const issuerWrong = issuer.trim() !== '' && !isIssuer(issuer);
  const addressWrong = way === 'several' && address.trim() !== '' && !isServerAddress(address);
  const filled = way === 'trial' || (isServerAddress(address) && isIssuer(issuer) && clientId.trim() !== '' && creators.trim() !== '');
  const ways = (
    <fieldset className="stack" style={{ gap: 4 }}>
      <legend className="small">Where will the server run?</legend>
      <label className="check"><input type="radio" name={`${id}-way`} checked={way === 'cloudflare'} onChange={() => pick('cloudflare')} /> At Cloudflare, prepared by ResearchBase (recommended for a group)</label>
      <label className="check"><input type="radio" name={`${id}-way`} checked={way === 'machine'} onChange={() => pick('machine')} /> On a computer of the group, prepared by ResearchBase</label>
      <label className="check"><input type="radio" name={`${id}-way`} checked={way === 'several'} onChange={() => pick('several')} /> Several computers, with a sign-in provider I have</label>
      <label className="check"><input type="radio" name={`${id}-way`} checked={way === 'trial'} onChange={() => pick('trial')} /> Only this computer, to try it</label>
    </fieldset>
  );
  if (way === 'cloudflare' || way === 'machine') {
    return (
      <div className="stack">
        {ways}
        <ServerWizard key={way} core={core} kind={way === 'cloudflare' ? 'cloudflare' : 'self-hosted'} onCreated={onCreated} />
      </div>
    );
  }
  return (
    <div className="stack">
      {ways}

      <ol className="stack steps" style={{ paddingLeft: 18 }}>
        <li>
          <strong>Node.js 22.13 or later</strong> on the computer that runs the server, from <a href="https://nodejs.org" target="_blank" rel="noreferrer noopener">nodejs.org</a>. In {TERMINAL[system].name}, this shows its version:
          <Command label="Node check" text="node --version" />
        </li>
        {!files && <li>This installation brings no server files. They come with the installer of ResearchBase, in its folder <span className="mono">{system === 'mac' ? 'ResearchBase.app/Contents/Resources/server' : system === 'linux' ? 'resources/server' : 'resources\\server'}</span>.</li>}
        {way === 'trial' ? (
          <li>
            <strong>Start the trial server</strong> in the terminal, and keep its window open. It keeps the group in this folder:
            <div className="field"><label htmlFor={`${id}-folder`}>Folder</label><input id={`${id}-folder`} className="input mono" value={folder} onChange={(e) => setFolder(e.target.value)} /></div>
            <Command label="Trial command" text={trialCommand(files, folder, system)} />
            <p className="small muted">It shows the address and a sign-in code. Only this computer reaches it; whoever uses this computer could, which is why the code is asked for. For trying only.</p>
          </li>
        ) : (
          <>
            <li>
              <strong>A sign-in provider</strong> (OpenID Connect), such as your institution's. Register ResearchBase there as a desktop application with the redirect address <span className="mono">http://127.0.0.1/callback</span>; you get these two:
              <div className="field"><label htmlFor={`${id}-issuer`}>Issuer</label><input id={`${id}-issuer`} className="input mono" value={issuer} placeholder="https://login.example.org" spellCheck={false} onChange={(e) => setIssuer(e.target.value)} /></div>
              {issuerWrong && <div className="callout callout-warn small" role="alert">An issuer is an address starting with https://, as the provider shows it, without ? or #.</div>}
              <div className="field"><label htmlFor={`${id}-client`}>Client ID</label><input id={`${id}-client`} className="input mono" value={clientId} spellCheck={false} onChange={(e) => setClientId(e.target.value)} /></div>
            </li>
            <li>
              <strong>An address with a certificate.</strong> A name that points to the server's computer, with ports 80 and 443 open, and <a href="https://caddyserver.com" target="_blank" rel="noreferrer noopener">Caddy</a> in front of the server, with this as its <span className="mono">Caddyfile</span>:
              <div className="field"><label htmlFor={`${id}-public`}>Address of the server</label><input id={`${id}-public`} className="input mono" value={address} placeholder="https://rb.example.org" spellCheck={false} onChange={(e) => { onAddress(e.target.value); onReady(null); }} /></div>
              {addressWrong && <div className="callout callout-warn small" role="alert">Other computers reach a group server over https:// only, with nothing after the name.</div>}
              <Command label="Caddyfile" text={caddyfile(address)} />
            </li>
            <li>
              <strong>Who may create groups:</strong> e-mail addresses as the provider knows them, separated by commas.
              <div className="field"><label htmlFor={`${id}-creators`}>Creators</label><input id={`${id}-creators`} className="input" value={creators} spellCheck={false} onChange={(e) => setCreators(e.target.value)} /></div>
            </li>
            <li>
              <strong>Start the server</strong> on that computer, in {TERMINAL[system].name}, with a folder that only the server's account can read. The path of <code>server.mjs</code> below is that of this installation: it holds where ResearchBase is installed in the same place; otherwise copy <code>server.mjs</code> to that computer and give its path. {system === 'windows' && <>For Linux, the guide <em>Self-hosting</em> has the same steps. </>}Keep the window open, or make it a task that starts with the computer (the guide <em>Self-hosting</em> says how).
              <div className="field"><label htmlFor={`${id}-folder`}>Folder</label><input id={`${id}-folder`} className="input mono" value={folder} onChange={(e) => setFolder(e.target.value)} /></div>
              <div className="field">
                <label htmlFor={`${id}-shared`}>Files in our shared storage (optional)</label>
                <input id={`${id}-shared`} className="input mono" value={shared} spellCheck={false} aria-describedby={`${id}-shared-hint`} onChange={(e) => setShared(e.target.value)} />
                <div className="field-hint" id={`${id}-shared-hint`}>
                  A folder on that computer that Google Drive for desktop, OneDrive, Dropbox or a synchronized SharePoint library shares with the group, of at most 79 characters. The server keeps every file there encrypted, under names that say nothing; its database and the key <span className="mono">files.key</span> stay in the folder above. A file is in the group's storage only once the provider's application has uploaded it, and nothing is uploaded while that application is paused or signed out. Anyone who may change the shared folder can delete the files in it. Use a folder of its own, set to be kept on that computer (OneDrive: Always keep on this device; Google Drive: Mirror files; Dropbox: Available offline), and let the provider finish fetching it before the server starts. Keep a copy of <span className="mono">files.key</span> somewhere safe: without it the files cannot be read again. Leave this empty to keep the files in the server's folder.
                </div>
              </div>
              {filled ? <Command label="Server commands" text={serverCommands(files, { folder, address, issuer, clientId, creators, shared }, system)} /> : <p className="small muted">The commands appear when the fields above are filled in.</p>}
            </li>
          </>
        )}
        <li>
          <strong>Check it</strong> from here.
          <ServerCheck core={core} address={address} onAddress={onAddress} onReady={onReady} field={way === 'trial'} />
        </li>
      </ol>
    </div>
  );
}
