import { useEffect, useState, type ReactNode } from 'react';
import { codexToml, formFields, mcpServersJson, type AiClientSetup } from '@researchbase/domain/ai/clients';
import { PART_WORDS, type WhyServed } from '@researchbase/domain/ai/grants';
import type { AiGrantView, ReadableView, ServedView, ServingState, ServingTest } from '@researchbase/domain/client';
import type { Id } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { copyText, saveBytes } from '../dialogs/common';
import { SHARE_CONSENT } from '../dialogs/ShareWithAiDialog';
import { useSnap } from '../core';
import { plural } from '../format';

export type AiAppsCore = Pick<RemoteCore, 'servingState' | 'setServing' | 'serveAgain' | 'servedLog' | 'extensionBytes' | 'updateSettings' | 'aiGrants' | 'revokeAiGrant' | 'whyServedFor' | 'readableByAi' | 'testServingNow' | 'aiClientSetup'>;

const SWITCH = 'Share with AI applications on this computer';
const partsWords = (parts: readonly string[]) => parts.map((p) => PART_WORDS[p as keyof typeof PART_WORDS]?.split(' (')[0]?.toLowerCase() ?? p).join(', ');

/**
 * Settings › AI applications (ADR 0051, ADR 0057, REQ-AI-14, REQ-AI-15): the switch, the connection's state, a test
 * through the pipe, the setup for Claude Desktop and for ChatGPT desktop, what is shared and what may be read now, and
 * *Why can't Claude or ChatGPT see my papers?*. Everything here is from the one rule the pipe applies.
 */
