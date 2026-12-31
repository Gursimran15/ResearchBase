import type { FolderComputer, FolderCutPlan, FolderPerson, FolderRequest, FolderRestricted, GroupView } from '@researchbase/domain/groups';
import { useEffect, useState, type ReactNode } from 'react';
import { Dialog } from '../components/Dialog';
import type { RemoteCore } from '../../remote/remoteCore';
import { useStep } from './GroupDialogs';

/**
 * Groups in a shared folder (ADR 0062, D-182): created, joined and run without any server. The folder is chosen in the
 * system's dialog; the provider's own application keeps it synchronized; ResearchBase never asks for a provider's account.
 */
export type FolderGroupsCore = Pick<RemoteCore, 'folderGroupCreate' | 'folderGroupJoin' | 'folderGroupRecover' | 'folderGroupCutLost' | 'folderGroupLostComputers' | 'folderGroupInvite' | 'folderGroupInviteDevice' | 'folderGroupRequests' | 'folderGroupApprove' | 'folderGroupPeople' | 'folderGroupRemovePerson' | 'folderGroupRemoveComputer' | 'folderGroupSetRole' | 'folderGroupSetAdmin' | 'folderGroupCreateProject' | 'folderGroupRestrictProject' | 'folderGroupRestricted' | 'folderGroupProjectMember'>;

export type Provider = 'drive' | 'onedrive' | 'sharepoint' | 'other' | 'network';

/** What a person does in each provider's own application (guidance; ResearchBase calls no provider). */
export const PROVIDERS: Record<Provider, { name: string; make: string; share: string; accept: string }> = {
  drive: {
    name: 'Google Drive',
    make: 'Install Google Drive for desktop and sign in. In File Explorer (or Finder) open Google Drive, then My Drive, and make a new folder for the group there, for example “Reading group”. Right-click it, then Offline access › Available offline, so that its files are kept on this computer.',
    share: 'At drive.google.com, right-click the folder › Share, add each person’s Google account with the role Editor, and send. Readers of the group need Editor too: the folder’s files are encrypted, and the group’s own roles decide who may change what.',
    accept: 'At drive.google.com, open “Shared with me”, right-click the group’s folder, choose Organize, then Add shortcut, and put the shortcut in My Drive. Google Drive for desktop then shows it under My Drive: right-click it there, then Offline access › Available offline.',
  },
  onedrive: {
    name: 'OneDrive',
    make: 'Sign in to OneDrive on this computer. In File Explorer open OneDrive, make a new folder for the group there, then right-click it › Always keep on this device.',
    share: 'Right-click the folder › Share (or at onedrive.com › Share), make sure the link or the people you add can edit, and send it to each person.',
    accept: 'At onedrive.com, open “Shared”, find the group’s folder and choose “Add shortcut to My files”. In File Explorer, right-click it under OneDrive › Always keep on this device.',
  },
  sharepoint: {
    name: 'SharePoint',
    make: 'Make a new folder for the group in a document library of a SharePoint site you may edit, then choose “Sync” (or “Add shortcut to My files”) so that it appears in File Explorer; there, right-click it › Always keep on this device.',
    share: 'Give each person edit permission on the folder (Share › can edit), or ask the site’s owner to add them to the site.',
    accept: 'Open the group’s folder in SharePoint and choose “Sync” or “Add shortcut to My files”. It then appears in File Explorer under your organisation’s name: right-click it there › Always keep on this device.',
  },
  other: {
    name: 'Another synchronized folder',
    make: 'Make a new folder for the group inside the folder your synchronization program keeps up to date (Dropbox, Nextcloud, Syncthing and the like).',
    share: 'Share that folder with each person in your synchronization program, with permission to change it.',
    accept: 'Accept the shared folder in your synchronization program, and wait until it is on this computer.',
  },
  network: {
    name: 'A network folder',
    make: 'Make a new folder for the group on a shared drive of your network that each person can open (for example a mapped drive).',
    share: 'Ask whoever runs the network to give each person read and write permission on that folder.',
    accept: 'Open the network folder from this computer (for example through its mapped drive letter).',
  },
};

function ProviderChoice({ value, onChange, disabled }: { value: Provider; onChange: (p: Provider) => void; disabled: boolean }) {
  return (
    <fieldset className="stack" style={{ gap: 4 }}>
      <legend className="small">Where is the shared folder?</legend>
      {(Object.keys(PROVIDERS) as Provider[]).map((p) => (
        <label key={p} className="check"><input type="radio" name="folder-provider" checked={value === p} disabled={disabled} onChange={() => onChange(p)} /> {PROVIDERS[p].name}</label>
      ))}
    </fieldset>
  );
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className="stack small" style={{ gap: 6, paddingLeft: 18, margin: 0 }}>{children}</ol>;
}

function Frame({ title, onClose, action, problem, children, close = 'Cancel' }: { title: string; onClose: () => void; action: { label: string; disabled: boolean; run: () => void } | null; problem: string | null; children: ReactNode; close?: string }) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>{close}</button>
          {action && <button type="button" className="btn btn-primary" disabled={action.disabled} onClick={action.run}>{action.label}</button>}
        </>
      }
    >
      <div className="stack">
        {children}
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
      </div>
    </Dialog>
  );
}

const TRUSTED = 'Trusted shared-folder mode: everyone you share the folder with can see that the group exists and how big it is, and can delete its files; the provider keeps its own copies and history. The group’s papers, notes and names are encrypted, and the group’s roles decide who may change what; your personal library and private notes never go there.';
/** ADR 0062 §10's limits, said before the mode is chosen (R6-4-12). */
const LIMITS = 'Limits: removing someone here does not take away their access to the folder, which you do in your provider. What they received stays with them, and while they keep the folder they can still read the group’s names, roles and number of computers, but not what is written once their removal has reached the others’ computers. Removed words stay in the folder’s history. The recovery code cannot be changed: whoever learns it controls the group’s ownership. Each computer enforces the group’s rules for itself. Administrators are trusted with keys, and an owner or an administrator can add themself to any restricted project, as every member sees. A group that needs a server’s check of every change, immediate removal or an access log uses a group server.';

