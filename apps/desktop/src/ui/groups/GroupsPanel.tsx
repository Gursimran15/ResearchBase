import { useEffect, useState, type ReactNode } from 'react';
import { RefreshCw, UserPlus, Users } from 'lucide-react';
import type { EndedAccess, GroupCopies, GroupDecision, GroupIssues, GroupsView, GroupView, RestoredServer } from '@researchbase/domain/groups';
import { BOTH_KEPT_FIELDS, computerName } from '@researchbase/domain/groups';
import type { RemoteCore } from '../../remote/remoteCore';
import { Pill, Segmented } from '../components/bits';
import { relTime, shortDate } from '../format';
import { GroupAdminDialog, type GroupAdminCore } from './GroupAdminDialog';
import { AttachGroupDialog, CreateGroupDialog, JoinGroupDialog, SignInAgainDialog } from './GroupDialogs';
import { GroupComputersDialog } from './GroupComputersDialog';
import { KeepDefaultsForm } from './GroupKeepDialog';
import { Confirm } from './GroupLibraryDialogs';
import { FolderCreateDialog, FolderDeviceDialog, FolderInviteDialog, FolderJoinDialog, FolderPeopleDialog, FolderCutDialog, FolderProjectDialog, FolderRecoverDialog, FolderRequestsDialog, FolderRestrictedDialog, type FolderGroupsCore } from './FolderGroupDialogs';

/** The calls the panel needs, so tests can give their own. */
export type GroupsCore = Pick<RemoteCore, 'groupLook' | 'groupProviders' | 'groupCheckServer' | 'groupJoin' | 'groupJoinWithKey' | 'groupCheckCode' | 'groupWays' | 'groupRecover' | 'groupCreate' | 'serverPrepared' | 'serverPrepare' | 'serverUpgrade' | 'serverFinish' | 'serverForget' | 'groupSignInAgain' | 'groupAttach' | 'groupSignOut' | 'groupComputers' | 'groupRemoveComputer' | 'groupRemove' | 'groupKeysUnreadable' | 'groupStartKeysAgain' | 'groupCancelSignIn' | 'groupExchange' | 'groupSetSchedule' | 'groupIssues' | 'groupDecide' | 'groupKeepDefaults' | 'groupDropCopies'> & GroupAdminCore & FolderGroupsCore;

const STATE: Record<GroupView['state'], { label: string; tone: 'ok' | 'warn' | 'danger' | 'muted' }> = {
  opening: { label: 'Opening…', tone: 'muted' },
  open: { label: 'Joined', tone: 'ok' },
  pending: { label: 'Waiting for approval', tone: 'warn' },
  locked: { label: 'Access ended', tone: 'danger' },
  away: { label: 'Locked until the server answers', tone: 'warn' },
  unavailable: { label: 'Could not be opened', tone: 'danger' },
};

/** How the group stands, in one sentence. */
export function groupStatus(g: GroupView): string {
  if (g.state === 'opening') return 'Its copy on this computer is being opened.';
  if (g.state === 'pending' && g.folder !== undefined) return 'Waiting for approval: read your check code to the person who invited you. The group opens by itself once the approval has arrived through the folder.';
  if (g.state === 'pending') {
    const wait = 'An administrator of the group has to approve you first.';
    switch (g.last?.status) {
      case undefined: case 'pending': return wait;
      case 'signed-out': return `${wait} You are signed out of this server, so ResearchBase cannot learn when that happens. Sign in again.`;
      default: return `${wait} ResearchBase could not ask the server about it: ${g.last!.message ?? 'it is asked again at the next exchange.'}`;
    }
  }
  if (g.state === 'locked') {
    const unsent = g.ended?.[0]?.unsent ?? 0;
    return `Your access to this group ended. ResearchBase removes its papers and files from this computer${unsent ? `, with ${n(unsent, 'change', 'changes')} of yours that ${unsent === 1 ? 'was' : 'were'} not sent` : ''}. Copies you saved elsewhere, or in your own library, stay.`;
  }
  if (g.state === 'unavailable') return 'Its copy on this computer could not be opened. Start ResearchBase again; if this stays, remove the group from this computer and add it again.';
  const before = g.lastDone ? ` Last exchanged ${relTime(g.lastDone)}.` : '';
  if (g.state === 'away') {
    const why = g.away === 'clock-set-back' ? 'This computer’s clock is earlier than it was.' : 'The server has not answered for longer than this copy may be used without it.';
    return `${why} The copy is locked and nothing was removed; it opens again when the server answers.${g.last?.status === 'signed-out' ? ' Sign in again first.' : ''}${before}`;
  }
  switch (g.last?.status) {
    case undefined:
      return g.lastDone ? before.trim() : 'Not exchanged yet.';
    case 'done':
      return `Exchanged ${relTime(g.last!.at)}.`;
    case 'signed-out':
      return `You are signed out of this server. Changes stay on this computer until you sign in again.${before}`;
    case 'failed':
      return `The exchange did not work. Try again; if this stays, start ResearchBase again.${before}`;
    default:
      return `${g.last!.message ?? 'The server did not take part.'}${before}`;
  }
}