export function AiApplications({ core, serving = false }: { core: AiAppsCore | null; serving?: boolean }) {
  const [state, setState] = useState<ServingState | null>(null);
  const [grants, setGrants] = useState<AiGrantView[]>([]);
  const [told, setTold] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<ServingTest | null>(null);
  const [readable, setReadable] = useState<ReadableView[] | null>(null);
  const [log, setLog] = useState<ServedView[] | null>(null);
  const [setup, setSetup] = useState<AiClientSetup | null>(null);
  const [wizard, setWizard] = useState(false);
  const [query, setQuery] = useState('');
  const refresh = async () => {
    if (!core) return;
    const [s, g] = await Promise.all([core.servingState(), core.aiGrants()]);
    setState(s);
    setGrants(g);
  };
  useEffect(() => {
    if (!core) return;
    let live = true;
    Promise.all([core.servingState(), core.aiGrants()]).then(([s, g]) => { if (live) { setState(s); setGrants(g); } }, (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
    // Read again when serving starts or stops elsewhere, as with Stop in the status bar (review R4-M7-14).
  }, [core, serving]);
  const act = async (what: () => Promise<unknown>, said = '') => {
    setBusy(true);
    setProblem('');
    setTold('');
    try {
      await what();
      await refresh();
      if (said) setTold(said);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  if (!core) {
    return (
      <section aria-labelledby="set-ai-apps">
        <h2 id="set-ai-apps">AI applications</h2>
        <label className="check"><input type="checkbox" disabled aria-label={SWITCH} /> <span>{SWITCH}</span></label>
        <p className="small muted">Only in the desktop application. In this demonstration nothing is shared.</p>
      </section>
    );
  }
  const s = state;
  return (
    <section aria-labelledby="set-ai-apps" className="stack" data-testid="ai-applications">
      <h2 id="set-ai-apps">AI applications</h2>
      <p className="small">
        AI applications on this computer that start a local MCP server, such as Claude Desktop with ResearchBase’s extension, can read the papers you share with them, while ResearchBase is open. ChatGPT desktop can too where its settings offer a local (STDIO) MCP server; that was not confirmed when this version was made. Share a paper, several papers, a project or a folder with <strong>Share with AI applications…</strong> on its right-click menu or its actions. ResearchBase signs in nowhere and sends nothing itself.
      </p>
      <p className="small muted">{SHARE_CONSENT}</p>
      <label className="check">
        <input type="checkbox" checked={!!s?.on} disabled={busy || !s?.available} onChange={(e) => void act(async () => { setTest(null); await core.setServing(e.target.checked); }, e.target.checked ? 'Sharing is on.' : 'Sharing is off. Every connection was ended, and what was shared for this session only ended with it.')} />
        <span>{SWITCH}</span>
      </label>
      {s?.refused && <p className="callout callout-warn small" role="note">{s.refused}</p>}
      {s?.grantsProblem && <p className="callout callout-warn small" role="note">{s.grantsProblem}</p>}
      {s && (
        <dl className="small kv" aria-label="Connection">
          <dt>Connection</dt>
          <dd>{!s.on ? 'Off.' : s.listening ? `Waiting for applications${s.connections ? `; ${plural(s.connections, 'connection')} now` : ''}.` : 'Not listening: the pipe could not be opened. Turn sharing off and on again.'}{s.refusedConnections > 0 ? ` ${plural(s.refusedConnections, 'connection')} refused for not holding this run’s token.` : ''}</dd>
          <dt>Last request</dt>
          <dd>{s.lastRequest ? `${s.lastRequest.tool.replace(/_/g, ' ')} at ${new Date(s.lastRequest.at).toLocaleTimeString()}${s.lastRequest.ok ? '' : ', refused'}` : 'None since ResearchBase started.'}</dd>
          <dt>Readable now</dt>
          <dd>{s.modeRefuses ? s.modeRefuses : `${s.servable} of your ${plural(s.papers, 'paper')}; ${plural(s.projects, 'project')} may be named. ${s.papers - s.servable} stay unreadable.`}</dd>
          <dt>Shared</dt>
          <dd>{s.grants ? plural(s.grants, 'grant') : 'Nothing yet.'}</dd>
        </dl>
      )}
      {s?.available && (
        <div className="row-wrap">
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act(async () => setTest(await core.testServingNow()))}>Test connection</button>
          <button type="button" className="btn btn-sm" disabled={busy || !s.on} onClick={() => void act(async () => { setTest(null); await core.serveAgain(); }, 'A new token is in use, and what was shared for this session only ended. A connected application connects again by itself.')}>Serve again with a new token</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act(async () => setReadable(await core.readableByAi()))}>Papers readable now</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void core.servedLog().then(setLog, (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)))}>What was read</button>
          <button type="button" className="btn btn-sm" aria-expanded={wizard} onClick={() => setWizard((w) => !w)}>Why can’t Claude or ChatGPT see my papers?</button>
        </div>
      )}
      {s?.available && (
        <div className="row-wrap">
          <input className="input" style={{ width: 260, maxWidth: '100%', flex: '0 0 auto' }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Words of a paper you shared" aria-label="Words to search for as an application would" />
          <button type="button" className="btn btn-sm" data-why="label" disabled={busy || !query.trim()} onClick={() => void act(async () => setTest(await core.testServingNow(query)))}>{query.trim() ? 'Test search' : 'Type words to test a search'}</button>
        </div>
      )}
      {test && (
        <div className={`callout small ${test.ok ? '' : 'callout-warn'}`} role="status" aria-label="Test connection">
          <strong>{test.ok ? 'The connection works.' : 'The connection does not work yet.'}</strong>
          <ol style={{ margin: '4px 0 0' }}>{test.steps.map((x) => <li key={x.step}>{x.ok ? '✓' : '✗'} {x.step}: {x.said}</li>)}</ol>
          {test.ok && <p style={{ margin: '4px 0 0' }}>This tests ResearchBase’s side, and is not counted as an application’s request. Whether an application is set up is seen in “Last request” after you ask it something.</p>}
        </div>
      )}
      {wizard && s && <WhyNot core={core} state={s} grants={grants} test={test} />}
      {s?.available && (
        <>
          <h3>Set up an application</h3>
          <Setup title="Claude Desktop">
            <ol className="small">
              <li><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act(async () => { const ok = await saveBytes('researchbase.mcpb', [await core.extensionBytes()], 'application/zip'); if (!ok) throw new Error('The extension was not saved. Choose a place to save it.'); }, 'The extension was saved.')}>Save the extension…</button></li>
              <li>Double-click the saved file, or in Claude Desktop open Settings, Extensions, Advanced settings, Install Extension…, and choose it. Claude Desktop runs it with its own Node.js.</li>
              <li>Only if ResearchBase keeps its data in a folder of your choice: give that folder in the extension’s settings.</li>
            </ol>
          </Setup>
          <Setup title="ChatGPT desktop (not confirmed), Codex and other applications with a local server">
            <p className="small">Applications whose settings offer a local (STDIO) MCP server start ResearchBase’s script themselves, with the Node.js of this computer ({setup?.node ?? '18 or later'}; from nodejs.org). ResearchBase writes the script to a fixed place and gives what to paste.</p>
            <p className="small muted">Not tried with a real ChatGPT desktop or Codex when this version was made. Codex documents such servers; for ChatGPT desktop, only descriptions by others were found, and its settings may offer only servers on the internet. Where its settings have no local server, this does not work with it.</p>
            {!setup ? (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act(async () => setSetup(await core.aiClientSetup()))}>Prepare the script</button>
            ) : (
              <div className="stack">
                <p className="small"><strong>ChatGPT desktop</strong>, where its settings offer a local (STDIO) MCP server, with:</p>
                <table className="table small" aria-label="Settings for ChatGPT desktop"><tbody>{formFields(setup).map((f) => <tr key={f.label}><th scope="row">{f.label}</th><td><code>{f.value}</code></td><td><Copy text={f.value} what={f.label} /></td></tr>)}</tbody></table>
                <p className="small"><strong>Codex</strong> (in <code>config.toml</code>) <Copy text={codexToml(setup)} what="the Codex settings" /></p>
                <pre className="small code-block" aria-label="Codex settings">{codexToml(setup)}</pre>
                <details className="small"><summary>For applications that take JSON (<code>mcpServers</code>)</summary><pre className="code-block">{mcpServersJson(setup)}</pre><Copy text={mcpServersJson(setup)} what="the JSON settings" /></details>
                <p className="small muted">The script’s path is one argument{/\s/.test(setup.args[0] ?? '') ? ': it contains a space, so where the form splits arguments at spaces, put it in double quotes' : ''}. Where the application does not find <code>node</code>, give its full path instead (in a terminal: <code>{navigator.platform.startsWith('Win') ? 'where node' : 'which node'}</code>). Where an application’s settings differ from these, follow its own documentation; the command, the script and the folder stay the same.</p>
              </div>
            )}
          </Setup>
        </>
      )}
      <h3>Shared</h3>
      {grants.length === 0 ? <p className="small muted">Nothing is shared. Kept on this computer only, never in a backup: after a restore or on another computer, share again.</p> : (
        <>
          <table className="table small" aria-label="What is shared">
            <thead><tr><th>What</th><th>Parts</th><th>Until</th><th /></tr></thead>
            <tbody>{grants.map((g) => (
              <tr key={g.id}>
                <td>{g.target === 'paper' ? 'Paper' : g.target === 'project' ? 'Project' : 'Folder'}: {g.name ?? <span className="muted">no longer in the library</span>}{g.confirmedFor ? <span className="muted"> (status confirmed: {g.confirmedFor})</span> : null}</td>
                <td>{partsWords(g.parts)}</td>
                <td>{g.until === 'session' ? 'Until sharing stops' : 'Until you revoke it'}</td>
                <td><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void act(() => core.revokeAiGrant(g.id), 'Revoked. It ends at the next request.')} aria-label={`Revoke ${g.name ?? 'this grant'}`}>Revoke</button></td>
              </tr>
            ))}</tbody>
          </table>
          <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void act(() => core.revokeAiGrant(null), 'Everything was revoked.')}>Revoke all</button>
        </>
      )}
      {readable && (
        <>
          <h3>Readable now</h3>
          {readable.length === 0 ? <p className="small muted">No paper may be read now.</p> : <ul className="small" aria-label="Papers readable now" style={{ maxHeight: 240, overflow: 'auto' }}>{readable.map((r) => <li key={r.id}>{r.title || 'Untitled'} <span className="muted">({partsWords(r.parts)})</span></li>)}</ul>}
        </>
      )}
      {log && (
        log.length === 0 ? <p className="small muted">Nothing was read yet.</p> : (
          <table className="table small" aria-label="What was read">
            <thead><tr><th>Day</th><th>What</th><th>Paper</th><th>Times</th><th>Characters</th></tr></thead>
            <tbody>{log.map((r) => <tr key={r.id}><td>{r.day}</td><td>{r.tool.replace(/_/g, ' ')}{r.refused ? ` (refused: ${r.refused})` : ''}</td><td>{r.title ?? (r.workId ? 'a paper no longer here' : '—')}</td><td>{r.calls}</td><td>{r.chars}</td></tr>)}</tbody>
          </table>
        )
      )}
      {told && <p className="small" role="status">{told}</p>}
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
    </section>
  );
}