/** Creating a group in a shared folder: the steps of computer A (ADR 0062 §7.1). */
export function FolderCreateDialog({ core, onClose }: { core: FolderGroupsCore; onClose: () => void }) {
  const [provider, setProvider] = useState<Provider>('drive');
  const [group, setGroup] = useState('');
  const [person, setPerson] = useState('');
  const [made, setMade] = useState<{ workspaceId: string; recoveryCode: string } | null>(null);
  const [kept, setKept] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [role, setRole] = useState<'member' | 'reader'>('member');
  const { busy, problem, run } = useStep();
  const create = () => void run(() => core.folderGroupCreate(group.trim(), person.trim()), (v) => { if (v) setMade(v); });
  const invite = () => void run(() => core.folderGroupInvite(made!.workspaceId, role), setCode);
  if (made) {
    return (
      <Frame title="Your group is ready" onClose={onClose} close="Done" problem={problem} action={kept && !code ? { label: busy ? 'Writing…' : 'Make an invitation', disabled: busy, run: invite } : null}>
        <Steps>
          <li value={6}>
            <strong>Keep the recovery code.</strong> It is shown once. With it you can add a computer of yours if every computer of yours is lost. Write it down or keep it in a password manager; never put it in the shared folder.
            <pre className="mono" aria-label="Recovery code" style={{ userSelect: 'all', whiteSpace: 'pre-wrap' }}>{made.recoveryCode}</pre>
            <label className="check"><input type="checkbox" checked={kept} onChange={(e) => setKept(e.target.checked)} /> I have kept the recovery code somewhere safe</label>
          </li>
          <li value={7}><strong>Share the folder</strong> with each person, in {PROVIDERS[provider].name}: {PROVIDERS[provider].share}</li>
          <li value={8}>
            <strong>Invite each person.</strong> Make an invitation and send it to them by another way than the folder (an e-mail or a message). They read you a check code when they join, and you type it to approve them.
            <fieldset className="row-wrap" style={{ gap: 10 }}>
              <legend className="small">Their role</legend>
              <label className="check"><input type="radio" name="folder-role" checked={role === 'member'} disabled={!kept || !!code} onChange={() => setRole('member')} /> Member: reads and adds</label>
              <label className="check"><input type="radio" name="folder-role" checked={role === 'reader'} disabled={!kept || !!code} onChange={() => setRole('reader')} /> Reader: reads only</label>
            </fieldset>
            {code && <InvitationCode code={code} />}
          </li>
        </Steps>
      </Frame>
    );
  }
  return (
    <Frame title="Create a group in a shared folder" onClose={onClose} problem={problem}
      action={{ label: busy ? 'Creating…' : 'Choose the folder and create', disabled: busy || !group.trim() || !person.trim(), run: create }}>
      <p className="small">No server, domain, certificate or account with ResearchBase is needed: the group lives in a folder that your storage provider’s own application keeps synchronized. {TRUSTED}</p>
      <p className="small">{LIMITS}</p>
      <Steps>
        <li value={1}>Choose where the group’s folder will be: <ProviderChoice value={provider} onChange={setProvider} disabled={busy} /></li>
        <li value={2}><strong>Make a new, empty folder</strong> for the group. {PROVIDERS[provider].make} Do not use a folder that holds other files, and never ResearchBase’s own data folder.</li>
        <li value={3}>
          <div className="field">
            <label htmlFor="folder-group-name">Name of the group</label>
            <input id="folder-group-name" className="input" value={group} maxLength={200} readOnly={busy} onChange={(e) => setGroup(e.target.value)} />
          </div>
        </li>
        <li value={4}>
          <div className="field">
            <label htmlFor="folder-person-name">Your name, as the others will see it</label>
            <input id="folder-person-name" className="input" value={person} maxLength={200} readOnly={busy} onChange={(e) => setPerson(e.target.value)} />
          </div>
        </li>
        <li value={5}><strong>Choose the folder</strong> you made, in the window that opens when you press the button below.</li>
      </Steps>
    </Frame>
  );
}

function InvitationCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack" style={{ gap: 4 }}>
      <textarea className="input mono" aria-label="Invitation code" rows={3} readOnly value={code} onFocus={(e) => e.currentTarget.select()} />
      <div className="row-wrap">
        <button type="button" className="btn btn-sm" onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true), () => undefined)}>{copied ? 'Copied' : 'Copy'}</button>
        <span className="small">Anyone with this code and the folder can ask to join; nobody joins before you approve them with their check code.</span>
      </div>
    </div>
  );
}

/** Joining a group in a shared folder: the steps of computer B (§7.3). */
export function FolderJoinDialog({ core, onClose }: { core: FolderGroupsCore; onClose: () => void }) {
  const [provider, setProvider] = useState<Provider>('drive');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [check, setCheck] = useState<string | null>(null);
  const { busy, problem, run } = useStep();
  const join = () => void run(() => core.folderGroupJoin(code.trim(), name.trim()), (v) => { if (v) setCheck(v.checkCode); });
  if (check) {
    return (
      <Frame title="Read the check code to the person who invited you" onClose={onClose} close="Done" problem={problem} action={null}>
        <Steps>
          <li value={6}><strong>Read this check code</strong> to the person who invited you, by phone, video or in person; not in the folder. They type it to approve you.
            <pre className="mono" aria-label="Check code" style={{ fontSize: '1.4em', userSelect: 'all' }}>{check}</pre>
          </li>
          <li value={7}><strong>Wait for the approval.</strong> The group shows as waiting in Groups; it opens by itself once the approval has arrived through the folder.</li>
          <li value={8}><strong>Open the group</strong> in the Library, under its name, and choose what to keep on this computer.</li>
        </Steps>
      </Frame>
    );
  }
  return (
    <Frame title="Join a group in a shared folder" onClose={onClose} problem={problem}
      action={{ label: busy ? 'Asking…' : 'Choose the folder and ask to join', disabled: busy || !code.trim() || !name.trim(), run: join }}>
      <p className="small">{TRUSTED}</p>
      <p className="small">{LIMITS}</p>
      <Steps>
        <li value={1}>Choose where the group’s folder was shared with you: <ProviderChoice value={provider} onChange={setProvider} disabled={busy} /></li>
        <li value={2}><strong>Accept the shared folder</strong> so that it is on this computer. {PROVIDERS[provider].accept} Wait until its files have arrived.</li>
        <li value={3}>
          <div className="field">
            <label htmlFor="folder-invitation">Invitation code</label>
            <textarea id="folder-invitation" className="input mono" rows={3} value={code} readOnly={busy} spellCheck={false} autoComplete="off" onChange={(e) => setCode(e.target.value)} />
            <div className="field-hint">The code that begins with rbg1., as the person who invited you sent it.</div>
          </div>
        </li>
        <li value={4}>
          <div className="field">
            <label htmlFor="folder-join-name">Your name, as the others will see it</label>
            <input id="folder-join-name" className="input" value={name} maxLength={200} readOnly={busy} onChange={(e) => setName(e.target.value)} />
          </div>
        </li>
        <li value={5}><strong>Choose the group’s folder</strong> on this computer, in the window that opens when you press the button below.</li>
      </Steps>
    </Frame>
  );
}