/** All groups in a few words for the status bar; `warn` when one needs the person. */
export function groupsBrief({ groups }: GroupsView): { text: string; warn: boolean } | null {
  if (!groups.length) return null;
  const usable = groups.filter((g) => g.state !== 'locked');
  const others = usable.some((g) => g.state === 'unavailable' || g.state === 'away' || g.last?.status === 'signed-out' || g.held + g.conflicts > 0)
    ? 'group needs your attention'
    : usable.some((g) => g.last && !['done', 'pending'].includes(g.last.status)) ? 'group not exchanged' : null;
  // An ended access is said until its copy is removed, and never instead of what another group needs.
  if (usable.length < groups.length) return { text: others ? `Group access ended; another ${others}` : 'Group access ended', warn: true };
  if (others) return { text: others === 'group not exchanged' ? 'Group not exchanged' : 'A group needs your attention', warn: true };
  const done = groups.flatMap((g) => g.lastDone ?? []).sort();
  if (!done.length) return { text: groups.every((g) => g.state === 'pending') ? 'Group: waiting for approval' : 'Group: not exchanged yet', warn: false };
  return { text: `Group exchanged ${relTime(done[0]!)}`, warn: false };
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What a restore of the server means for this computer now. */
function restoredText(r: RestoredServer): string {
  const one = r.lost === 1;
  return `This group’s server was restored ${relTime(r.at)} from a backup of ${shortDate(r.backupAt)}.${r.waits ? ' What this computer has and the backup does not stays here and waits for your decision.' : ''}${r.lost
    ? ` ${n(r.lost, 'thing', 'things')} others wrote in shared work ${one ? 'is' : 'are'} not in that backup. You can still read ${one ? 'it' : 'them'} here, marked “Not on the server”, until ${one ? 'its author sends it' : 'their authors send them'} again.` : ''}`;
}

/** The files of a group on this computer (REQ-SHR-05). */
function copiesText(c: GroupCopies): string {
  const size = c.bytes < 1e6 ? `${Math.ceil(c.bytes / 1e3)} kB` : c.bytes < 1e9 ? `${(c.bytes / 1e6).toFixed(1)} MB` : `${(c.bytes / 1e9).toFixed(2)} GB`;
  return `${c.files ? `${n(c.files, 'file', 'files')} of the group on this computer, ${size}.` : 'No file of the group is on this computer.'}${c.missing ? ` ${n(c.missing, 'more is', 'more are')} to come.` : ''}${c.problem ? ` ${c.problem}` : ''}`;
}

/** What the end of one project means here. */
function endedText(e: EndedAccess): string {
  const lost = e.unsent ? `, with ${n(e.unsent, 'change', 'changes')} of yours that ${e.unsent === 1 ? 'was' : 'were'} not sent` : '';
  if (e.projectId === null) return `Your earlier membership in this group ended. What this computer still had of it was removed${lost}.`;
  const what = e.name ? `the project “${e.name}”` : 'a project';
  if (!e.removed) return `You no longer see ${what}. Its papers are locked on this computer until the server confirms that your access ended, or gives it back.`;
  const gone = e.removing ? `Its papers are removed${lost}; a file of it that another program is using goes at the next exchange.` : `What was only in it was removed from this computer${lost}.`;
  return `Your access to ${what} ended; this computer learned of it ${relTime(e.at)}. ${gone} Copies you saved elsewhere, or in your own library, stay.`;
}

/** The groups this computer has joined (REQ-SYNC-09, REQ-SYNC-11): joining, how the exchange stands, and what needs a decision. */
export function GroupsPanel({ core, view, start, serverFiles = null }: { core: GroupsCore; view: GroupsView; start?: string; serverFiles?: string | null }) {
  const [dialog, setDialog] = useState<{ kind: 'join' | 'create' | 'attach' | 'folder-create' | 'folder-join' | 'folder-recover' } | { kind: 'sign-in' | 'computers'; origin: string } | { kind: 'sign-out' | 'remove' | 'admin' | 'folder-invite' | 'folder-device' | 'folder-requests' | 'folder-people' | 'folder-project' | 'folder-restricted' | 'folder-cut'; group: GroupView } | null>(start === 'join' || start === 'create' || start === 'folder-create' || start === 'folder-join' ? { kind: start } : null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // This computer's keys for groups, when they cannot be read here (ADR 0052 §1, review R4-W5S2-01).
  const [unreadable, setUnreadable] = useState<{ groups: string[]; reason?: 'unreadable' | 'no-protection'; message?: string } | null>(null);
  const [startAgain, setStartAgain] = useState(false);
  useEffect(() => {
    let live = true;
    core.groupKeysUnreadable().then((u) => { if (live) setUnreadable(u); }, () => undefined);
    return () => { live = false; };
  }, [core, view]);
  const exchange = async () => {
    setBusy(true);
    // A refusal is shown as a notice; how each group's exchange ended is in its line.
    await core.groupExchange().catch(() => undefined);
    setBusy(false);
  };
  const { groups, schedule } = view;
  // Members and their addresses are shown only while the group is open here (review M25-08).
  const administered = dialog?.kind !== 'admin' || groups.some((g) => g.workspaceId === dialog.group.workspaceId && g.state === 'open');
  useEffect(() => { if (!administered) setDialog(null); }, [administered]);
  return (
    <section aria-labelledby="groups-title">
      <h2 id="groups-title" className="row" style={{ gap: 6 }}><Users size={16} aria-hidden /> Groups</h2>
      <p className="small">A group’s papers, folders, notes, discussions and pages are exchanged with the server the group chose, or through a folder its members share in Google Drive, OneDrive, SharePoint or another synchronized storage. Your personal library and your own notes are never part of it. The group’s papers are in the Library, under its name.</p>
      {/* Without the system's protection the keys may be whole: no offer to set them aside (review R4-W5S2b-01). */}
      {unreadable?.reason === 'no-protection' && (
        <div role="alert" className="callout callout-warn">
          <p>{unreadable.message}{unreadable.groups.length ? ` Groups waiting for it: ${unreadable.groups.map((g) => `“${g}”`).join(', ')}.` : ''}</p>
        </div>
      )}
      {unreadable && unreadable.reason !== 'no-protection' && (
        <div role="alert" className="callout callout-warn stack" style={{ gap: 6 }}>
          <p>This computer’s keys for groups cannot be read here: another account of this computer, a copied folder, or a damaged file. {unreadable.groups.length ? `These groups can no longer be opened from this computer: ${unreadable.groups.map((g) => `“${g}”`).join(', ')}.` : 'No group on this computer was joined with them.'}</p>
          <div><button type="button" className="btn btn-sm" onClick={() => setStartAgain(true)}>Start again with a new key…</button></div>
        </div>
      )}
      {groups.length === 0 ? (
        <p className="muted">You have not joined a group on this computer.</p>
      ) : (
        <ul className="stack" aria-label="Groups" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {groups.map((g) => (
            <li key={g.workspaceId} aria-label={g.name} className="stack" style={{ gap: 4 }}>
              <div className="row-wrap">
                <strong>{g.name}</strong>
                <Pill tone={STATE[g.state].tone}>{STATE[g.state].label}</Pill>
                <span className="small muted mono">{g.folder !== undefined ? g.folder : new URL(g.origin).host}</span>
              </div>
              <div className="small" role="status">
                {groupStatus(g)}
                {g.folderStatus?.message && ` ${g.folderStatus.message}`}
                {g.waiting > 0 && ` ${n(g.waiting, 'change waits', 'changes wait')} to be sent.`}
              </div>
              {g.state === 'pending' && g.key && <CheckCode core={core} group={g} />}
              {g.usedElsewhere && (
                <div className="callout callout-warn small" role="alert">
                  This group was opened with your key on another computer ({g.usedElsewhere.deviceName ? computerName(g.usedElsewhere.deviceName) : 'a computer without a name'}, {relTime(g.usedElsewhere.at)}). If that was not you, tell an owner of the group.
                </div>
              )}
              {g.leftOut > 0 && <div className="small">{n(g.leftOut, 'record of the group is', 'records of the group are')} not shown, because something else on this computer has the same identifier.</div>}
              {g.state === 'open' && g.ended?.map((e) => (
                <div key={e.projectId ?? 'earlier'} className="callout callout-warn small row-wrap">
                  <span>{endedText(e)}</span>
                  <button type="button" className="btn btn-sm" aria-label={`Understood: ${e.projectId === null ? 'your earlier membership' : e.name || 'a project'}`} onClick={() => void core.groupDecide(g.workspaceId, { do: 'seen-ended', projectId: e.projectId }).catch(() => undefined)}>Understood</button>
                </div>
              ))}
              {g.state === 'open' && g.restored && (
                <div className="callout callout-warn small row-wrap">
                  <span>{restoredText(g.restored)}</span>
                  <button type="button" className="btn btn-sm" aria-label="Understood: the server was restored" onClick={() => void core.groupDecide(g.workspaceId, { do: 'seen-restored' }).catch(() => undefined)}>Understood</button>
                </div>
              )}
              {g.state === 'open' && g.copies && (
                <div className="small row-wrap">
                  <span>{copiesText(g.copies)}</span>
                  {g.copies.files > 0 && <button type="button" className="btn btn-sm btn-ghost" aria-label={`Remove copies of files: ${g.name}`} onClick={() => void core.groupDropCopies(g.workspaceId).then(() => setNote('Copies kept because they were opened are gone. Files that are always available offline stay.'), (e: unknown) => setNote(e instanceof Error ? e.message : 'That did not work.'))}>Remove copies of files</button>}
                </div>
              )}
              {g.state === 'open' && g.held + g.conflicts > 0 && <Issues core={core} group={g} />}
              {g.folder !== undefined ? (
                <div className="row-wrap">
                  {g.state === 'open' && <button type="button" className="btn btn-sm" onClick={() => setDialog({ kind: 'folder-invite', group: g })}>Invite…</button>}
                  {g.state === 'open' && <button type="button" className="btn btn-sm" onClick={() => setDialog({ kind: 'folder-requests', group: g })}>Requests to join…</button>}
                  {g.state === 'open' && <button type="button" className="btn btn-sm" onClick={() => setDialog({ kind: 'folder-people', group: g })}>People…</button>}
                  {g.state === 'open' && <button type="button" className="btn btn-sm" onClick={() => setDialog({ kind: 'folder-project', group: g })}>New project…</button>}
                  {g.state === 'open' && <button type="button" className="btn btn-sm" onClick={() => setDialog({ kind: 'folder-restricted', group: g })}>Restricted projects…</button>}
                  {g.state === 'open' && <button type="button" className="btn btn-sm" onClick={() => setDialog({ kind: 'folder-device', group: g })}>Add another of my computers…</button>}
                  {(g.lostComputers ?? 0) > 0 ? <button type="button" className="btn btn-sm" onClick={() => setDialog({ kind: 'folder-cut', group: g })}>Cut my lost computers…</button>
                    : (g.ownComputers ?? 0) > 0 && g.state === 'open' && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDialog({ kind: 'folder-cut', group: g })}>Cut a lost computer of mine…</button>}
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDialog({ kind: 'remove', group: g })}>Remove from this computer…</button>
                </div>
              ) : (
              <div className="row-wrap">
                {g.state === 'open' && g.last?.status !== 'signed-out' && <button type="button" className="btn btn-sm" onClick={() => setDialog({ kind: 'admin', group: g })}>Members and projects…</button>}
                {/* Signing in opens no locked copy (review M25-03). */}
                {g.state !== 'locked' && (g.last?.status === 'signed-out'
                  ? <button type="button" className="btn btn-sm" onClick={() => setDialog({ kind: 'sign-in', origin: g.origin })}>Sign in again</button>
                  : <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDialog({ kind: 'sign-out', group: g })}>Sign out…</button>)}
                {/* A key account is one computer: owners and admins remove the member instead (ADR 0052 §1). */}
                {!g.key && g.state !== 'locked' && g.last?.status !== 'signed-out' && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDialog({ kind: 'computers', origin: g.origin })}>Your computers…</button>}
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDialog({ kind: 'remove', group: g })}>Remove from this computer…</button>
              </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="row-wrap" style={{ marginTop: 10 }}>
        <button type="button" className="btn" onClick={() => setDialog({ kind: 'join' })}><UserPlus size={13} aria-hidden /> Join with an invitation</button>
        <button type="button" className="btn" onClick={() => setDialog({ kind: 'attach' })}>Add a group you belong to</button>
        <button type="button" className="btn" onClick={() => setDialog({ kind: 'create' })}>Create a group on a server</button>
        <button type="button" className="btn" onClick={() => setDialog({ kind: 'folder-create' })}>Create a group in a shared folder</button>
        <button type="button" className="btn" onClick={() => setDialog({ kind: 'folder-join' })}>Join a group in a shared folder</button>
        <button type="button" className="btn btn-ghost" onClick={() => setDialog({ kind: 'folder-recover' })}>Recover my group with its recovery code…</button>
        {groups.length > 0 && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void exchange()}>
            <RefreshCw size={13} aria-hidden /> {busy ? 'Exchanging…' : 'Exchange now'}
          </button>
        )}
      </div>
      {/* Always present, so a screen reader announces what is put in it. */}
      <p className="small" role="status">{note}</p>
      {groups.length > 0 && (
        <div className="row-wrap" style={{ marginTop: 10 }}>
          <span className="small">When to exchange</span>
          <Segmented
            label="When to exchange"
            value={schedule.frequency}
            onChange={(frequency) => void core.groupSetSchedule({ ...schedule, frequency }).catch(() => undefined)}
            options={[
              { value: 'automatic', label: 'Automatic', title: 'After each change and every five minutes' },
              { value: 'scheduled', label: 'Every…' },
              { value: 'manual', label: 'Only when I ask' },
            ]}
          />
          {schedule.frequency === 'scheduled' && (
            <select className="select" aria-label="Interval" value={schedule.minutes} onChange={(e) => void core.groupSetSchedule({ ...schedule, minutes: Number(e.target.value) }).catch(() => undefined)}>
              {[...new Set([5, 15, 30, 60, schedule.minutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m} minutes</option>)}
            </select>
          )}
        </div>
      )}
      {groups.length > 0 && <KeepDefaultsForm core={core} value={view.keep} />}
      {dialog?.kind === 'join' && <JoinGroupDialog core={core} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'create' && <CreateGroupDialog core={core} serverFiles={serverFiles} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'attach' && <AttachGroupDialog core={core} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'folder-create' && <FolderCreateDialog core={core} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'folder-join' && <FolderJoinDialog core={core} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'folder-recover' && <FolderRecoverDialog core={core} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'folder-invite' && <FolderInviteDialog core={core} group={dialog.group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'folder-device' && <FolderDeviceDialog core={core} group={dialog.group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'folder-requests' && <FolderRequestsDialog core={core} group={dialog.group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'folder-people' && <FolderPeopleDialog core={core} group={dialog.group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'folder-project' && <FolderProjectDialog core={core} group={dialog.group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'folder-restricted' && <FolderRestrictedDialog core={core} group={dialog.group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'folder-cut' && <FolderCutDialog core={core} group={dialog.group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'sign-out' && (
        <Sure
          title={`Sign out of ${new URL(dialog.group.origin).host}?`}
          action="Sign out"
          onClose={() => setDialog(null)}
          run={async () => setNote((await core.groupSignOut(dialog.group.origin)) ? 'Signed out.' : 'Signed out on this computer. The server could not be told; the sign-in there runs out by itself.')}
        >
          This ends this computer’s sign-in for every group on this server. The copies of their papers stay here and can be read by whoever uses ResearchBase on this computer; remove a group to delete its copy. Changes not sent yet wait until you sign in again.
        </Sure>
      )}
      {dialog?.kind === 'remove' && (
        <RemoveDialog
          group={dialog.group}
          // The key can go with the last group of its server joined with it; the core refuses where another uses it.
          lastWithKey={!!dialog.group.key && !groups.some((g) => g.key && g.origin === dialog.group.origin && g.workspaceId !== dialog.group.workspaceId)}
          onClose={() => setDialog(null)}
          run={async (forgetKey) => {
            await core.groupRemove(dialog.group.workspaceId, forgetKey);
            setNote(`“${dialog.group.name}” was removed from this computer${forgetKey ? ', with this computer’s key for its server' : ''}.`);
          }}
        />
      )}
      {startAgain && unreadable && (
        <Sure
          title="Start again with a new key on this computer?"
          action="Start again"
          onClose={() => setStartAgain(false)}
          run={async () => { await core.groupStartKeysAgain(); setUnreadable(null); setNote('The keys that could not be read were set aside. Join each group again with a new invitation.'); }}
        >
          {`The keys that cannot be read are set aside, not deleted: on the computer and account where they were made they still work. ${unreadable.groups.length ? `These groups cannot be opened from this computer with them: ${unreadable.groups.map((g) => `“${g}”`).join(', ')}. ` : ''}Afterwards, ask an owner of each group for a new invitation. You join as a new member and are approved again; remove the old copies here.`}
        </Sure>
      )}
      {dialog?.kind === 'admin' && <GroupAdminDialog core={core} group={dialog.group} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'computers' && <GroupComputersDialog core={core} origin={dialog.origin} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'sign-in' && <SignInAgainDialog core={core} origin={dialog.origin} onClose={() => setDialog(null)} />}
    </section>
  );
}

/** What removing a group's copy means for this person. */
function removal(g: GroupView): string {
  if (g.folder !== undefined) {
    // An unavailable copy could not be opened: what of yours it holds cannot be counted (R6-4b-05). An open one counts
    // what is lost with it: changes not written yet, and those that wait for a decision, the only place a change of
    // yours refused as out of date is kept (R6-4c-04).
    const counted = [g.waiting > 0 && n(g.waiting, 'change that was not written to the folder yet', 'changes that were not written to the folder yet'),
      g.held > 0 && n(g.held, 'change that waits for your decision', 'changes that wait for your decision'),
      g.conflicts > 0 && n(g.conflicts, 'conflict of yours not decided yet', 'conflicts of yours not decided yet')].filter(Boolean).join(', ');
    const lost = g.state === 'unavailable' ? ', with any change of yours that was not written to the folder yet or waits for your decision: this copy could not be opened, so they cannot be counted or brought back'
      : counted ? `, with ${counted}` : '';
    return `This computer’s copy of the group and its keys for it are deleted${lost}. The shared folder and the group stay as they are, and your own library is not touched. To come back, join again with a new invitation; if you are the group’s owner, add this computer from another of yours, or, if this was your only one, recover the group with its recovery code.`;
  }
  if (g.state === 'locked') return 'Your access to this group ended. It is no longer listed here, and what is left of its copy is deleted.';
  if (g.state === 'pending') return 'The group is no longer listed here. Your request to join it stays with its administrators.';
  const unsent = [g.waiting > 0 && n(g.waiting, 'change that was not sent', 'changes that were not sent'), g.held > 0 && n(g.held, 'change that waits for your decision', 'changes that wait for your decision')].filter(Boolean).join(' and ');
  if (g.state !== 'open' && g.state !== 'away') return 'The copy of its papers on this computer is deleted. ResearchBase could not look into it: changes of yours that were not sent yet, if there are any, cannot be brought back. You stay a member, the group keeps its papers, and your own library is not touched. You can add the group again later.';
  return `The copy of its papers on this computer is deleted${unsent ? `, with ${unsent}, which cannot be brought back` : ''}. You stay a member, the group keeps its papers, and your own library is not touched. You can add the group again later. What you wrote for yourself about its papers stays, in “Shared with me”.`;
}

/** Removing a group's copy; with the last group joined by this computer's key at its server, the key may go too (review R4-W5S2-03). */
function RemoveDialog({ group, lastWithKey, onClose, run }: { group: GroupView; lastWithKey: boolean; onClose: () => void; run: (forgetKey: boolean) => Promise<void> }) {
  const [forget, setForget] = useState(false);
  return (
    <Sure title={`Remove “${group.name}” from this computer?`} action="Remove the copy" onClose={onClose} run={() => run(forget)}>
      {removal(group)}
      {lastWithKey && (
        <>
          {' '}
          <label className="row" style={{ gap: 6, marginTop: 8 }}>
            <input type="checkbox" checked={forget} onChange={(e) => setForget(e.target.checked)} />
            Also delete this computer’s key for this server
          </label>
          <span className="small">{forget
            ? 'You will no longer be able to open this group, or another of this server joined with this computer, on this computer. To come back you need a new invitation, and an owner approves you again as a new member. Choose this when an owner removed this computer, or when you leave for good.'
            : 'The key stays, so “Add a group you belong to” brings the group back as the same member.'}</span>
        </>
      )}
    </Sure>
  );
}

/** Asks once more, and says why when it did not work. */
function Sure({ title, action, onClose, run, children }: { title: string; action: string; onClose: () => void; run: () => Promise<void>; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const yes = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await run();
      onClose();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'That did not work.');
      setBusy(false);
    }
  };
  return <Confirm title={title} action={action} busy={busy} problem={problem} onClose={onClose} onYes={() => void yes()}>{children}</Confirm>;
}

const FIELD: Record<string, string> = {
  title: 'Title', entryType: 'Type', authors: 'Authors', year: 'Year', venue: 'Venue', volume: 'Volume', number: 'Issue or number', pages: 'Pages', publisher: 'Publisher', series: 'Series', editors: 'Editors', doi: 'DOI', arxiv: 'arXiv identifier', url: 'Address',
  abstract: 'Abstract', citationKey: 'Citation key', keyAliases: 'Other citation keys', keySource: 'Origin of the citation key', status: 'Publication status', name: 'Name', parentId: 'Parent folder', collectionId: 'Folder',
  text: 'Text', category: 'Kind of note', settled: 'Settled', date: 'Date', presenterId: 'Who presents', handoutPageId: 'Handout', archived: 'Over', questions: 'Questions to discuss',
};
const KIND: Record<string, string> = { work: 'paper', membership: 'place in a project', collection: 'folder', 'shared-annotation': 'note', discussion: 'discussion', page: 'page', comment: 'comment', session: 'reading session' };
const listed = (h: GroupIssues['held'][number]) => `${h.records.map(named).join(', ')}${h.more ? ` and ${h.more} more` : ''}`;
const named = (r: { kind: string; title: string }) => `${KIND[r.kind] ?? r.kind}${r.title ? ` “${r.title.slice(0, 120)}”` : ''}`;

/** What needs the person's decision. Nothing is settled by itself, and what would lose one's own text is asked twice. */
function Issues({ core, group }: { core: GroupsCore; group: GroupView }) {
  const [issues, setIssues] = useState<GroupIssues | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState<{ title: string; action: string; text: string; decision: GroupDecision } | null>(null);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await f();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };
  const load = () => run(async () => setIssues(await core.groupIssues(group.workspaceId)));
  const decide = (d: GroupDecision) => run(async () => {
    try {
      await core.groupDecide(group.workspaceId, d);
    } finally {
      // Also after a refusal: what is shown may be what changed.
      setIssues(await core.groupIssues(group.workspaceId));
    }
  });
  // An exchange may have brought or settled something since the list was read.
  const stale = issues !== null && (issues.held.length !== group.held || issues.conflicts.length !== group.conflicts);
  return (
    <div className="callout callout-warn small stack" style={{ gap: 6 }}>
      <div className="row-wrap">
        <span>{[group.held > 0 && `${n(group.held, 'change needs', 'changes need')} your decision`, group.conflicts > 0 && `${n(group.conflicts, 'field was', 'fields were')} changed here and by someone else`].filter(Boolean).join('; ')}.</span>
        {(!issues || stale) && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void load()}>{stale ? 'Show again' : 'Show'}</button>}
      </div>
      {problem && <div role="alert">{problem}</div>}
      {issues?.held.map((h) => (
        <div key={`h${h.id}`} role="group" aria-label={listed(h)}>
          <div>{listed(h)}: {h.reason}</div>
          <div className="row-wrap">
            {h.kind !== 'deleted-there'
              ? <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void decide({ do: 'retry', id: h.id })}>{h.kind === 'restored' ? 'Send to the group again' : 'Send again'}</button>
              : <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void decide({ do: 'restore', id: h.id })}>Restore for everyone, with my changes</button>}
            {h.takeOut && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setSure({ title: 'Take it out of your projects?', action: 'Take it out', text: `${h.records.map(named).join(', ')} leaves the projects you can change, and stays in the others. What you changed about it and did not send is lost.`, decision: { do: 'take-out', id: h.id } })}>Take it out of the projects I can change…</button>}
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => setSure(h.kind === 'restored'
                ? { title: 'Take the group’s state?', action: 'Take the group’s state', text: `What is only here about ${listed(h)} is lost on this computer, and what the group’s server has now takes its place. What the server does not have moves to Trash.`, decision: { do: 'discard', id: h.id } }
                : h.kind === 'refused'
                ? { title: 'Discard your changes?', action: 'Discard my changes', text: `What you changed about ${h.records.map(named).join(', ')} is lost, and the group’s version takes its place.`, decision: { do: 'discard', id: h.id } }
                : { title: 'Accept the deletion?', action: 'Accept and discard my changes', text: `What you changed about ${h.records.map(named).join(', ')} is lost, and it is deleted here too.`, decision: { do: 'discard', id: h.id } })}
            >
              {h.kind === 'restored' ? 'Take the group’s state…' : h.kind === 'refused' ? 'Discard my changes…' : 'Accept the deletion…'}
            </button>
          </div>
        </div>
      ))}
      {issues?.conflicts.map((c) => (
        <div key={`c${c.id}`} role="group" aria-label={`${FIELD[c.field] ?? c.field} of ${named(c)}`}>
          <div>{FIELD[c.field] ?? c.field} of {named(c)}</div>
          <dl className="dl">
            <dt>Now, by someone else</dt>
            <dd>{c.theirs || <span className="muted">empty</span>}</dd>
            <dt>Yours</dt>
            <dd>{c.mine || <span className="muted">empty</span>}</dd>
          </dl>
          <div className="row-wrap">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setSure({ title: 'Keep theirs?', action: 'Keep theirs', text: `Your version of this field is discarded: ${c.mine.slice(0, 300) || 'empty'}`, decision: { do: 'keep-theirs', id: c.id, mark: c.mark } })}>Keep theirs…</button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void decide({ do: 'use-mine', id: c.id, mark: c.mark })}>Use mine</button>
            {(BOTH_KEPT_FIELDS as readonly string[]).includes(c.field) && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void decide({ do: 'keep-both', id: c.id, mark: c.mark })}>Keep both</button>}
          </div>
        </div>
      ))}
      {sure && (
        <Confirm title={sure.title} action={sure.action} busy={busy} problem={null} onClose={() => setSure(null)} onYes={() => { setSure(null); void decide(sure.decision); }}>{sure.text}</Confirm>
      )}
    </div>
  );
}

/**
 * The check code of a computer that joined with its key (ADR 0052 §2): read out to whoever approves it, so that they
 * approve this computer and no other that got the link.
 */
function CheckCode({ core, group }: { core: GroupsCore; group: GroupView }) {
  const [code, setCode] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    core.groupCheckCode(group.workspaceId).then((c) => { if (live) setCode(c); }, () => { if (live) setCode(null); });
    return () => { live = false; };
  }, [core, group.workspaceId]);
  if (code === undefined) return null;
  if (code === null) return <div className="small">This computer has no check code for this group. Remove it from this computer and ask for a new invitation.</div>;
  return (
    // A labelled group: the code is read with what it is for, and no role is given a name it may not have (review R4-W5S2-08).
    <div role="group" aria-labelledby={`check-${group.workspaceId}`} className="callout small stack" style={{ gap: 4 }}>
      <span id={`check-${group.workspaceId}`}>Read this check code to the owner or admin who approves you, by speaking to them, not in the message that brought the link:</span>
      <strong className="mono" style={{ fontSize: '1.25em', letterSpacing: '0.05em' }}>{code}</strong>
    </div>
  );
}
