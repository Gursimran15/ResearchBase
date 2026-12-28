import { KEY_ISSUER } from '@researchbase/domain/keyAccounts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Dialog } from '../components/Dialog';
import type { GroupSignInOptions } from '../../remote/remoteCore';
import type { GroupsCore } from './GroupsPanel';
import { RunServerGuide, WIZARD_WAYS, type Way } from './RunServerGuide';

const said = (e: unknown) => (e instanceof Error && e.message ? e.message : 'That did not work.');

/** One step at a time; an answer that comes after the dialog was closed is dropped. */
export function useStep() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  const run = async <T,>(f: () => Promise<T>, then: (v: T) => void) => {
    setBusy(true);
    setProblem(null);
    try {
      const v = await f();
      if (open.current) then(v);
    } catch (e) {
      if (open.current) setProblem(said(e));
    } finally {
      if (open.current) setBusy(false);
    }
  };
  return { busy, problem, run };
}

/** Stands for "this computer's own key" among the ways to sign in (ADR 0052). */
export const KEY_WAY = KEY_ISSUER;

/** The ways a server takes, the first chosen: its providers, and this computer's key where it takes one. */
export const firstWay = (w: { providers: GroupSignInOptions['providers']; key?: boolean }): string => w.providers[0]?.issuer ?? (w.key ? KEY_WAY : '');