function Setup({ title, children }: { title: string; children: ReactNode }) {
  return <div className="block"><div className="block-header"><h4 style={{ margin: 0 }}>{title}</h4></div><div className="block-body">{children}</div></div>;
}

function Copy({ text, what }: { text: string; what: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="btn btn-sm" aria-label={`Copy ${what}`} onClick={() => void copyText(text).then(setDone)}>{done ? 'Copied' : 'Copy'}</button>;
}

/**
 * *Why can't Claude or ChatGPT see my papers?* (plan M1.6): the reasons in order, each with what to do; then, for one
 * paper, the one rule line by line. Restricted papers are named here only, never through the pipe.
 */
function WhyNot({ core, state, grants, test }: { core: AiAppsCore; state: ServingState; grants: AiGrantView[]; test: ServingTest | null }) {
  const snap = useSnap();
  const [q, setQ] = useState('');
  const [paper, setPaper] = useState<Id | null>(null);
  const [why, setWhy] = useState<WhyServed | null>(null);
  useEffect(() => { if (paper) void core.whyServedFor(paper).then(setWhy, () => setWhy(null)); else setWhy(null); }, [core, paper, grants]);
  const steps: { ok: boolean; say: string; fix?: string }[] = [
    { ok: state.available, say: state.available ? 'This installation can share.' : state.refused ?? 'Sharing is not offered here.' },
    { ok: state.on, say: state.on ? 'Sharing is on.' : 'Sharing is off.', fix: 'Turn on “Share with AI applications on this computer” above.' },
    { ok: state.listening, say: state.listening ? 'ResearchBase is waiting for applications.' : 'ResearchBase is not listening.', fix: 'Turn sharing off and on again, or use “Serve again”.' },
    // AI before the test: with AI off the test is refused, and the reason is AI, not the pipe (review R5-3-03).
    { ok: !/turned off/.test(state.modeRefuses ?? ''), say: /turned off/.test(state.modeRefuses ?? '') ? 'AI is turned off in ResearchBase.' : 'AI is on.', fix: 'Turn on AI features in Settings › AI and privacy.' },
    { ok: !!test?.ok, say: test ? (test.ok ? 'The test through the pipe passed.' : 'The test through the pipe failed.') : 'The connection was not tested yet.', fix: 'Use “Test connection”.' },
    // ResearchBase's own test is not counted here: only an application's connection or request.
    { ok: !!state.lastRequest || state.connections > 0, say: state.lastRequest || state.connections ? 'An application has connected since ResearchBase started.' : 'No application has connected since ResearchBase started.', fix: 'Set up the application below, restart it, and ask it about your papers. Where ResearchBase keeps its data in a folder of your choice, give that folder to the application. ResearchBase must be open.' },
    { ok: state.servable > 0, say: state.servable > 0 ? `${plural(state.servable, 'paper')} may be read.` : grants.length ? 'Something is shared, but no paper may be read under the rules. Choose one below to see why.' : 'Nothing is shared yet.', fix: grants.length ? undefined : 'Right-click a paper, a project or a folder and choose “Share with AI applications…”.' },
  ];
  const first = steps.findIndex((x) => !x.ok);
  const found = q.trim().length >= 2 ? snap.works.filter((w) => w.work.title.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8) : [];
  return (
    <div className="block" aria-label="Why can’t Claude or ChatGPT see my papers?">
      <div className="block-body stack small">
        <ol>{steps.map((x, i) => <li key={i} aria-current={i === first ? 'step' : undefined}>{x.ok ? '✓' : '✗'} {x.say}{!x.ok && x.fix ? <> <strong>{x.fix}</strong></> : null}</li>)}</ol>
        <label className="stack">
          <span>Why is a given paper readable or not?</span>
          <input className="input" placeholder="Words of its title" value={q} onChange={(e) => { setQ(e.target.value); setPaper(null); }} aria-label="Find a paper by its title" />
        </label>
        {found.length > 0 && !paper && <ul aria-label="Papers found">{found.map((w) => <li key={w.work.id}><button type="button" className="link-btn" onClick={() => setPaper(w.work.id)}>{w.work.title || 'Untitled'}</button></li>)}</ul>}
        {why && (
          <div role="status" aria-label="Why this paper">
            <p style={{ margin: 0 }}><strong>{why.served ? `Readable: ${partsWords(why.parts)}.` : 'Not readable.'}</strong> {why.refusal} {why.action && <em>{why.action}</em>}</p>
            <ul>{why.lines.map((l, i) => <li key={i}>{l.source}: {l.says} — {l.effect === 'allows' ? 'allows' : l.effect === 'refuses' ? 'refuses' : 'allowed by what you shared'}</li>)}</ul>
          </div>
        )}
      </div>
    </div>
  );
}
