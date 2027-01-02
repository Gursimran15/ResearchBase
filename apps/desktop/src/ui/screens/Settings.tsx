import { AiMethod, AiProvider } from './AiProvider';
import { AiApplications } from './AiApplications';
import { WhyNot } from '../components/WhyNot';
import { BackupFolder } from './BackupFolder';
import { OneDrive } from './OneDrive';
import { useEffect, useState, type ReactNode } from 'react';
import { Activity, Bot, Cable, Cloud, Database, HardDrive, Laptop, Palette, RefreshCw, RotateCcw, Search, Shield, Users, FlaskConical, Info } from 'lucide-react';
import { Updates } from './Updates';
import { desktopBridge } from '../../remote/bridge';
import { networkReport, OUTCOME_LABEL, pauseWords, ROUTE_LABEL, type NetworkLogLine } from '@researchbase/domain/netLog';
import type { AiPrivacyMode, Id, OwnKind, Role } from '@researchbase/domain/types';
import { KIND_COLOURS, KIND_NAME, KINDS, ownKindsProblem } from '@researchbase/domain/library/marks';
import { KindMark } from '../reader/marking';
import type { AppSettings, BackupListing } from '@researchbase/domain/client';
import { useCore, useIsDemo, useSnap } from '../core';
import { useNav } from '../nav';
import { Dialog } from '../components/Dialog';
import { AddExample, RemoveExample } from '../components/Example';
import { Avatar, CategoryMark, Field, Pill, SectionTitle, Segmented } from '../components/bits';
import { ROLE_LABEL, memberName, relTime } from '../format';
import '../wiki/wiki.css';
import { useCapability } from '../capabilities';
import { isRemote, type RemoteCore } from '../../remote/remoteCore';
import { DiscoverySettings } from '../discover/DiscoverySettings';
import { ExportEverythingDialog } from '../dialogs/ExportEverythingDialog';
import { copyText } from '../dialogs/common';

/** A settings section whose feature the core does not provide yet (D-51). */
function NotYet({ id, title, planned, children }: { id: string; title: string; planned: string; children?: ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <p className="lead">Not in this version of ResearchBase. Planned for {planned}.</p>
      {children && <p className="muted">{children}</p>}
    </section>
  );
}

/** What belongs to a group is settled beside the group, not here. */
function InGroups({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const nav = useNav();
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <p>{children}</p>
      <button type="button" className="btn" onClick={() => nav.goArea('sync')}>Go to Sync and storage</button>
    </section>
  );
}

type Section = 'general' | 'ai' | 'ai-apps' | 'members' | 'devices' | 'integrations' | 'discovery' | 'backup' | 'updates' | 'demo' | 'diagnostics' | 'about';

const SECTIONS: { id: Section; label: string; icon: ReactNode; demoOnly?: boolean }[] = [
  { id: 'general', label: 'Appearance', icon: <Palette size={14} aria-hidden /> },
  { id: 'ai', label: 'AI and privacy', icon: <Bot size={14} aria-hidden /> },
  { id: 'ai-apps', label: 'AI applications', icon: <Cable size={14} aria-hidden /> },
  { id: 'members', label: 'Members and permissions', icon: <Users size={14} aria-hidden /> },
  { id: 'devices', label: 'Devices', icon: <Laptop size={14} aria-hidden /> },
  { id: 'integrations', label: 'Zotero and Microsoft', icon: <Database size={14} aria-hidden /> },
  { id: 'discovery', label: 'Discovery services', icon: <Search size={14} aria-hidden /> },
  { id: 'backup', label: 'Backup and restore', icon: <HardDrive size={14} aria-hidden /> },
  { id: 'updates', label: 'Updates', icon: <RefreshCw size={14} aria-hidden /> },
  ...(__RB_DEMO__ ? [{ id: 'demo' as const, label: 'Demonstration', icon: <FlaskConical size={14} aria-hidden />, demoOnly: true }] : []),
  { id: 'diagnostics', label: 'Diagnostics', icon: <Activity size={14} aria-hidden /> },
  { id: 'about', label: 'About', icon: <Info size={14} aria-hidden /> },
];

export const AI_MODE_LABEL: Record<AiPrivacyMode, { label: string; detail: string }> = {
  disabled: { label: 'Off', detail: 'No AI requests at all. Everything else works.' },
  'local-only': { label: 'Local only', detail: 'Only a model on this computer may read content.' },
  'lab-only': { label: 'Group server only', detail: 'Only a model run by the group may read content.' },
  'cloud-confirm': { label: 'Cloud, ask each time', detail: 'A cloud model may be used after you confirm what is sent.' },
  'cloud-allowed': { label: 'Cloud allowed', detail: 'A configured cloud model may be used without asking.' },
};

/** Settings › Updates (ADR 0064): the updater of the desktop application; a note elsewhere. */
function UpdatesSection() {
  const core = useCore();
  const snap = useSnap();
  const bridge = desktopBridge();
  return <Updates core={isRemote(core) ? core : null} view={snap.update} {...(bridge ? { openPage: (url: string) => void bridge.openExternal(url) } : {})} />;
}