const scopeText = (scope: string) => (scope === 'group' ? 'the group’s shared records' : 'a restricted project');
const reasonOf = (e: unknown) => (e as { reason?: unknown } | null)?.reason;
/** A flow refused because this computer has not read the whole folder (R6-4-03), recognised by its code (R6-3b-15). */
const notWhole = (e: unknown) => reasonOf(e) === 'not-whole';
/** A flow refused because this computer cannot read yet some of the person's changes, under keys another computer holds. */
const keysWait = (e: unknown) => reasonOf(e) === 'not-read-yet' || reasonOf(e) === 'not-in-project';
/** Refused for changes in a restricted project this computer is not in, whose keys never come here (R6-4f-01, R6-4g-05). */
const projectWait = (e: unknown) => reasonOf(e) === 'not-in-project';
/**
 * What going on does to changes in a restricted project this computer is not in, and the ways to keep them, as the core
 * says them (R6-4g-01): add yourself to the project, which an owner or an administrator always can (R6-4h-01); or, unless
 * the person is protected, have someone in it do this.
 */
const outsideText = (n: number, whose: string, targetProtected: boolean) =>
  `${n === 0 ? 'Some changes' : n === 1 ? 'One change' : `${n} changes`} that may be ${whose} ${n === 1 ? 'is' : 'are'} in a restricted project this computer is not in. Its keys come only to the project\u2019s members, so waiting does not help: if you go on now, ${n === 1 ? 'it is' : 'they are'} set aside for everyone. To keep ${n === 1 ? 'it' : 'them'}, close this and add yourself in Restricted projects to the restricted projects they are in and you are not (or have an owner or an administrator add you); once this computer has exchanged with the group, do this again${targetProtected ? '' : '. Or ask an owner or an administrator who is in those projects to do this instead'}.`;
/**
 * What going on anyway does, after the first refusal (R6-4b-01). Going past it never goes past the wait for keys, nor
 * the other way: each is chosen where it is shown (R6-4c-02).
 */
const NOT_READ = 'This computer has not read the whole group folder, as said here. If you go on now anyway, this is done on what it has read so far: what it concerns that has not arrived here yet is set aside for everyone, and nothing brings it back. To keep it, close this and try again when the group’s card no longer says that files are waiting or missing.';

/**
 * Cutting the lost owner computers after a recovery (ADR 0062 §8.6, §8.8), from the group's own entry, at any time. It
 * shows what the cut would do now: scopes whose keys another computer can still give this one (wait for it, or cut now
 * and lose what of theirs has not arrived), and scopes whose keys no one remaining holds (lost whatever is chosen).
 */
export function FolderCutDialog({ core, group, onClose }: { core: FolderGroupsCore; group: GroupView; onClose: () => void }) {
  const [plan, setPlan] = useState<FolderCutPlan | null | undefined>(undefined);
  const [chosen, setChosen] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [now, setNow] = useState(false);
  const [notRead, setNotRead] = useState(false);
  const [readNow, setReadNow] = useState(false);
  const [done, setDone] = useState(false);
  const { busy, problem, run } = useStep();
  // The computers recorded as lost when this one recovered, chosen already; otherwise none, to choose from (R6-3b-08).
  useEffect(() => {
    void run(async () => (await core.folderGroupLostComputers(group.workspaceId)) ?? core.folderGroupLostComputers(group.workspaceId, []), (p) => { setPlan(p ?? null); setChosen(p?.lost ?? []); });
  }, [core, group.workspaceId]);
  const choose = (device: string, on: boolean) => {
    const next = on ? [...chosen, device].sort() : chosen.filter((d) => d !== device);
    setChosen(next);
    setNow(false);
    setNotRead(false);
    setReadNow(false);
    void run(() => core.folderGroupLostComputers(group.workspaceId, next), (p) => setPlan(p ?? null));
  };
  if (done) {
    return (
      <Frame title="Your lost computers" onClose={onClose} close="Done" problem={problem} action={null}>
        <p role="status">{chosen.length === 1 ? 'The computer was cut' : 'The computers were cut'}: what they write from now on counts for no one. What they wrote before, and this computer could read, stays.</p>
      </Frame>
    );
  }
  if (plan === null || (plan && !plan.computers.length)) {
    return (
      <Frame title="Your lost computers" onClose={onClose} close="Close" problem={problem} action={null}>
        <p>No other computer of yours counts as the owner’s in this group, so there is nothing to cut. To add one, choose <strong>Add another of my computers…</strong>.</p>
      </Frame>
    );
  }
  const waiting = plan?.waiting.length ?? 0;
  const cut = () => void run(async () => {
    try {
      await core.folderGroupCutLost(group.workspaceId, code.trim(), now, chosen, readNow);
    } catch (e) {
      if (!readNow && notWhole(e)) setNotRead(true);
      // Keys the plan did not show as waiting (another computer's look since): the plan again, with its choice (R6-4d-05).
      if (!now && reasonOf(e) === 'keys-to-come') {
        const again = await core.folderGroupLostComputers(group.workspaceId, chosen).catch(() => undefined);
        if (again !== undefined) setPlan(again ?? null);
      }
      throw e;
    }
  }, () => setDone(true));
  const nowChosen = (waiting > 0 && now) || (notRead && readNow);
  return (
    <Frame title={`Cut lost computers of yours from ${group.name}`} onClose={onClose} problem={problem}
      action={{ label: busy ? 'Writing…' : nowChosen ? 'Cut them now' : chosen.length === 1 ? 'Cut it' : 'Cut them', disabled: busy || !plan || !chosen.length || !code.trim() || (waiting > 0 && !now) || (notRead && !readNow), run: cut }}>
      {!plan ? <p className="small">Reading the group…</p> : (
        <>
          <fieldset className="field">
            <legend>Which of your computers did you lose?</legend>
            {plan.computers.map((c) => (
              <label key={c.device} className="row-wrap"><input type="checkbox" checked={chosen.includes(c.device)} disabled={busy} onChange={(e) => choose(c.device, e.target.checked)} /> {c.name}</label>
            ))}
            <div className="field-hint">Each computer you cut stops counting as yours: nothing it writes from now on counts, and nothing new is given to it. Never cut a computer you still use.</div>
          </fieldset>
          {chosen.length > 0 && waiting > 0 && (
            <div className="callout callout-warn small">
              <p><strong>Waiting for keys:</strong> another computer of the group still holds keys they held, for {plan.waiting.map(scopeText).join(' and ')}. When it next exchanges with the group, it gives them to this one, and the cut keeps all they wrote.</p>
              <label className="row-wrap"><input type="checkbox" checked={now} disabled={busy} onChange={(e) => setNow(e.target.checked)} /> Cut now anyway, without those keys: what they wrote under them is set aside for everyone</label>
            </div>
          )}
          {chosen.length > 0 && notRead && (
            <div className="callout callout-warn small">
              <p>{NOT_READ}</p>
              <label className="row-wrap"><input type="checkbox" checked={readNow} disabled={busy} onChange={(e) => setReadNow(e.target.checked)} /> Cut now anyway, on what this computer has read: what has not arrived here yet is set aside for everyone</label>
            </div>
          )}
          {chosen.length > 0 && !waiting && !notRead && <p className="small">This computer holds every key they held that anyone remaining can still give: the cut keeps all they wrote that it can read.</p>}
          {chosen.length > 0 && plan.unreachable.length > 0 && (
            <p className="small">No one remaining holds the keys they held for {plan.unreachable.map((u) => scopeText(u.scope)).join(' and ')}{plan.unreachable.some((u) => u.packs > 0) ? ` (${plan.unreachable.reduce((n, u) => n + u.packs, 0)} changes this computer cannot open)` : ''}. What was written there stays unreadable, whether you cut them or not; what you add from now on is shared as usual.</p>
          )}
          <div className="field">
            <label htmlFor="folder-cut-code">Recovery code</label>
            <input id="folder-cut-code" className="input" value={code} autoComplete="off" spellCheck={false} readOnly={busy} onChange={(e) => setCode(e.target.value)} />
            <div className="field-hint">The code is used for this cut only, and is not kept.</div>
          </div>
        </>
      )}
    </Frame>
  );
}