export function ProviderChoice({ options, issuer, onChange, keyWay = false }: { options: GroupSignInOptions['providers']; issuer: string; onChange: (issuer: string) => void; keyWay?: boolean }) {
  return (
    <fieldset className="stack" style={{ gap: 4 }}>
      <legend className="small">Sign in with</legend>
      {keyWay && (
        <label className="check">
          <input type="radio" name="group-provider" checked={issuer === KEY_WAY} onChange={() => onChange(KEY_WAY)} /> This computer, with no account anywhere else
        </label>
      )}
      {options.map((p) => (
        <label key={p.issuer} className="check">
          <input type="radio" name="group-provider" checked={issuer === p.issuer} onChange={() => onChange(p.issuer)} /> <span className="mono">{new URL(p.issuer).host}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** The name the group sees, for a computer that joins with its own key (ADR 0052 §2). */
function NameField({ value, onChange, busy, hint = 'An owner or admin approves you with this name after you read them a check code. It cannot be changed later, so give the name they know you by.' }: { value: string; onChange: (v: string) => void; busy: boolean; hint?: string }) {
  return (
    <div className="field">
      <label htmlFor="group-person-name">Your name, as the group will see it</label>
      <input id="group-person-name" className="input" value={value} maxLength={60} readOnly={busy} autoComplete="name" onChange={(e) => onChange(e.target.value)} />
      <div className="field-hint">{hint}</div>
    </div>
  );
}

export const IN_BROWSER = 'Continue in your browser. ResearchBase goes on when you have signed in there; it never sees your password.';

function Frame({ core, title, onClose, action, problem, waiting, children }: { core: GroupsCore; title: string; onClose: () => void; action: { label: string; disabled: boolean; run: () => void } | null; problem: string | null; waiting: boolean; children: ReactNode }) {
  const close = () => {
    // Nothing the person walked away from goes on in the browser behind them.
    if (waiting) void core.groupCancelSignIn().catch(() => undefined);
    onClose();
  };
  return (
    <Dialog
      title={title}
      onClose={close}
      footer={
        <>
          <button type="button" className="btn" onClick={close}>Cancel</button>
          {action && <button type="button" className="btn btn-primary" disabled={action.disabled} onClick={action.run}>{action.label}</button>}
        </>
      }
    >
      <div className="stack">
        {children}
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
        {/* Always present, so a screen reader announces the wait. */}
        <p className="small" role="status">{waiting ? IN_BROWSER : ''}</p>
      </div>
    </Dialog>
  );
}

/** Joining: where the invitation leads is looked up and shown before anything is sent in the person's name. */
export function JoinGroupDialog({ core, onClose }: { core: GroupsCore; onClose: () => void }) {
  const [invitation, setInvitation] = useState('');
  const [found, setFound] = useState<GroupSignInOptions | null>(null);
  const [issuer, setIssuer] = useState('');
  const [name, setName] = useState('');
  const { busy, problem, run } = useStep();
  const look = () => void run(() => core.groupLook(invitation.trim()), (v) => { setFound(v); setIssuer(firstWay(v)); });
  const byKey = issuer === KEY_WAY;
  const join = () => void run(() => (byKey ? core.groupJoinWithKey(invitation.trim(), name.trim()) : core.groupJoin(invitation.trim(), issuer)), onClose);
  return (
    <Frame
      core={core}
      title="Join a group"
      onClose={onClose}
      problem={problem}
      waiting={busy && found !== null && !byKey}
      action={found ? { label: byKey ? 'Join' : 'Sign in and join', disabled: busy || !issuer || (byKey && !name.trim()), run: join } : { label: busy ? 'Looking…' : 'Continue', disabled: busy || !invitation.trim(), run: look }}
    >
      <div className="field">
        <label htmlFor="group-invitation">Invitation link</label>
        <textarea id="group-invitation" className="input mono" rows={3} value={invitation} readOnly={busy} spellCheck={false} autoComplete="off" onChange={(e) => { setInvitation(e.target.value); setFound(null); }} />
        <div className="field-hint">The link an administrator of the group sent you, or the invitation’s text. Paste it here; opening it in a browser only shows these steps. Do not pass it on.</div>
      </div>
      {found && (
        <>
          <p>This invitation leads to the group server <strong className="mono">{new URL(found.origin).host}</strong>. Its operator can read what the group shares there.</p>
          {found.keyProblem && <div className="callout callout-warn small" role="alert">{found.keyProblem}{found.providers.length > 0 ? ' You can still join with a sign-in provider below.' : ''}</div>}
          {found.providers.length > 0 ? <ProviderChoice options={found.providers} issuer={issuer} onChange={setIssuer} keyWay={found.key ?? false} />
            : found.key ? <p className="small">You join with this computer: no account anywhere else is needed. Your request waits until an owner or admin of the group approves it.</p>
              : !found.keyProblem && <ProviderChoice options={found.providers} issuer={issuer} onChange={setIssuer} keyWay={false} />}
          {byKey && <NameField value={name} onChange={setName} busy={busy} />}
        </>
      )}
    </Frame>
  );
}

/**
 * Creating a group. It first asks whether somebody runs a server for the person (step 9 of the Run 3 plan): then the
 * address is enough. Otherwise it leads through running one, on this computer to try it or for several computers.
 */
export function CreateGroupDialog({ core, onClose, serverFiles = null }: { core: GroupsCore; onClose: () => void; serverFiles?: string | null }) {
  const [own, setOwn] = useState(false);
  const [way, setWay] = useState<Way>('cloudflare');
  const [origin, setOrigin] = useState('');
  const [ready, setReady] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [ways, setWays] = useState<{ providers: GroupSignInOptions['providers']; key: boolean } | null>(null);
  const providers = ways?.providers ?? null;
  const [issuer, setIssuer] = useState('');
  // With this computer's key: the creator's code the server's administrator gave, and the name the group will see.
  const [code, setCode] = useState('');
  const [person, setPerson] = useState('');
  const { busy, problem, run } = useStep();
  const look = () => void run(() => core.groupWays(origin.trim()), (v) => { setWays(v); setIssuer(firstWay(v)); });
  const byKey = issuer === KEY_WAY;
  const create = () => void run(() => (byKey
    ? core.groupCreate(origin.trim(), name.trim(), issuer, { ...(code.trim() ? { creatorCode: code.trim() } : {}), personName: person.trim() })
    : core.groupCreate(origin.trim(), name.trim(), issuer)), onClose);
  // A server one runs oneself was checked; its one provider is the one to sign in with.
  const createOwn = () => void run(async () => {
    const list = await core.groupProviders(ready!);
    return core.groupCreate(ready!, name.trim(), list[0]!.issuer);
  }, onClose);
  const choose = (mine: boolean) => {
    setOwn(mine);
    setWays(null);
    setReady(null);
    setOrigin(mine && way === 'trial' ? 'http://127.0.0.1:8787' : '');
  };
  const nameField = (
    <div className="field">
      <label htmlFor="group-name">Name of the group</label>
      <input id="group-name" className="input" value={name} maxLength={200} readOnly={busy} onChange={(e) => setName(e.target.value)} />
    </div>
  );
  return (
    <Frame
      core={core}
      title="Create a group"
      onClose={onClose}
      problem={problem}
      waiting={busy && (own ? ready !== null : providers !== null && !byKey)}
      action={own && WIZARD_WAYS.includes(way)
        ? null
        : own
        ? { label: 'Sign in and create', disabled: busy || !ready || !name.trim(), run: createOwn }
        : providers ? { label: byKey ? 'Create' : 'Sign in and create', disabled: busy || !issuer || !name.trim() || (byKey && !person.trim()), run: create } : { label: busy ? 'Looking…' : 'Continue', disabled: busy || !origin.trim() || !name.trim(), run: look }}
    >
      <fieldset className="stack" style={{ gap: 4 }}>
        <legend className="small">Does somebody run a group server for you?</legend>
        <label className="check"><input type="radio" name="group-server-who" checked={!own} disabled={busy} onChange={() => choose(false)} /> Yes, I have its address</label>
        <label className="check"><input type="radio" name="group-server-who" checked={own} disabled={busy} onChange={() => choose(true)} /> No, I want to run one</label>
      </fieldset>
      {own ? (
        <>
          <RunServerGuide core={core} files={serverFiles} way={way} onWay={setWay} address={origin} onAddress={setOrigin} onReady={setReady} onCreated={onClose} />
          {ready && (
            <>
              {nameField}
              {way === 'trial' && <p className="small">The browser asks for the sign-in code that the trial server shows in its window.</p>}
            </>
          )}
        </>
      ) : (
        <>
          <div className="field">
            <label htmlFor="group-server">Server address</label>
            <input id="group-server" className="input mono" value={origin} readOnly={busy} placeholder="https://…" spellCheck={false} autoComplete="off" onChange={(e) => { setOrigin(e.target.value); setWays(null); }} />
            <div className="field-hint">A ResearchBase group server that someone already runs and that allows your account to create groups. Nothing is set up or paid for here.</div>
          </div>
          {nameField}
          {ways && <ProviderChoice options={ways.providers} issuer={issuer} onChange={setIssuer} keyWay={ways.key} />}
          {byKey && (
            <>
              <div className="field">
                <label htmlFor="group-creator-code">Creator’s code</label>
                <input id="group-creator-code" className="input mono" type="password" value={code} readOnly={busy} autoComplete="off" spellCheck={false} onChange={(e) => setCode(e.target.value)} />
                <div className="field-hint">The code the server’s administrator gave you, the first time only. Leave it empty if this computer has created a group on this server before.</div>
              </div>
              <NameField value={person} onChange={setPerson} busy={busy} hint="Shown to the people who join your group." />
            </>
          )}
        </>
      )}
    </Frame>
  );
}

/** Groups the person already belongs to: joined on another computer, or removed from this one before. */
export function AttachGroupDialog({ core, onClose }: { core: GroupsCore; onClose: () => void }) {
  const [origin, setOrigin] = useState('');
  const [ways, setWays] = useState<{ providers: GroupSignInOptions['providers']; key: boolean } | null>(null);
  const [issuer, setIssuer] = useState('');
  // An owner made again by the server's administrator (ADR 0052 §3): the recovery code they gave, and a name.
  const [recovering, setRecovering] = useState(false);
  const [code, setCode] = useState('');
  const [person, setPerson] = useState('');
  const { busy, problem, run } = useStep();
  const look = () => void run(() => core.groupWays(origin.trim()), (v) => { setWays(v); setIssuer(firstWay(v)); });
  const byCode = recovering && issuer === KEY_WAY;
  const add = () => void run(() => (byCode ? core.groupRecover(origin.trim(), code.trim(), person.trim()).then(() => undefined) : core.groupAttach(origin.trim(), issuer)), onClose);
  return (
    <Frame
      core={core}
      title="Add a group you belong to"
      onClose={onClose}
      problem={problem}
      waiting={busy && ways !== null && issuer !== KEY_WAY}
      action={ways
        ? byCode
          ? { label: 'Become its owner', disabled: busy || !code.trim() || !person.trim(), run: add }
          : { label: issuer === KEY_WAY ? 'Add' : 'Sign in and add', disabled: busy || !issuer, run: add }
        : { label: busy ? 'Looking…' : 'Continue', disabled: busy || !origin.trim(), run: look }}
    >
      <p>For groups you joined on another computer, or removed from this one. All your groups on the server are added. To join a group for the first time, use its invitation.</p>
      <div className="field">
        <label htmlFor="group-attach-server">Server address</label>
        <input id="group-attach-server" className="input mono" value={origin} readOnly={busy} placeholder="https://…" spellCheck={false} autoComplete="off" onChange={(e) => { setOrigin(e.target.value); setWays(null); }} />
      </div>
      {ways && <ProviderChoice options={ways.providers} issuer={issuer} onChange={setIssuer} keyWay={ways.key} />}
      {ways?.key && issuer === KEY_WAY && (
        <>
          <label className="check"><input type="checkbox" checked={recovering} disabled={busy} onChange={(e) => setRecovering(e.target.checked)} /> I have a recovery code from the server’s administrator</label>
          {recovering && (
            <>
              <div className="field">
                <label htmlFor="group-recovery-code">Recovery code</label>
                <input id="group-recovery-code" className="input mono" type="password" value={code} readOnly={busy} autoComplete="off" spellCheck={false} onChange={(e) => setCode(e.target.value)} />
                <div className="field-hint">It makes this computer an owner of the one group the administrator named, once. Use it when no owner of the group can sign in any more.</div>
              </div>
              <NameField value={person} onChange={setPerson} busy={busy} hint="Shown to the people of the group." />
            </>
          )}
        </>
      )}
    </Frame>
  );
}

/** Signing in again at a server already joined. */
export function SignInAgainDialog({ core, origin, onClose }: { core: GroupsCore; origin: string; onClose: () => void }) {
  const [ways, setWays] = useState<{ providers: GroupSignInOptions['providers']; key: boolean } | null>(null);
  const [issuer, setIssuer] = useState('');
  const { busy, problem, run } = useStep();
  const look = () => void run(() => core.groupWays(origin), (v) => { setWays(v); setIssuer(firstWay(v)); });
  const signIn = () => void run(() => core.groupSignInAgain(origin, issuer), onClose);
  return (
    <Frame
      core={core}
      title="Sign in again"
      onClose={onClose}
      problem={problem}
      waiting={busy && ways !== null && issuer !== KEY_WAY}
      action={ways ? { label: 'Sign in', disabled: busy || !issuer, run: signIn } : { label: busy ? 'Looking…' : 'Continue', disabled: busy, run: look }}
    >
      <p>At the group server <strong className="mono">{new URL(origin).host}</strong>. What you changed meanwhile is sent afterwards.</p>
      {ways && <ProviderChoice options={ways.providers} issuer={issuer} onChange={setIssuer} keyWay={ways.key} />}
    </Frame>
  );
}