/** Settings › AI applications (ADR 0057): the real screen in the desktop application, a note elsewhere. */
function AiAppsSection() {
  const core = useCore();
  const snap = useSnap();
  return <AiApplications core={isRemote(core) ? core : null} serving={!!snap.serving} />;
}

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-label">
        <strong>{label}</strong>
        {hint && <span>{hint}</span>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

export function SettingsScreen({ params }: { params?: Record<string, string> }) {
  const demo = useIsDemo();
  const core = useCore();
  const remote = isRemote(core);
  const caps = { ai: useCapability('ai'), group: useCapability('groupWorkspaces'), zotero: useCapability('zotero'), microsoft: useCapability('microsoft'), discovery: useCapability('discovery'), lookup: useCapability('identifierLookup') };
  const sections = SECTIONS.filter((s) => !s.demoOnly || demo);
  const wanted = params?.section as Section | undefined;
  const [section, setSection] = useState<Section>(wanted && sections.some((s) => s.id === wanted) ? wanted : 'general');
  useEffect(() => {
    if (wanted && sections.some((s) => s.id === wanted)) setSection(wanted);
  }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="page">
      <div className="page-header">
        <h1>Settings</h1>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {sections.map((s) => (
            <button key={s.id} type="button" className={`tree-item ${section === s.id ? 'is-active' : ''}`} aria-current={section === s.id ? 'page' : undefined} onClick={() => setSection(s.id)}>
              {s.icon}
              <span className="truncate">{s.label}</span>
            </button>
          ))}
        </nav>
        <div className="settings-body" data-testid={`settings-${section}`}>
          {section === 'general' && <General />}
          {section === 'ai' && (caps.ai ? <AiSettings /> : <NotYet id="set-ai" title="AI and privacy" planned="version 0.3">AI is off. Every feature of ResearchBase works without AI; when a provider is added, nothing is sent to it unless the privacy mode you choose allows it.</NotYet>)}
          {section === 'ai-apps' && <AiAppsSection />}
          {section === 'members' && (caps.group ? (remote ? <InGroups id="set-members" title="Members and permissions">Your personal library has one owner: you, on this computer. Members, roles, invitations and projects of a group are in “Members and projects…” beside the group.</InGroups> : <Members />) : <NotYet id="set-members" title="Members and permissions" planned="version 0.2 (group workspaces)">Your personal library has one owner: you, on this computer.</NotYet>)}
          {section === 'devices' && (caps.group ? (remote ? <InGroups id="set-devices" title="Devices">Your personal library is on this computer only. Beside each group in Sync and storage you can sign this computer out or remove the group’s copy from it. Where you signed in with a sign-in provider, <strong>Your computers…</strong> there lists the other computers signed in with your account and removes one, after you sign in again. Removing a member from a group ends the access of all their computers.</InGroups> : <Devices />) : <NotYet id="set-devices" title="Devices" planned="version 0.2 (group workspaces)">Devices are signed in to a group workspace. This library is on this computer only.</NotYet>)}
          {section === 'integrations' && (caps.zotero || caps.microsoft ? <Integrations /> : <NotYet id="set-int" title="Zotero and Microsoft" planned="version 0.1 (Zotero) and the Microsoft adapters">Neither is needed for local use. Import PDFs from Library › Import.</NotYet>)}
          {section === 'discovery' && (
            <>
              {caps.lookup && <IdentifierLookupSetting />}
              {caps.discovery ? isRemote(core) ? <DiscoverySettings core={core} /> : <Discovery /> : <NotYet id="set-disc" title="Discovery services" planned="version 0.5">Searching services for related papers is not in this version{caps.lookup ? '; only the identifier lookup above contacts a service, and only when you ask' : ', and no external service is contacted'}.</NotYet>}
            </>
          )}
          {section === 'backup' && <Backup />}
          {section === 'updates' && <UpdatesSection />}
          {__RB_DEMO__ && section === 'demo' && demo && <DemoSettings />}
          {section === 'diagnostics' && <Diagnostics />}
          {section === 'about' && <About />}
        </div>
      </div>
    </div>
  );
}

/** The name on the person's own notes and papers (U-28). A group shows the name it knows them by. */
function OwnName({ core, name }: { core: RemoteCore; name: string }) {
  const [text, setText] = useState(name);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => setText(name), [name]);
  return (
    <Row label="Your name" hint="Shown on what you write here. It stays on this computer; a group uses the name you joined it with.">
      <form className="row" onSubmit={(e) => { e.preventDefault(); core.setDisplayName(text).then(() => setSaid('Saved.'), (x: unknown) => setSaid(x instanceof Error ? x.message : 'The name could not be saved.')); }}>
        <input className="input" aria-label="Your name" maxLength={80} value={text} onChange={(e) => { setText(e.target.value); setSaid(null); }} />
        <button type="submit" className="btn btn-sm" disabled={!text.trim() || text.trim() === name}>Save</button>
        {said && <span className="small muted" role="status">{said}</span>}
      </form>
    </Row>
  );
}

function OwnKinds({ kinds, save }: { kinds: readonly OwnKind[]; save: (kinds: OwnKind[]) => Promise<void> }) {
  const [draft, setDraft] = useState<Omit<OwnKind, 'id'>>({ name: '', colour: '#7a5cc2', sign: '' });
  const [problem, setProblem] = useState<string | null>(null);
  const put = (next: OwnKind[]) => {
    const wrong = ownKindsProblem(next);
    setProblem(wrong);
    return wrong ? Promise.resolve(false) : save(next).then(() => true, (e: unknown) => { setProblem(e instanceof Error ? e.message : 'This could not be saved.'); return false; });
  };
  const change = (id: string, patch: Partial<OwnKind>) => put(kinds.map((k) => (k.id === id ? { ...k, ...patch } : k)));
  return (
    <div className="stack">
      {kinds.map((k) => (
        <div key={k.id} className="row" role="group" aria-label={k.name}>
          <KindMark kind={{ category: 'note', own: k }} withLabel={false} />
          <input type="color" aria-label={`Colour of ${k.name}`} value={k.colour} onChange={(e) => void change(k.id, { colour: e.target.value })} />
          <input key={k.name} className="input" style={{ width: 180 }} aria-label={`Name of ${k.name}`} maxLength={40} defaultValue={k.name} onBlur={(e) => { const el = e.currentTarget; if (el.value.trim() !== k.name) void change(k.id, { name: el.value }).then((ok) => { if (!ok) el.value = k.name; }); }} />
          <input key={`sign-${k.sign}`} className="input" style={{ width: 52 }} aria-label={`Sign of ${k.name}`} maxLength={2} defaultValue={k.sign} onBlur={(e) => { if (e.target.value.trim() !== k.sign) void change(k.id, { sign: e.target.value }); }} />
          <button type="button" className="btn btn-sm btn-ghost" aria-label={`Remove ${k.name}`} onClick={() => void put(kinds.filter((x) => x.id !== k.id))}>Remove</button>
        </div>
      ))}
      <form className="row" onSubmit={(e) => { e.preventDefault(); void put([...kinds, { ...draft, id: crypto.randomUUID() }]).then((ok) => { if (ok) setDraft({ ...draft, name: '', sign: '' }); }); }}>
        <input type="color" aria-label="Colour of the new kind" value={draft.colour} onChange={(e) => setDraft({ ...draft, colour: e.target.value })} />
        <input className="input" style={{ width: 180 }} aria-label="Name of the new kind" placeholder="Name, such as Method" maxLength={40} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        <input className="input" style={{ width: 52 }} aria-label="Sign of the new kind" placeholder="Sign" maxLength={2} value={draft.sign} onChange={(e) => setDraft({ ...draft, sign: e.target.value })} />
        <button type="submit" className="btn btn-sm" disabled={!draft.name.trim()}>Add kind</button>
      </form>
      {problem && <p className="small flagged" role="alert">{problem}</p>}
    </div>
  );
}

