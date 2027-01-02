import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { adminRights, type GroupAdminChange, type GroupAdminView, type GroupInvitation, type GroupMember, type GroupProjectAccess } from '@researchbase/domain/groupAdmin';
import { computerName, type GroupView } from '@researchbase/domain/groups';
import { AI_MODES } from '@researchbase/domain/ai/privacy';
import type { AiPrivacyMode, FileSharingPolicy, Role, Visibility } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { Dialog } from '../components/Dialog';
import { Pill } from '../components/bits';
import { copyText } from '../dialogs/common';
import { Confirm } from './GroupLibraryDialogs';
import { GroupRecorded, type GroupRecordedCore } from './GroupRecorded';

export type GroupAdminCore = Pick<RemoteCore, 'groupAdmin' | 'groupAdminChange' | 'groupInvite'> & GroupRecordedCore;

const ROLE: Record<Role, string> = {
  owner: 'Owner', admin: 'Admin', researcher: 'Researcher', contributor: 'Contributor', viewer: 'Viewer',
};
const VISIBILITY: Record<Visibility, string> = { group: 'Everyone in the group', selected: 'Chosen members', private: 'Only its owner' };
const FILES: Record<FileSharingPolicy, string> = { none: 'No files may be shared', 'selected-members': 'Files, while only chosen members see it', 'any-audience': 'Files may be shared' };
/** Internal Research Group Reading (D-235, ADR 0063 §2): the administrator's switch and what it means. */
export const READING = { off: 'Internal reading: off', on: 'Internal reading: licensed and unknown-rights PDFs for members', notOffered: 'Internal reading: not offered by this group’s server yet. Its operator updates it to ResearchBase 1.0.0-rc.7 or later.' } as const;
export const READING_ON = 'Members may then share PDFs they have through an institutional licence, or whose rights are not known, with this project’s members for internal research reading only, after confirming that everyone here is an authorized user under that licence. Turn this on only if everyone you let into this project is. A publisher’s restriction is never shared this way; unpublished work and work under review only with the institution’s approval. These files are read in ResearchBase: not saved, printed, exported or passed on outside the project.';
const AI: Record<AiPrivacyMode, string> = {
  disabled: 'AI: not for its papers', 'local-only': 'AI: only on one’s own computer', 'lab-only': 'AI: also on an institution’s server',
  'cloud-confirm': 'AI: also cloud services, asked each time', 'cloud-allowed': 'AI: also cloud services',
};
const AI_MEANS: Record<AiPrivacyMode, string> = {
  disabled: 'No model reads the papers, and answers members have already are hidden.',
  'local-only': 'Only a model that runs on the member’s own computer reads the papers.',
  'lab-only': 'The text of the papers may also go to a server the member says their institution runs.',
  'cloud-confirm': 'The text of the papers may also go to the cloud service a member chose, after they confirmed each request.',
  'cloud-allowed': 'The text of the papers may also go to the cloud service a member chose.',
};
const INVITATION: Record<GroupInvitation['state'], string> = {
  open: 'Open', used: 'Used', expired: 'Expired', revoked: 'Withdrawn', lapsed: 'No longer valid: the person who made it may not invite any more',
};
/** A row of labelled fields with its button beside the fields, not beside their labels. */
const ROW = { alignItems: 'flex-end' } as const;
const AT_FIELD = { marginBottom: 12 } as const;
/** What another choice about files means for those shared already and those shared from now on (D-46, REQ-ACL-09). */
const filesMean = (p: GroupProjectAccess, to: FileSharingPolicy): string =>
  to === 'none' || (to === 'selected-members' && p.visibility === 'group')
    ? 'Nobody can open the files shared in it any more, until they are allowed again. Copies members saved stay with them.'
    : 'Files members save a copy of cannot be taken back.';
const called = (m: GroupMember) => m.name ?? m.email ?? 'A member without a name';
const said = (e: unknown) => (e instanceof Error ? e.message : 'That did not work.');

/**
 * Members, invitations and projects of one group (REQ-ACL-02, REQ-ACL-03, REQ-ACL-04). Read from the server when
 * opened and after every change, and not kept: without the server there is nothing here to see or do.
 */