/**
 * Recovering ownership with the recovery code (ADR 0062 §7.4, §8.6), when every computer of the owner is lost. The code
 * stays in this window only while it is open: it is needed again to cut the lost computers, and is never kept.
 */
export function FolderRecoverDialog({ core, onClose }: { core: FolderGroupsCore; onClose: () => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [sure, setSure] = useState(false);
  const [done, setDone] = useState<{ workspaceId: string; lost: number } | null>(null);
  const [cut, setCut] = useState(false);
  const [notRead, setNotRead] = useState(false);
  const [keys, setKeys] = useState(false);
  const { busy, problem, run } = useStep();
  if (done) {
    // Going on past a read that is not whole, when chosen; never past the wait for keys, which this window does not show:
    // that is chosen in Cut my lost computers…, where what waits is shown (R6-4c-02).
    const cutLost = () => void run(async () => {
      try {
        await core.folderGroupCutLost(done.workspaceId, code.trim(), false, undefined, notRead);
      } catch (e) {
        if (!notRead && notWhole(e)) setNotRead(true);
        if (reasonOf(e) === 'keys-to-come') setKeys(true);
        throw e;
      }
    }, () => setCut(true));
    return (
      <Frame title="This computer is now the owner’s" onClose={onClose} close="Done" problem={problem}
        action={done.lost > 0 && !cut && !keys ? { label: busy ? 'Writing…' : notRead ? 'Cut them now anyway' : 'Cut the lost computers', disabled: busy, run: cutLost } : null}>
        {done.lost === 0 ? (
          <p>Your lost computers were cut. No one remaining held the keys they held, so no one can give them to this computer: what was written under those keys cannot be read any more. What you add now is shared as before.</p>
        ) : cut ? (
          <p role="status">Your lost computers were cut: what they write from now on counts for no one. What they wrote before stays.</p>
        ) : (
          <Steps>
            <li><strong>Wait for a member.</strong> A member’s computer gives this one the group’s keys the next time it exchanges with the group. Until then the group’s contents do not show here.</li>
            <li><strong>Cut the lost computers</strong> ({done.lost}) once the contents show, here or later from the group’s own <em>Cut my lost computers…</em>, with the recovery code typed again. It waits until this computer holds the keys they held that another computer can still give, so that what they wrote before stays valid.</li>
          </Steps>
        )}
        {notRead && !cut && !keys && <p className="callout callout-warn small">{NOT_READ}</p>}
        {keys && !cut && <p className="callout callout-warn small">The cut waits for the keys a member’s computer still holds. Close this; once that computer has exchanged with the group, choose <strong>Cut my lost computers…</strong> on the group, with the recovery code. That window also shows what cutting them before then sets aside.</p>}
      </Frame>
    );
  }
  return (
    <Frame title="Recover your group with its recovery code" onClose={onClose} problem={problem}
      action={{ label: busy ? 'Recovering…' : 'Choose the folder and recover', disabled: busy || !code.trim() || !name.trim() || !sure, run: () => void run(() => core.folderGroupRecover(code.trim(), name.trim()), (v) => { if (v) setDone(v); }) }}>
      <p className="small">Use this only if every computer of yours in the group is lost. If you still have one, add this computer from it with <em>Add another of my computers…</em> instead.</p>
      <Steps>
        <li><strong>Make sure the group’s folder is on this computer,</strong> through your storage provider’s application, and that its files have arrived.</li>
        <li>
          <div className="field">
            <label htmlFor="folder-recovery-code">Recovery code</label>
            <input id="folder-recovery-code" className="input mono" value={code} readOnly={busy} spellCheck={false} autoComplete="off" onChange={(e) => setCode(e.target.value)} />
            <div className="field-hint">The code shown once when the group was made: 26 letters and digits, in groups of five.</div>
          </div>
        </li>
        <li>
          <div className="field">
            <label htmlFor="folder-recover-name">A name for this computer</label>
            <input id="folder-recover-name" className="input" value={name} maxLength={200} readOnly={busy} onChange={(e) => setName(e.target.value)} />
          </div>
        </li>
        <li><label className="check"><input type="checkbox" checked={sure} disabled={busy} onChange={(e) => setSure(e.target.checked)} /> Every other computer of mine in this group is lost: it will be cut, and what it writes from then on counts for no one.</label></li>
        <li><strong>Choose the group’s folder</strong> in the window that opens when you press the button below.</li>
      </Steps>
    </Frame>
  );
}

/** A new invitation for a folder group. */
export function FolderInviteDialog({ core, group, onClose }: { core: FolderGroupsCore; group: GroupView; onClose: () => void }) {
  const [role, setRole] = useState<'member' | 'reader'>('member');
  const [code, setCode] = useState<string | null>(null);
  const { busy, problem, run } = useStep();
  return (
    <Frame title={`Invite someone to ${group.name}`} onClose={onClose} close={code ? 'Done' : 'Cancel'} problem={problem}
      action={code ? null : { label: busy ? 'Writing…' : 'Make an invitation', disabled: busy, run: () => void run(() => core.folderGroupInvite(group.workspaceId, role), setCode) }}>
      <p className="small">Share the folder with them first, in your storage provider’s application. Then send them this invitation by another way than the folder.</p>
      <fieldset className="row-wrap" style={{ gap: 10 }}>
        <legend className="small">Their role</legend>
        <label className="check"><input type="radio" name="folder-invite-role" checked={role === 'member'} disabled={busy || !!code} onChange={() => setRole('member')} /> Member: reads and adds</label>
        <label className="check"><input type="radio" name="folder-invite-role" checked={role === 'reader'} disabled={busy || !!code} onChange={() => setRole('reader')} /> Reader: reads only</label>
      </fieldset>
      {code && <InvitationCode code={code} />}
    </Frame>
  );
}

/**
 * Another computer of this person (§7.4): the same person, with the same name, role and work, never a second member.
 * The code is used on the other computer; the request comes back here, approved with the check code shown there.
 */
export function FolderDeviceDialog({ core, group, onClose }: { core: FolderGroupsCore; group: GroupView; onClose: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const { busy, problem, run } = useStep();
  return (
    <Frame title={`Add another of your computers to ${group.name}`} onClose={onClose} close={code ? 'Done' : 'Cancel'} problem={problem}
      action={code ? null : { label: busy ? 'Writing…' : 'Make a code for my other computer', disabled: busy, run: () => void run(() => core.folderGroupInviteDevice(group.workspaceId), setCode) }}>
      <p className="small">Your other computer joins as you: the same name, role and projects, and what you wrote there counts as yours. Nobody else can use this code to join as you; it is approved only here.</p>
      <Steps>
        <li value={1}>On the other computer, make the group’s folder available there: sign in to the same storage account and let the folder synchronize, or accept the share again.</li>
        <li value={2}>There, open ResearchBase, then <strong>Sync and storage</strong>, then <strong>Join a group in a shared folder</strong>, and paste this code.{code && <InvitationCode code={code} />}</li>
        <li value={3}>Back here, open <strong>Requests to join…</strong> and type the check code the other computer shows.</li>
      </Steps>
    </Frame>
  );
}

/** Requests to join that wait for approval with their check code (§7.3, contract 5). */
export function FolderRequestsDialog({ core, group, onClose }: { core: FolderGroupsCore; group: GroupView; onClose: () => void }) {
  const [requests, setRequests] = useState<FolderRequest[] | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [done, setDone] = useState<string | null>(null);
  const { busy, problem, run } = useStep();
  useEffect(() => { void run(() => core.folderGroupRequests(group.workspaceId), setRequests); }, [core, group.workspaceId]);
  // A request whose invitation was already used is not offered for approval (R6-3b-15): it is said, with what to do.
  const open = requests?.filter((r) => !r.admitted && !r.spent) ?? [];
  const used = requests?.filter((r) => !r.admitted && r.spent) ?? [];
  return (
    <Frame title={`Requests to join ${group.name}`} onClose={onClose} close="Close" problem={problem} action={null}>
      {requests === null ? <p className="small">Looking in the folder…</p> : open.length === 0 ? <p className="small">No request waits. A request appears here once the person’s computer has written it and the folder has brought it to this computer.</p> : (
        <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Requests to join">
          {open.map((r) => (
            <li key={r.id} className="stack" style={{ gap: 4 }}>
              <div>{r.role === 'device' ? <>Another computer of yours (<strong>{r.name}</strong>) asks to be added as you.</> : <><strong>{r.name}</strong> asks to join as {r.role === 'member' ? 'a member' : 'a reader'}.</>}</div>
              <div className="row-wrap">
                <label htmlFor={`check-${r.id}`} className="small">{r.role === 'device' ? 'Check code your other computer shows' : 'Check code they read to you'}</label>
                <input id={`check-${r.id}`} className="input mono" style={{ width: '12em' }} value={typed[r.id] ?? ''} readOnly={busy} autoComplete="off" spellCheck={false} onChange={(e) => setTyped({ ...typed, [r.id]: e.target.value })} />
                <button type="button" className="btn btn-sm btn-primary" disabled={busy || !(typed[r.id] ?? '').trim()} title={(typed[r.id] ?? '').trim() ? undefined : 'Type the check code they read to you first.'} onClick={() => void run(async () => { await core.folderGroupApprove(group.workspaceId, r.id, typed[r.id]!.trim()); return core.folderGroupRequests(group.workspaceId); }, (v) => { setRequests(v); setDone(`${r.name} was approved. Their computer opens the group once the approval has arrived through the folder.`); })}>Approve</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {used.length > 0 && (
        <ul className="stack small" style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Requests with a used invitation">
          {used.map((r) => <li key={r.id}><strong>{r.name}</strong> asked with an invitation that was already used to let someone in. If this is someone you expect, make a new invitation for them.</li>)}
        </ul>
      )}
      <p className="small" role="status">{done ?? ''}</p>
    </Frame>
  );
}

const ROLE: Record<FolderPerson['role'], string> = { owner: 'owner', admin: 'administrator', member: 'member', reader: 'reader', unsettled: 'role being settled' };

/** The group's people, and removing one (§3.3). */
export function FolderPeopleDialog({ core, group, onClose }: { core: FolderGroupsCore; group: GroupView; onClose: () => void }) {
  const [people, setPeople] = useState<FolderPerson[] | null>(null);
  // A removal, or a role change of someone whose changes this computer cannot all read yet, waits for a confirmation.
  // `d`: the computer a cut is of (§14.3), one of the person's several.
  const [sure, setSure] = useState<{ p: FolderPerson; to: 'remove' | 'member' | 'reader' | 'admin' | 'not-admin' | 'cut'; d?: FolderComputer; notRead?: true; keys?: true; project?: true } | null>(null);
  const [done, setDone] = useState('');
  const { busy, problem, run } = useStep();
  useEffect(() => { void run(() => core.folderGroupPeople(group.workspaceId), setPeople); }, [core, group.workspaceId]);
  const me = people?.find((p) => p.you);
  const owner = me?.role === 'owner';
  // An owner's computer acts on anyone but the owner; an administrator's, on people who are not protected (the owner, an
  // administrator, a former one, ADR 0062 §3.6, K-110): its statement about them would be void.
  const mayAct = (p: FolderPerson) => !p.you && !p.removed && p.role !== 'owner' && (owner || (me?.role === 'admin' && !p.protected && p.role !== 'admin'));
  // Refused because this computer has not read the whole folder, or cannot read some of the person's changes yet: asked
  // again, with what going on now does (R6-4b-01). Each choice is sent only once it was shown (R6-4c-02).
  type To = 'remove' | 'member' | 'reader' | 'admin' | 'not-admin' | 'cut';
  const again = (p: FolderPerson, to: To, now: boolean, readNow: boolean, d?: FolderComputer) => (e: unknown): never => {
    // What was shown is kept only for the same choice about the same person and computer.
    const same = sure?.p.key === p.key && sure.to === to && sure.d?.id === d?.id;
    const notRead = (!readNow && notWhole(e)) || (same && sure.notRead);
    const keys = (!now && keysWait(e)) || (same && sure.keys);
    const project = (!now && projectWait(e)) || (same && sure.project);
    if ((!readNow && notWhole(e)) || (!now && keysWait(e))) setSure({ p, to, ...(d ? { d } : {}), ...(notRead ? { notRead: true as const } : {}), ...(keys ? { keys: true as const } : {}), ...(project ? { project: true as const } : {}) });
    throw e;
  };
  const setAdmin = (p: FolderPerson, admin: boolean, readNow = false) => void run(async () => { await core.folderGroupSetAdmin(group.workspaceId, p.key, admin, readNow).catch(again(p, admin ? 'admin' : 'not-admin', false, readNow)); return core.folderGroupPeople(group.workspaceId); }, (v) => {
    setPeople(v);
    setSure(null);
    setDone(admin ? `${p.name} is now an administrator. Their computers act as one from their next exchange with the group.` : `${p.name} is no longer an administrator. What this computer had received of what they did as one stands; they keep their role.`);
  });
  const setRole = (p: FolderPerson, role: 'member' | 'reader', now = false, readNow = false) => void run(async () => { await core.folderGroupSetRole(group.workspaceId, p.key, role, now, readNow).catch(again(p, role, now, readNow)); return core.folderGroupPeople(group.workspaceId); }, (v) => {
    setPeople(v);
    setSure(null);
    setDone(role === 'reader' ? `${p.name} is now a reader: they read what the group holds and change nothing. What they wrote stays.` : `${p.name} is now a member: they can add and change papers, notes and folders.`);
  });
  const remove = (p: FolderPerson, now: boolean, readNow: boolean) => void run(async () => { await core.folderGroupRemovePerson(group.workspaceId, p.key, now, readNow).catch(again(p, 'remove', now, readNow)); return core.folderGroupPeople(group.workspaceId); }, (v) => { setPeople(v); setDone(`${p.name} was removed. Also stop sharing the folder with them in your storage provider’s application.`); setSure(null); });
  const cut = (p: FolderPerson, d: FolderComputer, now: boolean, readNow: boolean) => void run(async () => { await core.folderGroupRemoveComputer(group.workspaceId, d.id, now, readNow).catch(again(p, 'cut', now, readNow, d)); return core.folderGroupPeople(group.workspaceId); }, (v) => { setPeople(v); setDone(`${d.name} was cut: what it writes from now on counts for no one, and what is written next is sealed under keys it does not hold. ${p.name} stays in the group with their other computers. Ask them to sign ${d.name} out of their storage provider’s account too, so that it stops receiving the folder.`); setSure(null); });
  const unread = (sure?.to === 'cut' ? sure.d?.unread : sure?.p.unread) ?? 0;
  // In a restricted project this computer is not in: no key will come, so waiting does not help (R6-4f-01).
  const outside = (sure?.to === 'cut' ? sure.d?.outside : sure?.p.outside) ?? 0;
  // Going on now: past what this computer cannot read yet of theirs (shown below), past a folder not read whole (shown
  // after that refusal), each only as shown. Ending an administration says what it cannot read yet of theirs (R6-4-07),
  // but has no wait for keys to go past: only the read is sent for it.
  const keysShown = !!sure && sure.to !== 'admin' && (unread > 0 || outside > 0 || !!sure.keys);
  const readShown = !!sure?.notRead;
  const nowText = keysShown || readShown ? ' now' : '';
  const label = !sure ? '' : sure.to === 'cut' ? `Cut ${sure.d!.name}${nowText}` : sure.to === 'remove' ? `Remove ${sure.p.name}${nowText}` : sure.to === 'admin' ? `Make ${sure.p.name} an administrator${nowText}`
    : sure.to === 'not-admin' ? `End ${sure.p.name}\u2019s administration${nowText}` : `Make ${sure.p.name} a ${sure.to}${nowText}`;
  return (
    <Frame title={`People of ${group.name}`} onClose={onClose} close="Close" problem={problem}
      action={sure ? { label: busy ? 'Writing…' : label, disabled: busy, run: () => (sure.to === 'cut' ? cut(sure.p, sure.d!, keysShown, readShown) : sure.to === 'remove' ? remove(sure.p, keysShown, readShown) : sure.to === 'admin' || sure.to === 'not-admin' ? setAdmin(sure.p, sure.to === 'admin', readShown) : setRole(sure.p, sure.to, keysShown, readShown)) } : null}>
      {people === null ? <p className="small">Reading the group…</p> : (
        <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="People">
          {people.filter((p) => !p.removed).map((p) => (
            <li key={p.key} className="row-wrap">
              <span><strong>{p.name}</strong>{p.you ? ' (you)' : ''}: {ROLE[p.role]}, {p.computers} {p.computers === 1 ? 'computer' : 'computers'}</span>
              {mayAct(p) && (p.role === 'member' || p.role === 'reader') && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { const to = p.role === 'member' ? 'reader' : 'member'; // Making a reader a member sets nothing aside, so it is not asked about (R6-4g-05).
                if (to === 'reader' && (p.unread || p.outside)) setSure({ p, to }); else setRole(p, to); }}>{p.role === 'member' ? 'Make a reader' : 'Make a member'}</button>}
              {owner && !p.you && !p.removed && (p.role === 'member' || p.role === 'reader') && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setSure({ p, to: 'admin' })}>Make an administrator…</button>}
              {owner && p.role === 'admin' && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setSure({ p, to: 'not-admin' })}>End administration…</button>}
              {mayAct(p) && <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setSure({ p, to: 'remove' })}>Remove…</button>}
              {/* One of several computers, lost or stolen, is cut on its own; a person's only computer is not (§14.3). */}
              {mayAct(p) && (p.devices?.length ?? 0) > 1 && p.devices!.map((d) => <button key={d.id} type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setSure({ p, to: 'cut', d })}>Cut {d.name}…</button>)}
            </li>
          ))}
        </ul>
      )}
      {sure && (
        <div className="callout callout-warn small">
          {sure.to === 'admin' && <p>Make {sure.p.name} an administrator? Their computers can then invite and approve people, change members’ roles, remove members and manage restricted projects. From then on only an owner can change their role or remove them, also after their administration ends.</p>}
          {sure.to === 'not-admin' && <p>End {sure.p.name}’s administration? What this computer has received of what they did as an administrator stands. What their computers did as one that has not reached this computer yet is set aside for everyone and cannot be brought back: if they acted lately, wait until their changes have arrived. Their computers stop acting as one at their next exchange with the group. They keep their role, and only an owner can change it or remove them.</p>}
          {sure.to === 'cut' && <p>Cut {sure.d!.name}, one of {sure.p.name}’s computers? Use this for a computer that is lost or stolen, or no longer theirs. It stops at its next look at the folder, and what it writes after counts for no one. What is written once the cut has reached the others’ computers is sealed under keys it does not hold; what it already has stays on it. {sure.p.name} stays in the group with their other computers, and can add a new one from them. Ask them to sign that computer out of their storage provider’s account too: until then it still receives the folder, and can read the group’s later names, roles and numbers of computers, never what is written once the cut has reached the others.</p>}
          {sure.to === 'remove' && <p>Remove {sure.p.name} from the group? Their computers stop at their next look at the folder, and what they write after counts for no one. What is written once the removal has reached the others’ computers is sealed under keys they do not hold. What they already have stays on their computers, and while the folder is still shared with them they can read the group’s names, roles and number of computers, never what is written once the removal has reached the others. Stop sharing the folder with them in your storage provider too.</p>}
          {sure.notRead && <p>{NOT_READ}</p>}
          {keysShown && (outside > 0 || !!sure.project) && <p>{outsideText(outside, sure.to === 'cut' ? 'that computer’s' : 'theirs', !!sure.p.protected)}</p>}
          {keysShown && (unread > 0 || (outside === 0 && !sure.project)) && <p>This computer cannot read {unread === 0 ? 'some changes' : unread === 1 ? 'one change' : `${unread} changes`} yet that may be {sure.to === 'cut' ? 'that computer’s' : 'theirs'}: another computer of the group holds the keys and gives them to this one when it next exchanges with the group. If you go on now, what of {sure.to === 'cut' ? 'that computer’s' : 'theirs'} this computer has not read is set aside for everyone. To keep it, close this and try again after that exchange.</p>}
        </div>
      )}
      <p className="small" role="status">{done}</p>
    </Frame>
  );
}

/** A new project of a folder group: shared with every member, or, by an owner or an administrator, with the people chosen (§6.2). */
export function FolderProjectDialog({ core, group, onClose }: { core: FolderGroupsCore; group: GroupView; onClose: () => void }) {
  const [name, setName] = useState('');
  const [who, setWho] = useState<'all' | 'some'>('all');
  const [people, setPeople] = useState<FolderPerson[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const { busy, problem, run } = useStep();
  useEffect(() => { void run(() => core.folderGroupPeople(group.workspaceId), setPeople); }, [core, group.workspaceId]);
  // An owner's or an administrator's computer makes restricted projects (K-110).
  const owner = people?.some((p) => p.you && (p.role === 'owner' || p.role === 'admin')) ?? false;
  const others = (people ?? []).filter((p) => !p.you && !p.removed);
  const create = () => void run(() => (who === 'some' ? core.folderGroupRestrictProject(group.workspaceId, name.trim(), chosen) : core.folderGroupCreateProject(group.workspaceId, name.trim())), onClose);
  return (
    <Frame title={`New project in ${group.name}`} onClose={onClose} problem={problem}
      action={{ label: busy ? 'Writing…' : 'Create the project', disabled: busy || !name.trim(), run: create }}>
      <div className="field">
        <label htmlFor="folder-project-name">Name of the project</label>
        <input id="folder-project-name" className="input" value={name} maxLength={300} readOnly={busy} onChange={(e) => setName(e.target.value)} />
      </div>
      {owner ? (
        <fieldset className="field">
          <legend>Who sees it</legend>
          <label className="row-wrap"><input type="radio" name="folder-project-who" checked={who === 'all'} disabled={busy} onChange={() => setWho('all')} /> Everyone in the group, with its papers and folders</label>
          <label className="row-wrap"><input type="radio" name="folder-project-who" checked={who === 'some'} disabled={busy} onChange={() => setWho('some')} /> Only you and the people you choose</label>
          {who === 'some' && (
            <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="People in the project">
              {others.map((p) => (
                <li key={p.key}><label className="row-wrap"><input type="checkbox" checked={chosen.includes(p.key)} disabled={busy} onChange={(e) => setChosen(e.target.checked ? [...chosen, p.key] : chosen.filter((k) => k !== p.key))} /> {p.name} ({ROLE[p.role]})</label></li>
              ))}
              {!others.length && <li className="small">No one else is in the group yet; you can add people later, from <em>Restricted projects…</em>.</li>}
            </ul>
          )}
          {who === 'some' && <div className="field-hint">Only their computers are given the project’s key: its name, papers, notes and files are readable by them alone. Everyone in the group can see that a restricted project exists and who is in it. An owner or an administrator can add themself to it later, as every member sees.</div>}
        </fieldset>
      ) : <div className="field-hint">Every member of the group sees it, with its papers and folders.</div>}
    </Frame>
  );
}

/** The restricted projects of a folder group and who is in each; an owner or an administrator adds and takes people off (§6.2). */
export function FolderRestrictedDialog({ core, group, onClose }: { core: FolderGroupsCore; group: GroupView; onClose: () => void }) {
  const [state, setState] = useState<{ people: FolderPerson[]; projects: FolderRestricted[] } | null>(null);
  const [done, setDone] = useState('');
  const { busy, problem, run } = useStep();
  const load = async () => ({ people: await core.folderGroupPeople(group.workspaceId), projects: await core.folderGroupRestricted(group.workspaceId) });
  useEffect(() => { void run(load, setState); }, [core, group.workspaceId]);
  const me = state?.people.find((p) => p.you);
  const owner = me?.role === 'owner';
  const manages = owner || me?.role === 'admin';
  // Adding oneself is asked first, with what it does (R6-4i-06).
  // The project is named as the list names it, with its number when this computer cannot read its name (R6-6b-02).
  const [selfAdd, setSelfAdd] = useState<{ pr: FolderRestricted; label: string } | null>(null);
  // A taking off refused because this computer cannot read some of the person's changes yet (R6-3-08) can be made now.
  // Refused because this computer has not read the whole folder (R6-4-03): taken off on what it has read, when chosen;
  // each choice is sent only as shown (R6-4c-02).
  const [refused, setRefused] = useState<{ project: FolderRestricted; p: FolderPerson; keys: boolean; read: boolean; outside?: true } | null>(null);
  const change = (project: FolderRestricted, p: FolderPerson, member: boolean, now = false, readNow = false) => void run(async () => {
    try {
      await core.folderGroupProjectMember(group.workspaceId, project.id, p.key, member, now, readNow);
    } catch (e) {
      // Recognised by the refusal's code, not its words (R6-3b-15).
      const keys = !member && !now && keysWait(e);
      const read = !member && !readNow && notWhole(e);
      // Refused for changes in this project, which this computer is not in (R6-4h-05): waiting does not help.
      setRefused(keys || read ? { project, p, keys: keys || now, read: read || readNow, ...(projectWait(e) ? { outside: true as const } : {}) } : null);
      throw e;
    }
    return load();
  }, (v) => {
    setState(v);
    setRefused(null);
    setDone(member ? (p.you ? 'You were added, as every member sees. This computer is given the project’s key by a member’s computer at its next exchange.' : `${p.name} was added: their computers are given the project’s key at their next exchange.`) : `${p.name} was taken off the project. What is written in it from now on is sealed under a new key their computers do not hold; their computers remove what they kept of it.`);
  });
  return (
    <Frame title={`Restricted projects of ${group.name}`} onClose={onClose} close="Close" problem={problem} action={null}>
      {state === null ? <p className="small">Reading the group…</p> : !state.projects.length ? <p>There are no restricted projects. An owner or an administrator makes one with <em>New project…</em> and <em>Only you and the people you choose</em>.</p> : (
        <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Restricted projects">
          {state.projects.map((pr, i) => (
            <li key={pr.id} aria-label={pr.name ?? `Restricted project ${i + 1}`}>
              <strong>{pr.name ?? `A restricted project you are not in (${i + 1})`}</strong>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {state.people.filter((p) => !p.removed).map((p) => {
                  const inIt = pr.members.includes(p.key);
                  const why = !manages ? 'Only an owner or an administrator of the group changes who is in a restricted project.' : p.you && inIt ? 'You stay in the projects you are in.'
                    : !owner && inIt && p.protected ? 'An administrator does not take the owner or an administrator off a project. Ask the group\u2019s owner.' : undefined;
                  return (
                    <li key={p.key}>
                      <label className="row-wrap" title={why}>
                        <input type="checkbox" checked={inIt} disabled={busy || !!why} onChange={(e) => (p.you && e.target.checked ? setSelfAdd({ pr, label: pr.name ? `“${pr.name}”` : `the restricted project you are not in (${i + 1})` }) : change(pr, p, e.target.checked))} /> {p.name}{p.you ? ' (you)' : ''}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {selfAdd && me && (
        <div className="callout callout-warn small row-wrap" role="group" aria-label="Add yourself to this project">
          <span role="alert">Add yourself to {selfAdd.label}? Adding yourself gives your computers this project’s key: its name, papers, notes and files. Every member sees that you were added, and you cannot take yourself off here afterwards.</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { const { pr } = selfAdd; setSelfAdd(null); change(pr, me, true); }}>Add me to this project</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setSelfAdd(null)}>Cancel</button>
        </div>
      )}
      {refused && (
        <div className="callout callout-warn small row-wrap">
          <span>{refused.keys && (refused.outside
            ? <>Taking {refused.p.name} off now sets aside, for everyone, what of theirs in this project this computer cannot read: it is not in the project, so waiting does not help. To keep it, add yourself to the project above, wait until this computer has exchanged with the group, and do this again. </>
            : <>Taking {refused.p.name} off now sets aside what of theirs in this project this computer has not read yet. </>)}{refused.read && NOT_READ}</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => change(refused.project, refused.p, false, refused.keys, refused.read)}>Take {refused.p.name} off now</button>
        </div>
      )}
      <p className="small">Taking someone off does not take back what their computers already received; it stops what is written after.</p>
      <p className="small" role="status">{done}</p>
    </Frame>
  );
}