function General() {
  const snap = useSnap();
  const core = useCore();
  const s = snap.settings;
  const cats = KINDS;
  return (
    <section aria-labelledby="set-general">
      <h2 id="set-general">Appearance</h2>
      <p className="lead">How ResearchBase looks on this computer.</p>
      {isRemote(core) && <OwnName core={core} name={snap.me.name} />}
      <Row label="Theme">
        <Segmented<AppSettings['theme']>
          label="Theme"
          value={s.theme}
          onChange={(theme) => void core.updateSettings({ theme })}
          options={[
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
            { value: 'system', label: 'Follow system' },
          ]}
        />
      </Row>
      <Row label="Density" hint="Compact shows more rows; comfortable is easier to scan.">
        <Segmented<AppSettings['density']>
          label="Density"
          value={s.density}
          onChange={(density) => void core.updateSettings({ density })}
          options={[
            { value: 'comfortable', label: 'Comfortable' },
            { value: 'compact', label: 'Compact' },
          ]}
        />
      </Row>
      <Row label="Highlight colours" hint="Categories are also shown by shape and label, never by colour alone.">
        <div className="stack">
          {cats.map((c) => (
            <label key={c} className="row">
              <input
                type="color"
                aria-label={`Colour for ${KIND_NAME[c]}`}
                value={s.highlightColors[c]}
                onChange={(e) => void core.updateSettings({ highlightColors: { ...s.highlightColors, [c]: e.target.value } })}
              />
              <CategoryMark category={c} />
            </label>
          ))}
          {cats.some((c) => s.highlightColors[c] !== KIND_COLOURS[c]) && <button type="button" className="btn btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => void core.updateSettings({ highlightColors: KIND_COLOURS })}>Use the original colours</button>}
        </div>
      </Row>
      <Row label="Your own kinds of mark" hint="Beside the six: for example “Method” or “To cite”. A mark keeps its kind when you remove the kind here.">
        <OwnKinds kinds={s.markKinds ?? []} save={(markKinds) => core.updateSettings({ markKinds })} />
      </Row>
      <Row label="Pass 1 suggestions" hint="How many papers to suggest for a first pass.">
        <div className="grid-3">
          <Field label="Most relevant" htmlFor="p1-top">
            <input id="p1-top" type="number" min={1} max={20} className="input" value={s.pass1Defaults.topFew} onChange={(e) => void core.updateSettings({ pass1Defaults: { ...s.pass1Defaults, topFew: clamp(e.target.valueAsNumber, 1, 20) } })} />
          </Field>
          <Field label="Random below the cut" htmlFor="p1-rand">
            <input id="p1-rand" type="number" min={0} max={10} className="input" value={s.pass1Defaults.randomBelowCut} onChange={(e) => void core.updateSettings({ pass1Defaults: { ...s.pass1Defaults, randomBelowCut: clamp(e.target.valueAsNumber, 0, 10) } })} />
          </Field>
          <Field label="Outside interests" htmlFor="p1-out">
            <input id="p1-out" type="number" min={0} max={10} className="input" value={s.pass1Defaults.outsideInterests} onChange={(e) => void core.updateSettings({ pass1Defaults: { ...s.pass1Defaults, outsideInterests: clamp(e.target.valueAsNumber, 0, 10) } })} />
          </Field>
        </div>
      </Row>
    </section>
  );
}

function clamp(n: number, lo: number, hi: number): number {
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : lo;
}

function AiSettings() {
  const nav = useNav();
  const snap = useSnap();
  const core = useCore();
  const remote = isRemote(core) ? core : null;
  const s = snap.settings;
  const projects = snap.projects;
  return (
    <section aria-labelledby="set-ai">
      <h2 id="set-ai">AI and privacy</h2>
      <p className="lead">AI is optional. With AI off, reading, annotation, search, graphs, sync and export work in full. A project’s policy can only narrow what you choose here.</p>
      <Row label="Use AI" hint="Turns all AI features on or off on this computer.">
        <label className="check">
          <input type="checkbox" checked={s.aiEnabled} onChange={(e) => void core.updateSettings({ aiEnabled: e.target.checked })} /> AI features enabled
        </label>
      </Row>
      <Row label="Where content may go" hint="Your personal limit. The stricter of this and the project policy applies.">
        <div className="stack" role="radiogroup" aria-label="AI privacy mode">
          {(Object.keys(AI_MODE_LABEL) as AiPrivacyMode[]).map((m) => (
            <label key={m} className="check">
              <input type="radio" name="ai-mode" checked={s.aiMode === m} disabled={!s.aiEnabled} onChange={() => void core.updateSettings({ aiMode: m })} />
              <span>
                <strong>{AI_MODE_LABEL[m].label}</strong> <span className="muted small">· {AI_MODE_LABEL[m].detail}</span>
              </span>
            </label>
          ))}
        </div>
      </Row>
      <Row label="Model provider" hint={remote ? 'ResearchBase brings no model and no account. Any server with the OpenAI-compatible chat API can be used.' : 'Behind a replaceable interface. The prototype has no real model and never sends anything.'}>
        {remote ? <AiProvider core={remote} /> : <div className="stack">
          <select
            className="select"
            aria-label="Model provider"
            value={s.aiProvider.kind}
            disabled={!s.aiEnabled}
            onChange={(e) => {
              const kind = e.target.value as AppSettings['aiProvider']['kind'];
              const label = { none: 'None', local: 'Local model (simulated)', lab: 'Group model server (simulated)', cloud: 'Cloud provider (simulated)' }[kind];
              void core.updateSettings({ aiProvider: { kind, label, endpoint: kind === 'local' ? 'http://127.0.0.1 (example)' : '' } });
            }}
          >
            <option value="none">None</option>
            <option value="local">Local model on this computer</option>
            <option value="lab">Group model server</option>
            <option value="cloud">Cloud provider</option>
          </select>
          <p className="small muted" style={{ margin: 0 }}>
            Simulated answers are produced by fixed rules and are labelled as such. No credentials are requested here; a real provider would keep its key in the operating system’s credential store.
          </p>
        </div>}
      </Row>
      <Row label="AI applications on this computer" hint="AI applications on this computer, such as Claude Desktop, can read what you share with them. They ask ResearchBase, never the other way round.">
        <p className="small" style={{ margin: 0 }}>In <button type="button" className="link-btn" onClick={() => nav.goArea('settings', { section: 'ai-apps' })}>Settings › AI applications</button>: what is shared, the connection and its test, and the setup of each application.</p>
      </Row>
      {remote && <Row label="Instructions to the model" hint="What is asked of it, the questions of Pass 2 and the highlight categories. The authors of the method do not claim that theirs are the best; change what you like."><AiMethod core={remote} /></Row>}
      <SectionTitle>Project policies</SectionTitle>
      <table className="table" aria-label="Project AI policies">
        <thead>
          <tr>
            <th>Project</th>
            <th>Policy</th>
            <th>In force for you</th>
          </tr>
        </thead>
        <tbody>
          {projects.map((p) => {
            const order: AiPrivacyMode[] = ['disabled', 'local-only', 'lab-only', 'cloud-confirm', 'cloud-allowed'];
            const mine = s.aiEnabled ? s.aiMode : 'disabled';
            const eff = order[Math.min(order.indexOf(mine), order.indexOf(p.aiPolicy))]!;
            return (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{AI_MODE_LABEL[p.aiPolicy].label}</td>
                <td>
                  <Pill tone={eff === 'disabled' ? 'muted' : 'ai'}>{AI_MODE_LABEL[eff].label}</Pill>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

const CAPS: { label: string; roles: Role[] }[] = [
  { label: 'Read papers and shared notes in visible projects', roles: ['owner', 'admin', 'researcher', 'contributor', 'viewer'] },
  { label: 'Comment and take part in discussions', roles: ['owner', 'admin', 'researcher', 'contributor'] },
  { label: 'Add papers, notes and wiki pages', roles: ['owner', 'admin', 'researcher', 'contributor'] },
  { label: 'Share PDF files (with a rights basis)', roles: ['owner', 'admin', 'researcher'] },
  { label: 'Create projects and organise folders', roles: ['owner', 'admin', 'researcher'] },
  { label: 'Invite and remove members, revoke devices', roles: ['owner', 'admin'] },
  { label: 'Change project visibility and AI policy', roles: ['owner', 'admin'] },
  { label: 'Make someone an owner, change an owner’s role, remove an owner', roles: ['owner'] },
];
const ROLES: Role[] = ['owner', 'admin', 'researcher', 'contributor', 'viewer'];

function Members() {
  const snap = useSnap();
  const core = useCore();
  const group = snap.workspaces.find((w) => w.kind === 'group');
  const admin = snap.me.role === 'owner' || snap.me.role === 'admin';
  const [invite, setInvite] = useState(false);
  const [removeId, setRemoveId] = useState<Id | null>(null);
  const groupProjects = snap.projects.filter((p) => p.workspaceId === group?.id);
  const [overrideProject, setOverrideProject] = useState(groupProjects[0]?.id ?? '');
  const proj = groupProjects.find((p) => p.id === overrideProject);

  if (!group) {
    return (
      <section aria-labelledby="set-members">
        <h2 id="set-members">Members and permissions</h2>
        <p className="lead">You are working locally. Your personal workspace has one member: you. Join or create a group to collaborate.</p>
        {snap.sync.locked.message && <p className="callout callout-danger">{snap.sync.locked.message}</p>}
      </section>
    );
  }

  return (
    <section aria-labelledby="set-members">
      <h2 id="set-members">Members and permissions</h2>
      <p className="lead">
        {group.name}. Access is denied unless a role grants it, and every change is checked again by the group server. You are {ROLE_LABEL[snap.me.role].toLowerCase()}
        {admin ? '.' : '; only owners and admins can change members.'}
      </p>
      <SectionTitle
        actions={
          admin && (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setInvite(true)}>
              Invite member
            </button>
          )
        }
      >
        Members ({snap.members.filter((m) => m.status !== 'removed').length})
      </SectionTitle>
      <table className="table" aria-label="Members">
        <thead>
          <tr>
            <th>Member</th>
            <th>Role</th>
            <th>Devices</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {snap.members
            .filter((m) => m.status !== 'removed')
            .map((m) => (
              <tr key={m.id}>
                <td>
                  <span className="row">
                    <Avatar initials={m.initials} title={m.name} />
                    {memberName(snap, m.id)}
                    {m.status === 'invited' && <Pill tone="warn">invited</Pill>}
                  </span>
                </td>
                <td>
                  {admin && m.id !== snap.me.id && m.role !== 'owner' ? (
                    <select className="select" aria-label={`Role of ${m.name}`} value={m.role} onChange={(e) => void core.setMemberRole(m.id, e.target.value as Role)}>
                      {ROLES.filter((r) => r !== 'owner' && (snap.me.role === 'owner' || r !== 'admin')).map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    ROLE_LABEL[m.role]
                  )}
                </td>
                <td>
                  {m.devices.length} ({m.devices.filter((d) => d.state === 'active').length} active)
                </td>
                <td style={{ textAlign: 'right' }}>
                  {admin && m.id !== snap.me.id && m.role !== 'owner' && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setRemoveId(m.id)}>
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            ))}
        </tbody>
      </table>

      {admin && (
        <>
          <SectionTitle>Pending invitations</SectionTitle>
          {snap.invitations.filter((i) => i.state === 'pending').length === 0 ? (
            <p className="muted small">None.</p>
          ) : (
            <table className="table" aria-label="Pending invitations">
              <tbody>
                {snap.invitations
                  .filter((i) => i.state === 'pending')
                  .map((i) => (
                    <tr key={i.id}>
                      <td>{i.intendedEmail}</td>
                      <td>{ROLE_LABEL[i.role]}</td>
                      <td>expires {relTime(i.expiresAt)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => void core.revokeInvitation(i.id)}>
                          Revoke
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </>
      )}

      <SectionTitle>What each role can do</SectionTitle>
      <table className="table" aria-label="Role permissions">
        <thead>
          <tr>
            <th>Action</th>
            {ROLES.map((r) => (
              <th key={r}>{ROLE_LABEL[r]}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {CAPS.map((c) => (
            <tr key={c.label}>
              <td>{c.label}</td>
              {ROLES.map((r) => (
                <td key={r} aria-label={c.roles.includes(r) ? 'allowed' : 'not allowed'}>
                  {c.roles.includes(r) ? '✓' : '—'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">A project can narrow who sees it (selected members) and can set a different role for a member within that project. External viewers see only what is shared with them.</p>

      {groupProjects.length > 0 && (
        <>
          <SectionTitle>Project access</SectionTitle>
          <div className="row" style={{ marginBottom: 8 }}>
            <select className="select" aria-label="Project" value={overrideProject} onChange={(e) => setOverrideProject(e.target.value)}>
              {groupProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {proj && (
              <span className="small muted">
                Visible to: {proj.visibility === 'selected' ? `selected members (${proj.selectedMemberIds.map((id) => memberName(snap, id)).join(', ')})` : proj.visibility === 'group' ? 'all group members' : 'the owner only'}
                {proj.onlineOnly && ' · online-only'}
              </span>
            )}
          </div>
          {proj && (
            <table className="table" aria-label="Project role overrides">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Workspace role</th>
                  <th>Role in this project</th>
                </tr>
              </thead>
              <tbody>
                {snap.members
                  .filter((m) => m.status === 'active')
                  .map((m) => (
                    <tr key={m.id}>
                      <td>{memberName(snap, m.id)}</td>
                      <td>{ROLE_LABEL[m.role]}</td>
                      <td>
                        {admin && m.role !== 'owner' ? (
                          <select className="select" aria-label={`Project role of ${m.name}`} value={proj.roleOverrides[m.id] ?? ''} onChange={(e) => void core.setProjectOverride(proj.id, m.id, (e.target.value || null) as Role | null)}>
                            <option value="">Same as workspace</option>
                            {ROLES.filter((r) => r !== 'owner').map((r) => (
                              <option key={r} value={r}>
                                {ROLE_LABEL[r]}
                              </option>
                            ))}
                          </select>
                        ) : (
                          (proj.roleOverrides[m.id] && ROLE_LABEL[proj.roleOverrides[m.id]!]) ?? 'Same as workspace'
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {admin && (
        <>
          <SectionTitle>Audit log</SectionTitle>
          {snap.audit.length === 0 ? (
            <p className="muted small">No entries.</p>
          ) : (
            <table className="table" aria-label="Audit log">
              <tbody>
                {[...snap.audit]
                  .reverse()
                  .slice(0, 20)
                  .map((a) => (
                    <tr key={a.id}>
                      <td>{relTime(a.at)}</td>
                      <td>{memberName(snap, a.actorId)}</td>
                      <td>{a.action}</td>
                      <td className="small muted">{a.detail}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {invite && <InviteDialog onClose={() => setInvite(false)} projects={groupProjects} />}
      {removeId && (
        <Dialog
          title={`Remove ${memberName(snap, removeId)}?`}
          size="sm"
          onClose={() => setRemoveId(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setRemoveId(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  void core.removeMember(removeId);
                  setRemoveId(null);
                }}
              >
                Remove member
              </button>
            </>
          }
        >
          <p>The group server refuses them at once. Their devices lock shared content at their next contact; their own unsent text is quarantined for them to export. Copies they already exported cannot be recalled.</p>
        </Dialog>
      )}
    </section>
  );
}

function InviteDialog({ onClose, projects }: { onClose: () => void; projects: { id: Id; name: string }[] }) {
  const snap = useSnap();
  const core = useCore();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('researcher');
  const [projectIds, setProjectIds] = useState<Id[]>([]);
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  return (
    <Dialog
      title="Invite a member"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <WhyNot when={!valid} id="why-settings-615">{'Type an email address like name@example.org first.'}</WhyNot>
          <button
            type="button"
            className="btn btn-primary"
            aria-describedby={(!valid) ? 'why-settings-615' : undefined} disabled={!valid}
            onClick={() => {
              void core.inviteMember({ email: email.trim(), role, projectIds });
              onClose();
            }}
          >
            Create invitation
          </button>
        </>
      }
    >
      <Field label="E-mail of the person" htmlFor="inv-email" hint="The invitation works only for this identity, once, for 7 days. The prototype sends nothing.">
        <input id="inv-email" className="input" type="email" data-autofocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.org" />
      </Field>
      <Field label="Role" htmlFor="inv-role">
        <select id="inv-role" className="select" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.filter((r) => r !== 'owner' && (snap.me.role === 'owner' || r !== 'admin')).map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
      </Field>
      <fieldset className="field">
        <legend>Projects (optional)</legend>
        {projects.map((p) => (
          <label key={p.id} className="check">
            <input type="checkbox" checked={projectIds.includes(p.id)} onChange={(e) => setProjectIds((ids) => (e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id)))} /> {p.name}
          </label>
        ))}
      </fieldset>
    </Dialog>
  );
}

function Devices() {
  const snap = useSnap();
  const core = useCore();
  const admin = snap.me.role === 'owner' || snap.me.role === 'admin';
  const [revoke, setRevoke] = useState<{ memberId: Id; deviceId: Id; label: string } | null>(null);
  const people = admin ? snap.members.filter((m) => m.status !== 'removed') : snap.members.filter((m) => m.id === snap.me.id);
  return (
    <section aria-labelledby="set-devices">
      <h2 id="set-devices">Devices</h2>
      <p className="lead">This computer: {snap.device.label}. Each device has its own sign-in session (system-browser sign-in in the desktop app; simulated here). Revoking a device stops it from synchronizing; it locks shared content at its next contact.</p>
      <table className="table" aria-label="Devices">
        <thead>
          <tr>
            <th>Member</th>
            <th>Device</th>
            <th>State</th>
            <th>Last seen</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {people.flatMap((m) =>
            m.devices.map((d) => (
              <tr key={d.id}>
                <td>{memberName(snap, m.id)}</td>
                <td>
                  {d.label}
                  {d.id === snap.device.id && ' (this computer)'}
                </td>
                <td>
                  <Pill tone={d.state === 'active' ? 'ok' : d.state === 'lost' ? 'warn' : 'muted'}>{d.state === 'lost' ? 'reported lost' : d.state}</Pill>
                </td>
                <td>{relTime(d.lastSeen)}</td>
                <td style={{ textAlign: 'right' }}>
                  {d.state !== 'revoked' && d.id !== snap.device.id && (admin || m.id === snap.me.id) && (
                    <button type="button" className="btn btn-sm" onClick={() => setRevoke({ memberId: m.id, deviceId: d.id, label: d.label })}>
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            )),
          )}
        </tbody>
      </table>
      {revoke && (
        <Dialog
          title={`Revoke ${revoke.label}?`}
          size="sm"
          onClose={() => setRevoke(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setRevoke(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  void core.revokeDevice(revoke.memberId, revoke.deviceId);
                  setRevoke(null);
                }}
              >
                Revoke device
              </button>
            </>
          }
        >
          <p>The server refuses this device immediately. If it is offline, copies already on it stay readable there until it connects; they cannot be recalled remotely.</p>
        </Dialog>
      )}
    </section>
  );
}

/**
 * Zotero and Microsoft in the application: Zotero is read on this computer when you import (D-55), with nothing to
 * connect; OneDrive holds copies of one's own backups where the person sets it up. The demonstration keeps its simulated cards (`Integrations`).
 */
function RealIntegrations() {
  const nav = useNav();
  const core = useCore();
  const microsoft = useCapability('microsoft');
  return (
    <section aria-labelledby="set-int">
      <h2 id="set-int">Zotero and Microsoft</h2>
      <p className="lead">Both are optional. ResearchBase works fully without them.</p>
      <Row label="Zotero" hint="Papers with their PDFs, collections, citation keys, tags, notes and annotations, from the Zotero application on this computer.">
        <div className="stack">
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={() => nav.goArea('library', { dialog: 'zotero' })}>
              Import from Zotero…
            </button>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            Nothing to connect: ResearchBase reads Zotero when you import, through Zotero’s local API (turn on “Allow other applications on this computer to communicate with Zotero” in Zotero’s settings). It never writes to Zotero. Before any file is copied you see the folders and allow them. Import the same collections again to bring in what changed.
          </p>
        </div>
      </Row>
      <Row label="OneDrive" hint="Encrypted copies of your own backups, in your own Microsoft account.">
        {microsoft && isRemote(core) ? <OneDrive core={core} /> : <p className="small muted" style={{ margin: 0 }}>This installation cannot reach Microsoft. Not needed for local use.</p>}
      </Row>
    </section>
  );
}

function Integrations() {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const demo = useIsDemo();
  const z = snap.settings.zotero;
  const m = snap.settings.microsoft;
  if (!demo) return <RealIntegrations />;
  return (
    <section aria-labelledby="set-int">
      <h2 id="set-int">Zotero and Microsoft</h2>
      <p className="lead">Both are optional. ResearchBase works fully without them.</p>
      <Row label="Zotero" hint="Import collections, items, notes and attachments.">
        <div className="stack">
          <div className="row">
            <Pill tone={z.connected ? 'ok' : 'muted'}>{z.connected ? 'Connected (simulated)' : 'Not connected'}</Pill>
            {z.lastImport && <span className="small muted">Last import {relTime(z.lastImport)}</span>}
          </div>
          <Segmented<AppSettings['zotero']['mode']>
            label="Zotero mode"
            value={z.mode}
            onChange={(mode) => void core.updateSettings({ zotero: { ...z, mode } })}
            options={[
              { value: 'one-time', label: 'One-time import' },
              { value: 'linked', label: 'Keep linked (read-only)' },
            ]}
          />
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={() => nav.goArea('library', { dialog: 'zotero' })}>
              Import from Zotero…
            </button>
            {z.connected && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void core.updateSettings({ zotero: { ...z, connected: false } })}>
                Disconnect
              </button>
            )}
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            ResearchBase never writes to your Zotero library. Linked mode re-reads it and shows what changed.
          </p>
        </div>
      </Row>
      <Row label="Microsoft account" hint="Optional OneDrive backup of your personal workspace.">
        <div className="stack">
          <div className="row">
            <Pill tone={m.connected ? 'ok' : 'muted'} icon={<Cloud size={11} aria-hidden />}>
              {m.connected ? 'Signed in (simulated)' : 'Not connected'}
            </Pill>
            {m.lastError && <span className="small" style={{ color: 'var(--danger)' }}>{m.lastError}</span>}
          </div>
          <div className="row">
            <button type="button" className="btn btn-sm" onClick={() => void core.updateSettings({ microsoft: { ...m, connected: !m.connected, lastError: null } })}>
              {m.connected ? 'Disconnect' : 'Connect (simulated)'}
            </button>
            <label className="check">
              <input type="checkbox" disabled={!m.connected} checked={m.onedriveBackup} onChange={(e) => void core.updateSettings({ microsoft: { ...m, onedriveBackup: e.target.checked } })} /> Back up to OneDrive
            </label>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            Only encrypted backup files go to OneDrive, never the live database. Group sharing does not use Microsoft.
          </p>
        </div>
      </Row>
    </section>
  );
}

const PROVIDERS: { id: keyof AppSettings['discoveryProviders']; label: string; detail: string }[] = [
  { id: 'openalex', label: 'OpenAlex', detail: 'Works, citations and references' },
  { id: 'crossref', label: 'Crossref', detail: 'DOI metadata' },
  { id: 'arxiv', label: 'arXiv', detail: 'Preprints' },
  { id: 'unpaywall', label: 'Unpaywall', detail: 'Legal open-access copies' },
  { id: 'semanticscholar', label: 'Semantic Scholar', detail: 'Citations and recommendations' },
  { id: 'dblp', label: 'dblp', detail: 'Computer science bibliography' },
];

/** D-54: looking up a DOI or arXiv identifier sends only that identifier, only when the user asks. */
function IdentifierLookupSetting() {
  const snap = useSnap();
  const core = useCore();
  return (
    <section aria-labelledby="set-lookup">
      <h2 id="set-lookup">Identifier lookup</h2>
      <p className="lead">Library › Import › Add by DOI or arXiv ID can fetch a paper’s details: a DOI from Crossref (api.crossref.org; a DOI that Crossref does not know is asked of doi.org, which says only whether it is registered elsewhere; one it does not know is either new or mistyped), an arXiv identifier from arXiv (export.arxiv.org). Only the identifier is sent; nothing else from your library goes with it. Papers can also be looked up by title: you see the list first and tick what may go.</p>
      <Row label="Look up identifiers" hint="Off: nothing is sent; add papers from PDFs or bibliography files instead.">
        <label className="check">
          <input type="checkbox" checked={snap.settings.identifierLookup} onChange={(e) => void core.updateSettings({ identifierLookup: e.target.checked })} /> Allow looking up DOIs and arXiv identifiers
        </label>
      </Row>
      <Row label="After an import" hint="Only identifiers, never titles, and never for papers marked as unpublished or under review, or kept back by their project. What is found is offered in the table of details.">
        <label className="check">
          <input type="checkbox" disabled={!snap.settings.identifierLookup} checked={snap.settings.lookupAfterImport === true} onChange={(e) => void core.updateSettings({ lookupAfterImport: e.target.checked })} /> Look up new PDFs by the identifier printed on them
        </label>
      </Row>
    </section>
  );
}

function Discovery() {
  const snap = useSnap();
  const core = useCore();
  const p = snap.settings.discoveryProviders;
  return (
    <section aria-labelledby="set-disc">
      <h2 id="set-disc">Discovery services</h2>
      <p className="lead">External searches send only paper identifiers and titles, never your notes or files. In the prototype all results are synthetic and nothing is contacted.</p>
      {PROVIDERS.map((x) => (
        <Row key={x.id} label={x.label} hint={x.detail}>
          <label className="check">
            <input type="checkbox" checked={p[x.id]} onChange={(e) => void core.updateSettings({ discoveryProviders: { ...p, [x.id]: e.target.checked } })} /> Use {x.label}
          </label>
        </Row>
      ))}
    </section>
  );
}

function sizeText(bytes: number): string {
  return bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function Backup() {
  const snap = useSnap();
  const core = useCore();
  const demo = useIsDemo();
  const b = snap.settings.backup;
  const [list, setList] = useState<BackupListing[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [everything, setEverything] = useState(false);
  const [fetched, setFetched] = useState(0);
  const toFolder = useCapability('backupFolder');
  useEffect(() => {
    let live = true;
    core.listBackups().then(
      (l) => {
        if (!live) return;
        setList(l);
        setChosen((c) => (l.some((x) => x.name === c && !x.problem) ? c : (l.find((x) => !x.problem)?.name ?? '')));
      },
      () => live && setList([]),
    );
    return () => { live = false; };
  }, [core, b.lastBackup, fetched]);
  const pick = list?.find((x) => x.name === chosen && !x.problem) ?? null;
  const when = (x: BackupListing) => (x.createdAt ? new Date(x.createdAt).toLocaleString() : x.name);
  const restore = () => {
    if (!pick) return;
    setError(null);
    core.restoreBackup(pick.name).then(
      () => (demo ? setConfirm(false) : setRestarting(true)),
      (e: Error) => setError(e.message),
    );
  };
  return (
    <section aria-labelledby="set-backup">
      <h2 id="set-backup">Backup and restore</h2>
      <p className="lead">
        {demo
          ? 'A backup is a consistent, encrypted snapshot of your personal workspace, reading state and private notes. The live database file is never copied while open. Shared content is restored from the group server.'
          : 'A backup is a consistent copy of your personal library: the database through SQLite’s backup interface, your PDF files, and a manifest with a SHA-256 hash of each. The live database file is never copied while open. Backups of this version are not encrypted; keep them on a disk you trust.'}
      </p>
      <Row label="Last backup">
        <span>{b.lastBackup ? relTime(b.lastBackup) : 'Never'}</span>
      </Row>
      <Row label="Location">
        <span className="mono small">{b.location}</span>
      </Row>
      <Row label="Encrypted">
        <Pill tone={b.encrypted ? 'ok' : 'warn'} icon={<Shield size={11} aria-hidden />}>
          {b.encrypted ? 'Yes' : 'No'}
        </Pill>
      </Row>
      <Row label="Remind me" hint="Backups are not made by themselves.">
        <select className="select" aria-label="Remind me of a backup" value={snap.settings.backupReminder ?? ''} onChange={(e) => void core.updateSettings({ backupReminder: e.target.value ? Number(e.target.value) : null })}>
          <option value="7">after 7 days without one</option>
          <option value="14">after 14 days without one</option>
          <option value="30">after 30 days without one</option>
          <option value="">never</option>
        </select>
      </Row>
      <div className="row" style={{ margin: '12px 0' }}>
        <button type="button" className="btn btn-primary" onClick={() => void core.runBackup()}>
          Back up now
        </button>
      </div>
      {isRemote(core) && toFolder && (
        <>
          <SectionTitle>Copies in another place</SectionTitle>
          <BackupFolder core={core} onFetched={() => setFetched((n) => n + 1)} />
        </>
      )}
      <SectionTitle>Restore</SectionTitle>
      {list === null ? (
        <p className="muted small">Reading the backups…</p>
      ) : list.length === 0 ? (
        <p className="muted small">No backup yet. Back up now to have one to restore.</p>
      ) : (
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="small">Choose a backup to restore</legend>
          {list.map((x) => (
            <label key={x.name} className="row small" style={{ gap: 8, alignItems: 'baseline', opacity: x.problem ? 0.7 : 1 }}>
              <input type="radio" name="backup-choice" value={x.name} checked={chosen === x.name} disabled={!!x.problem} onChange={() => setChosen(x.name)} />
              <span>
                {when(x)}
                {x.problem
                  ? ` · cannot be restored: ${x.problem}`
                  : ` · ${x.files} PDF file${x.files === 1 ? '' : 's'}, ${sizeText(x.bytes)}${x.application ? ` · ResearchBase ${x.application}` : ''}${x.otherLibrary ? ' · another library' : ''}`}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="row" style={{ marginTop: 12 }}>
        <button type="button" className="btn" onClick={() => setConfirm(true)} disabled={!pick}>
          <RotateCcw size={13} aria-hidden /> Restore…
        </button>
      </div>
      {isRemote(core) && (
        <>
          <SectionTitle>Export everything</SectionTitle>
          <p className="muted small">Your whole library in formats other programs read: papers, notes, annotations, pages, ideas and projects. For leaving ResearchBase, or for a readable copy beside your backups.</p>
          <div className="row" style={{ marginTop: 12 }}>
            <button type="button" className="btn" onClick={() => setEverything(true)}>Export everything…</button>
          </div>
          {everything && <ExportEverythingDialog core={core} onClose={() => setEverything(false)} />}
        </>
      )}
      {confirm && pick && (
        <Dialog
          title="Restore this backup?"
          size="sm"
          onClose={() => { if (!restarting) { setConfirm(false); setError(null); } }}
          footer={
            <>
              <button type="button" className="btn" disabled={restarting} onClick={() => { setConfirm(false); setError(null); }}>
                Cancel
              </button>
              <button type="button" className="btn btn-danger" disabled={restarting} onClick={restore}>
                {demo ? 'Restore' : 'Restore and restart'}
              </button>
            </>
          }
        >
          {demo ? (
            <p>Your personal workspace, reading state and private notes are replaced by the backup. The backup is checked before anything is replaced.</p>
          ) : (
            <>
              <p>The library is replaced by the backup of {when(pick)}. ResearchBase restarts its library to do this, and checks every file of the backup before anything is replaced.</p>
              <p>Nothing is deleted: the library open now is kept, unchanged, in the data folder under <span className="mono">replaced</span>. Papers, notes and settings changed since this backup are only in that kept copy.</p>
              {pick.otherLibrary && <p>This backup is of another library than the one open now.</p>}
            </>
          )}
          {restarting && <p role="status">Restoring… ResearchBase opens again in a moment.</p>}
          {error && <p className="small" role="alert">{error}</p>}
        </Dialog>
      )}
    </section>
  );
}

function DemoSettings() {
  const snap = useSnap();
  const core = useCore();
  const [confirm, setConfirm] = useState(false);
  return (
    <section aria-labelledby="set-demo">
      <h2 id="set-demo">Demonstration</h2>
      <p className="lead">All people, papers and servers here are synthetic. Switching persona stands in for another member’s computer: each has its own device cache, outbox and private data.</p>
      <SectionTitle>Persona</SectionTitle>
      <div className="stack">
        {snap.personas.map((p) => (
          <label key={p.id} className="check">
            <input type="radio" name="persona" checked={snap.me.id === p.id} onChange={() => void core.switchPersona(p.id)} />
            <Avatar initials={p.initials} title={p.name} size={20} />
            <span>
              {p.name} <span className="muted small">· {ROLE_LABEL[p.role]}</span>
            </span>
          </label>
        ))}
      </div>
      <SectionTitle>Network</SectionTitle>
      <label className="check">
        <input type="checkbox" checked={snap.sync.online} onChange={(e) => void core.setOnline(e.target.checked)} /> Online (simulated)
      </label>
      <SectionTitle>Reset</SectionTitle>
      <p className="small muted">Returns every persona, the simulated server and all edits to the starting state.</p>
      <button type="button" className="btn btn-danger" onClick={() => setConfirm(true)}>
        Reset demonstration…
      </button>
      {confirm && (
        <Dialog
          title="Reset the demonstration?"
          size="sm"
          onClose={() => setConfirm(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  void core.resetDemo();
                  setConfirm(false);
                }}
              >
                Reset
              </button>
            </>
          }
        >
          <p>All changes made in this demonstration are discarded.</p>
        </Dialog>
      )}
    </section>
  );
}

function Licences({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let shown = true;
    void import('../thirdParty.txt?raw').then((m) => shown && setText(m.default));
    return () => {
      shown = false;
    };
  }, []);
  return (
    <Dialog
      title="Licences"
      size="lg"
      onClose={onClose}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <pre className="licences" tabIndex={0} aria-label="Licence texts">
        {text ?? 'Loading…'}
      </pre>
    </Dialog>
  );
}

/** What left this computer, and what came back (Run 4 W10): services, answers, times and sizes, never content. */
function Diagnostics() {
  const core = useCore();
  const demo = useIsDemo();
  const [lines, setLines] = useState<NetworkLogLine[] | null>(null);
  const [copied, setCopied] = useState('');
  const load = () => { if (isRemote(core)) void core.networkLog().then(setLines, () => setLines([])); else setLines([]); };
  useEffect(load, [core]);
  const about = { version: demo ? '0.0.0-prototype' : __RB_VERSION__, commit: demo ? 'demonstration' : __RB_COMMIT__ };
  return (
    <section aria-labelledby="set-diag">
      <h2 id="set-diag">Diagnostics</h2>
      <p className="lead">The last 200 requests ResearchBase sent to a service, or did not send, since it started: the service, the answer, how long it took, a pause the service asked for, and the sizes. Never what was asked or answered. Nothing here is sent anywhere.</p>
      <div className="row-wrap" style={{ marginBottom: 8 }}>
        <button type="button" className="btn btn-sm" onClick={load}>Refresh</button>
        <button type="button" className="btn btn-sm" disabled={!lines?.length} title={lines?.length ? undefined : 'There is nothing to copy yet.'} onClick={() => void copyText(networkReport(lines ?? [], about)).then((ok) => setCopied(ok ? 'Copied. Paste it into your report of the problem.' : 'Could not copy.'))}>Copy a report</button>
        {copied && <span className="small muted" role="status">{copied}</span>}
      </div>
      {lines === null ? <p className="small muted">Reading…</p> : lines.length === 0 ? (
        <p className="small muted" data-testid="network-log-empty">{demo ? 'The demonstration sends nothing.' : 'Nothing was sent since ResearchBase started.'}</p>
      ) : (
        <div className="table-wrap" style={{ maxHeight: 420 }}>
          <table className="table" aria-label="Network log">
            <thead><tr><th>Time</th><th>Service</th><th>Address</th><th>Result</th><th>Status</th><th>Pause asked</th><th>Took</th><th>Sent / received</th></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td className="small mono">{new Date(l.at).toLocaleTimeString()}</td>
                  <td className="small">{ROUTE_LABEL[l.route] ?? l.route}</td>
                  <td className="small mono">{l.host}</td>
                  <td className="small">{OUTCOME_LABEL[l.outcome]}{l.reason ? `: ${l.reason}` : ''}</td>
                  <td className="small">{l.status ?? '–'}</td>
                  <td className="small">{l.pauseS !== undefined ? pauseWords(l.pauseS) : '–'}</td>
                  <td className="small">{l.ms !== undefined ? `${l.ms.toLocaleString('en')} ms` : '–'}</td>
                  <td className="small">{l.bytesSent.toLocaleString('en')} B / {l.bytesReceived.toLocaleString('en')} B</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function About() {
  const demo = useIsDemo();
  const core = useCore();
  const [licences, setLicences] = useState(false);
  const { example } = useSnap().settings;
  return (
    <section aria-labelledby="set-about">
      <h2 id="set-about">About</h2>
      <p className="lead">ResearchBase is a local-first, open-source research knowledge platform with optional private group collaboration.</p>
      <Row label="Build">{demo ? 'Interactive prototype with simulated data' : 'Application build'}</Row>
      <Row label="Data">Stored on this computer. Group content synchronizes only through your group’s server. No telemetry.</Row>
      <Row label="Version" hint="Name both in a report of a problem."><strong data-testid="about-version">{demo ? '0.0.0-prototype' : __RB_VERSION__}</strong>{!demo && <span className="muted"> · built from {__RB_COMMIT__}</span>}</Row>
      <Row label="Licence">Apache License 2.0: free to use, change and share, with its notice kept. Others’ parts keep their own licences, listed below.</Row>
      <Row label="Guided reading">
        The three-pass reading mode follows S. Keshav, “How to Read a Paper”, and S. Keshav and Yashar Ganjali, “How to Read a Paper Using AI”.
      </Row>
      <Row label="Inspiration">
        Inspired by{' '}
        <a href="https://github.com/HongyuHe/Paperbraid" target="_blank" rel="noreferrer noopener">
          Paperbraid
        </a>{' '}
        and{' '}
        <a href="https://scholaris.study/" target="_blank" rel="noreferrer noopener">
          Scholaris
        </a>
        . No code or assets are copied from either.
      </Row>
      <Row label="Libraries">
        {demo
          ? 'React (MIT), lucide icons (ISC), built with Vite (MIT).'
          : 'Electron (MIT), with Chromium and Node.js under their own open-source licences; SQLite (public domain) through Node.js; PDF.js (Apache 2.0) for PDF pages; React (MIT); lucide icons (ISC); built with Vite (MIT).'}{' '}
        Most fonts are the operating system’s.
        <div>
          <button type="button" className="btn btn-sm" onClick={() => setLicences(true)}>
            Licences
          </button>
        </div>
        {licences && <Licences onClose={() => setLicences(false)} />}
      </Row>
      {!demo && (
        <Row label="Example" hint="A small project with four invented papers, to look around in.">
          {example ? <RemoveExample /> : <AddExample small />}
        </Row>
      )}
      <Row label="First start">
        <button type="button" className="btn btn-sm" onClick={() => void core.updateSettings({ onboarded: false })}>
          Show the first-start screen again
        </button>
      </Row>
    </section>
  );
}