export function GroupAdminDialog({ core, group, onClose }: { core: GroupAdminCore; group: GroupView; onClose: () => void }) {
  const [view, setView] = useState<GroupAdminView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState<{ title: string; action: string; text: string; change: GroupAdminChange; done: string } | null>(null);
  const [access, setAccess] = useState<string | null>(null);
  /** A key member being approved: the check code the approver types as the person reads it out (ADR 0052 §2). */
  const [checking, setChecking] = useState<{ memberId: string; typed: string } | null>(null);
  /** Counts answers and questions put aside: a choice not taken goes back to what holds. */
  const [round, setRound] = useState(0);
  const ws = group.workspaceId;
  const load = useCallback(async () => {
    try {
      setView(await core.groupAdmin(ws));
    } catch (e) {
      setProblem(said(e));
    }
  }, [core, ws]);
  useEffect(() => { void load(); }, [load]);

  /** Makes a change, then shows what the server has now: also after a refusal, which may mean someone was faster. */
  const change = async (c: GroupAdminChange, done: string): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    setNote('');
    let ok = false;
    try {
      await core.groupAdminChange(ws, c);
      ok = true;
      setNote(done);
    } catch (e) {
      setProblem(said(e));
    }
    await load();
    setRound((n) => n + 1);
    setBusy(false);
    return ok;
  };

  const rights = view && adminRights(view);
  const edited = view?.projects.find((p) => p.id === access) ?? null;
  return (
    <Dialog title={`Members and projects of “${group.name}”`} size="lg" onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      <div className="stack-lg">
        <p className="small" role="status">{note || (view || problem ? '' : 'Asking the group’s server…')}</p>
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
        {!view && problem && <button type="button" className="btn" onClick={() => { setProblem(null); void load(); }}>Try again</button>}
        {view && rights && (
          <>
            <section aria-labelledby="ga-members">
              <h3 id="ga-members">Members</h3>
              <ul className="stack" aria-label="Members" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {view.members.map((m) => {
                  const self = m.id === view.memberId;
                  const roles = rights.roles(m.id);
                  return (
                    <li key={m.id} aria-label={called(m)} className="row-wrap">
                      <strong>{called(m)}{self ? ' (you)' : ''}</strong>
                      {m.name && m.email && <span className="small muted">{m.email}</span>}
                      {m.status === 'pending' && <Pill tone="warn">Waiting for approval as {ROLE[m.role].toLowerCase()}</Pill>}
                      {m.status === 'active' && (roles.length > 0 ? (
                        <Choice key={`${m.role}-${round}`} label={`Role of ${called(m)}`} action={`Change the role of ${called(m)}`} value={m.role} options={[m.role, ...roles].map((r) => ({ value: r, label: ROLE[r] }))} busy={busy}
                          means={(r) => (r === 'admin' ? 'An admin sees everyone’s address, invites and removes people, and administers projects.' : '')} onTake={(role) => {
                          const c: GroupAdminChange = { do: 'set-role', memberId: m.id, role };
                          if (self || role === 'owner' || m.role === 'owner') setSure({ title: `Make ${self ? 'yourself' : called(m)} ${ROLE[role].toLowerCase()}?`, action: 'Change the role', change: c, done: 'The role was changed.', text: self ? 'You may not be able to take this back yourself.' : role === 'owner' ? 'An owner can do everything in the group, also remove you.' : 'This person will no longer be an owner.' });
                          else void change(c, 'The role was changed.');
                        }} />
                      ) : <span className="small">{ROLE[m.role]}</span>)}
                      {m.kind === 'key' && <span className="small muted">Joined with their computer{m.device ? ` (“${computerName(m.device)}”)` : ''}; no address checked</span>}
                      {/* Two people may give one name, by chance or not: said where it can matter (ADR 0052 §2, review R4-W5S2-04). */}
                      {m.name && view.members.some((o) => o.id !== m.id && o.name?.trim().toLowerCase() === m.name!.trim().toLowerCase()) && <Pill tone="warn">Another member has this name</Pill>}
                      {rights.approve(m.id) && m.kind !== 'key' && <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void change({ do: 'approve', memberId: m.id }, `${called(m)} is a member now.`)}>Approve</button>}
                      {rights.approve(m.id) && m.kind === 'key' && checking?.memberId !== m.id && <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => setChecking({ memberId: m.id, typed: '' })}>Approve…</button>}
                      {rights.approve(m.id) && m.kind === 'key' && checking?.memberId === m.id && (
                        <form className="stack" style={{ gap: 4, flexBasis: '100%' }} onSubmit={(e) => { e.preventDefault(); void change({ do: 'approve', memberId: m.id, checkCode: checking.typed.trim() }, `${called(m)} is a member now.`).then((ok) => { if (ok) setChecking(null); }); }}>
                          {m.checkReady === false && <span className="small">Their computer has not finished joining yet. Ask them to open Groups in ResearchBase.</span>}
                          <label htmlFor={`check-${m.id}`} className="small">Ask {called(m)} to read you the check code their Groups screen shows, by speaking, not in the message that carried the link. Type it here:</label>
                          <div className="row-wrap">
                            <input id={`check-${m.id}`} className="input mono" inputMode="numeric" autoComplete="off" maxLength={24} placeholder="1234-5678-9012-3456" value={checking.typed} onChange={(e) => setChecking({ memberId: m.id, typed: e.target.value })} aria-describedby={checking.typed.replace(/[\s-]/g, '').length !== 16 ? `check-why-${m.id}` : undefined} />
                            <button type="submit" className="btn btn-sm btn-primary" disabled={busy || checking.typed.replace(/[\s-]/g, '').length !== 16} aria-describedby={checking.typed.replace(/[\s-]/g, '').length !== 16 ? `check-why-${m.id}` : undefined}>Approve</button>
                            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setChecking(null)}>Cancel</button>
                          </div>
                          {checking.typed.replace(/[\s-]/g, '').length !== 16 && <span id={`check-why-${m.id}`} className="small muted">The code has sixteen digits.</span>}
                        </form>
                      )}
                      {rights.remove(m.id).ok && (
                        <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setSure(self
                          ? { title: `Leave “${group.name}”?`, action: 'Leave the group', change: { do: 'remove-member', memberId: m.id }, done: 'You left the group.', text: 'Its papers and files are removed from this computer at the next exchange, with changes that were not sent. Copies in your own library stay. To come back you need a new invitation.' }
                          : { title: m.status === 'pending' ? `Decline ${called(m)}?` : `Remove ${called(m)} from the group?`, action: m.status === 'pending' ? 'Decline' : 'Remove from the group', change: { do: 'remove-member', memberId: m.id }, done: `${called(m)} was removed.`, text: m.status === 'pending' ? 'This person does not join. They need a new invitation to ask again.' : `Their access ends now, and ResearchBase removes the group’s papers and files from their computers when it next reaches the server from there.${m.kind === 'key' ? ' The key on their computer no longer opens anything in the group.' : ''} What they copied or downloaded before cannot be taken back.` })}>
                          {self ? 'Leave…' : m.status === 'pending' ? 'Decline…' : 'Remove…'}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
            {view.invitations && rights.invite.length > 0 && (
              <section aria-labelledby="ga-invite">
                <h3 id="ga-invite">Invitations</h3>
                <InviteForm core={core} ws={ws} roles={rights.invite} onMade={() => { setNote(''); void load(); }} />
                {view.invitations.length > 0 && (
                  <ul className="stack" aria-label="Invitations" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                    {view.invitations.map((i) => (
                      <li key={i.id} className="row-wrap small">
                        <span>{ROLE[i.role]}, {i.boundEmail ? `for ${i.boundEmail}` : 'for anyone who has it, with approval'}</span>
                        <span className="muted">{INVITATION[i.state]}{i.state === 'used' && i.usedBy ? ` by ${i.usedBy}` : ''}{i.state === 'open' ? ` until ${new Date(i.expiresAt).toLocaleString()}` : ''}</span>
                        {i.state === 'open' && rights.withdraw(i.role) && <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => void change({ do: 'withdraw-invitation', invitationId: i.id }, 'The invitation was withdrawn.')}>Withdraw</button>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            <section aria-labelledby="ga-projects">
              <h3 id="ga-projects">Projects</h3>
              {view.projects.length === 0 && <p className="muted">There is no project you can see.</p>}
              <ul className="stack" aria-label="Projects" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {view.projects.map((p) => (
                  <li key={p.id} aria-label={p.name} className="row-wrap">
                    <strong>{p.name}</strong>
                    <span className="small">{VISIBILITY[p.visibility]}</span>
                    {!p.canRead && <Pill tone="muted">You administer it without seeing its papers</Pill>}
                    {!p.ownerActive && <Pill tone="warn">Its owner left the group</Pill>}
                    {rights.filePolicy(p) ? (
                      <Choice key={`${p.filePolicy}-${round}`} label={`Files in ${p.name}`} action={`Change whether files may be shared in ${p.name}`} value={p.filePolicy} busy={busy} means={(to) => filesMean(p, to)}
                        options={(['none', 'selected-members', 'any-audience'] as const).map((x) => ({ value: x, label: FILES[x] }))} onTake={(policy) => void change({ do: 'file-policy', projectId: p.id, policy }, 'Whether files may be shared was changed.')} />
                    ) : p.canRead && <span className="small muted">{FILES[p.filePolicy]}</span>}
                    {!p.readingOffered ? (rights.filePolicy(p) && <span className="small muted">{READING.notOffered}</span>) : rights.filePolicy(p) ? (
                      <Choice key={`${p.internalReading}-${round}`} label={`Internal Research Group Reading in ${p.name}`} action={`Change whether ${p.name} shares PDFs for internal reading`} value={p.internalReading ? 'on' : 'off'} busy={busy}
                        means={(to) => (to === 'on' ? READING_ON : 'Nobody can open the files shared only for internal reading in it any more, until it is turned on again. Other files are not affected.')}
                        options={[{ value: 'off', label: READING.off }, { value: 'on', label: READING.on }]} onTake={(to) => void change({ do: 'internal-reading', projectId: p.id, on: to === 'on' }, 'Internal Research Group Reading was changed.')} />
                    ) : p.canRead && p.internalReading && <span className="small muted">{READING.on}</span>}
                    {rights.filePolicy(p) ? (
                      <Choice key={`${p.onlineOnly}-${round}`} label={`Copies of ${p.name} on members’ computers`} action={`Change whether computers may keep copies of ${p.name}`} value={p.onlineOnly ? 'online' : 'keep'} busy={busy}
                        means={(to) => (to === 'online' ? 'Nobody can read its files, notes and discussions without the server any more. ResearchBase removes the copies from members’ computers at their next exchange; an older version of ResearchBase, or a copy someone saved, is not reached by this.' : 'Each member decides what their computer keeps.')}
                        options={[{ value: 'keep', label: 'Computers may keep copies' }, { value: 'online', label: 'Online only: no copies are kept' }]} onTake={(to) => void change({ do: 'online-only', projectId: p.id, onlineOnly: to === 'online' }, 'Whether computers may keep copies was changed.')} />
                    ) : p.canRead && p.onlineOnly && <span className="small muted">Online only: no copies are kept</span>}
                    {rights.filePolicy(p) ? (
                      <Choice key={`${p.aiRule}-${round}`} label={`AI for the papers of ${p.name}`} action={`Change where a model may read the papers of ${p.name}`} value={p.aiRule} busy={busy}
                        means={(to) => `${AI_MEANS[to]} ResearchBase on each member’s computer keeps to this; what someone does with a copy they saved is not reached by it.`}
                        options={AI_MODES.map((x) => ({ value: x, label: AI[x] }))} onTake={(rule) => void change({ do: 'ai-rule', projectId: p.id, rule }, 'Where a model may read the papers was changed.')} />
                    ) : p.canRead && <span className="small muted">{AI[p.aiRule]}</span>}
                    {rights.manage(p) && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setAccess(p.id)}>Who sees it…</button>}
                  </li>
                ))}
              </ul>
              {rights.createProject && <NewProject busy={busy} onCreate={(name, visibility) => change({ do: 'create-project', name, visibility }, `The project “${name}” was created.`)} />}
            </section>
            <GroupRecorded core={core} workspaceId={ws} memberId={view.memberId} whole={rights.seeRecord} projects={view.projects} />
          </>
        )}
      </div>
      {view && rights && edited && (
        <AccessDialog
          key={`${edited.id}-${edited.version}`} project={edited} members={view.members.filter((m) => m.status === 'active')} busy={busy} problem={problem} mayGive={rights.giveAway(edited)} onClose={() => setAccess(null)}
          onSave={(c) => {
            const done = 'Who sees the project was changed.';
            const to = c.do === 'project-access' && c.ownerId !== edited.ownerId ? view.members.find((m) => m.id === c.ownerId) : undefined;
            if (to) setSure({ title: `Give “${edited.name}” to ${to.id === view.memberId ? 'yourself' : called(to)}?`, action: 'Give the project', change: c, done, text: 'Its new owner decides who sees it, whether files may be shared in it, and who owns it next. You may not be able to take it back.' });
            else void change(c, done).then((ok) => { if (ok) setAccess(null); });
          }}
        />
      )}
      {sure && (
        <Confirm title={sure.title} action={sure.action} busy={busy} problem={null} onClose={() => { setSure(null); setRound((n) => n + 1); }} onYes={() => void change(sure.change, sure.done).then((ok) => { setSure(null); if (ok) setAccess(null); })}>{sure.text}</Confirm>
      )}
    </Dialog>
  );
}

/**
 * A choice that takes effect with its button. On Windows an arrow key changes a closed list at once, so a person going
 * through it by keyboard would otherwise commit every value on the way (review M25-01).
 */
function Choice<T extends string>({ label, action, value, options, busy, means, onTake }: { label: string; action: string; value: T; options: readonly { value: T; label: string }[]; busy: boolean; means: (to: T) => string; onTake: (to: T) => void }) {
  const [to, setTo] = useState(value);
  return (
    <>
      <span className="row" style={{ gap: 6 }}>
      <select className="select" aria-label={label} value={to} disabled={busy} onChange={(e) => setTo(e.target.value as T)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <button type="button" className="btn btn-sm" aria-label={action} disabled={busy || to === value} onClick={() => onTake(to)}>Change</button>
      </span>
      <span className="small" aria-live="polite">{to === value ? '' : means(to)}</span>
    </>
  );
}

function InviteForm({ core, ws, roles, onMade }: { core: GroupAdminCore; ws: string; roles: readonly Role[]; onMade: () => void }) {
  const [role, setRole] = useState<Role>(roles.includes('researcher') ? 'researcher' : roles[0]!);
  const [days, setDays] = useState(7);
  const [email, setEmail] = useState('');
  const [made, setMade] = useState<{ invitation: string; expiresAt: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);
  const make = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    setMade(null);
    setCopied('');
    try {
      setMade(await core.groupInvite(ws, { role, days, email: email.trim() || null }));
      onMade();
    } catch (x) {
      setProblem(said(x));
    }
    setBusy(false);
  };
  const copy = async () => setCopied((await copyText(made!.invitation)) ? 'Copied.' : 'The clipboard is not available here. Select the link and copy it yourself.');
  return (
    <form className="stack" onSubmit={(e) => void make(e)}>
      <div className="row-wrap" style={ROW}>
        <label className="field">Role<select className="select" value={role} onChange={(e) => setRole(e.target.value as Role)}>{roles.map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</select></label>
        <label className="field">Valid for<select className="select" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[1, 2, 3, 7].map((d) => <option key={d} value={d}>{d === 1 ? '1 day' : `${d} days`}</option>)}</select></label>
        <label className="field">Only for this email address (optional)<input className="input" type="email" maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <button type="submit" className="btn" style={AT_FIELD} disabled={busy}>Make an invitation</button>
      </div>
      <p className="small muted">Bound to an address, the invitation works only for an account whose sign-in service has verified it, and needs no approval. Without one, you approve the person after they used it.</p>
      {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
      {made && (
        <div className="callout small stack">
          <label className="field">Invitation link, shown only now<textarea className="textarea mono" readOnly rows={4} value={made.invitation} onFocus={(e) => e.target.select()} /></label>
          <div className="row-wrap"><button type="button" className="btn btn-sm" onClick={() => void copy()}>Copy</button><span role="status">{copied}</span></div>
          <p>Send it to one person in a way you trust: it works once, until {new Date(made.expiresAt).toLocaleString()}. They paste it in ResearchBase under Sync and storage › Join with an invitation; opened in a browser, it only shows them that step.</p>
        </div>
      )}
    </form>
  );
}

function NewProject({ busy, onCreate }: { busy: boolean; onCreate: (name: string, visibility: Visibility) => Promise<boolean> }) {
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('group');
  return (
    <form className="row-wrap" style={ROW} onSubmit={(e) => { e.preventDefault(); if (name.trim()) void onCreate(name.trim(), visibility).then((ok) => { if (ok) setName(''); }); }}>
      <label className="field">New project<input className="input" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field">Who sees it<select className="select" value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>{(['group', 'selected', 'private'] as const).map((v) => <option key={v} value={v}>{VISIBILITY[v]}</option>)}</select></label>
      <button type="submit" className="btn" style={AT_FIELD} disabled={busy || !name.trim()}>Create the project</button>
    </form>
  );
}

function AccessDialog({ project, members, busy, problem, mayGive, onClose, onSave }: { project: GroupProjectAccess; members: readonly GroupMember[]; busy: boolean; problem: string | null; mayGive: boolean; onClose: () => void; onSave: (c: GroupAdminChange) => void }) {
  const [visibility, setVisibility] = useState(project.visibility);
  const [ownerId, setOwner] = useState(project.ownerId);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set(project.selectedMemberIds));
  const [roles, setRoles] = useState<Record<string, Role>>(project.roleOverrides);
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  return (
    <Dialog
      title={`Who sees “${project.name}”`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onSave({ do: 'project-access', projectId: project.id, version: project.version, ownerId, visibility, selectedMemberIds: visibility === 'selected' ? [...selected] : [], roleOverrides: roles })}>Save</button>
        </>
      }
    >
      <div className="stack">
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
        <label className="field">Who sees it<select className="select" value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>{(['group', 'selected', 'private'] as const).map((v) => <option key={v} value={v}>{VISIBILITY[v]}</option>)}</select></label>
        {visibility === 'group' && project.visibility !== 'group' && project.filePolicy !== 'none' && (
          <p className="small" role="status">Files shared while fewer people saw the project cannot be opened any more, until someone shares them again with everyone.</p>
        )}
        <label className="field">Owner<select className="select" value={ownerId} disabled={!mayGive} onChange={(e) => setOwner(e.target.value)}>
          {!members.some((m) => m.id === ownerId) && <option value={ownerId}>Someone who left the group</option>}
          {members.map((m) => <option key={m.id} value={m.id}>{called(m)}</option>)}
        </select></label>
        <ul className="stack" aria-label="Members of the project" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {members.filter((m) => m.id !== ownerId).map((m) => (
            <li key={m.id} className="row-wrap">
              {visibility === 'selected' ? <label><input type="checkbox" checked={selected.has(m.id)} onChange={() => toggle(m.id)} /> {called(m)}</label> : <span>{called(m)}</span>}
              <select className="select" aria-label={`Role of ${called(m)} in this project`} value={roles[m.id] ?? ''} onChange={(e) => setRoles((r) => { const { [m.id]: _, ...rest } = r; return e.target.value ? { ...rest, [m.id]: e.target.value as Role } : rest; })}>
                <option value="">As in the group ({ROLE[m.role].toLowerCase()})</option>
                {(['admin', 'researcher', 'contributor', 'viewer'] as const).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}
              </select>
            </li>
          ))}
        </ul>
        <p className="small">Whoever loses sight of the project gets no more of it, and ResearchBase removes it from their computers when it next reaches the server from there. What they copied before cannot be taken back.</p>
      </div>
    </Dialog>
  );
}
