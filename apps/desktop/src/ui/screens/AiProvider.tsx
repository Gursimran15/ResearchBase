import { useEffect, useId, useRef, useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { AI_CHECK_STEPS, type AiCheck, type AiCheckStep, type AiMethodState, type AiProviderSettings, type LocalModelServer } from '@researchbase/domain/client';
import { maySend } from '@researchbase/domain/ai/privacy';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { plural } from '../format';
import { notesGoAlong, PLACES, setNotesGoAlong, setUnshown, unshownPlaces, type Place } from '../reader/aiPrefs';

type Kind = AiProviderSettings['kind'];
const KIND: Record<Kind, string> = { none: 'None', local: 'A model on this computer', lab: 'A model server of my institution', cloud: 'A cloud service with a key of my own' };
/** What each choice costs and where the text goes, said before anything is set up. */
const ABOUT: Record<Kind, string> = {
  none: 'Every screen works without a model. Nothing is sent anywhere.',
  local: 'Free to use, apart from your computer’s power. The text stays on this computer, unless the program behind the address passes it on: ResearchBase checks for that. You install the program and its models yourself, for example Ollama or LM Studio.',
  lab: 'Your institution decides who pays and what it keeps. The text goes to its server over https. Ask its IT staff for the address and, if it needs one, a key.',
  cloud: 'The service charges the account of the key for each request, by its length: see its prices. A chat subscription such as ChatGPT Plus or Claude Pro does not pay for use with a key; Anthropic does not allow other programs to use a Claude subscription, and using a ChatGPT plan is not offered yet. Each request with a paper is shown with its length before it is sent, unless you turn that off below, and nothing of a paper is sent by itself. The service’s own rules decide what it keeps. For Claude, enter https://api.anthropic.com/v1 and a key from the Claude Console.',
};
const EXAMPLE: Record<Exclude<Kind, 'none'>, string> = { local: 'http://localhost:11434/v1', lab: 'https://models.example.org/v1', cloud: 'https://api.example.com/v1' };
const PLACE: Record<Place, string> = { local: 'a model on this computer', lab: 'my institution', cloud: 'a cloud service' };
const ROOM = 8_000;
const NO_AGENT: AiProviderSettings = { kind: 'none', label: '', endpoint: '' };

/**
 * Services by name (Run 4 W4): each fills in where it runs and its address. *Another server* leaves both to the person.
 * Signing in with a ChatGPT plan waits for OpenAI's answers (D-97), and is shown so, never offered.
 */
export const SERVICES = [
  { id: 'ollama', name: 'Ollama, on this computer (free)', kind: 'local', endpoint: 'http://localhost:11434/v1', get: { text: 'Download Ollama', href: 'https://ollama.com/download' } },
  { id: 'lmstudio', name: 'LM Studio, on this computer (free)', kind: 'local', endpoint: 'http://localhost:1234/v1', get: { text: 'Download LM Studio', href: 'https://lmstudio.ai/' } },
  { id: 'openai', name: 'OpenAI, with an API key', kind: 'cloud', endpoint: 'https://api.openai.com/v1', get: { text: 'Get a key at platform.openai.com', href: 'https://platform.openai.com/api-keys' } },
  { id: 'claude', name: 'Claude, with an API key', kind: 'cloud', endpoint: 'https://api.anthropic.com/v1', get: { text: 'Get a key at console.anthropic.com', href: 'https://console.anthropic.com/settings/keys' } },
  { id: 'lab', name: 'A model server of my institution', kind: 'lab', endpoint: '' },
  { id: 'other', name: 'Another server with the OpenAI-compatible API', kind: null, endpoint: '' },
] as const satisfies readonly { id: string; name: string; kind: Exclude<Kind, 'none'> | null; endpoint: string; get?: { text: string; href: string } }[];
type ServiceId = (typeof SERVICES)[number]['id'];
const serviceOf = (kind: Kind, endpoint: string): ServiceId => SERVICES.find((x) => x.endpoint && x.endpoint === endpoint.trim().replace(/\/+$/, ''))?.id ?? (kind === 'lab' ? 'lab' : 'other');
const STEP: Record<AiCheckStep, string> = { address: 'The address is allowed', reach: 'The server is reached', key: 'It takes the key', models: 'It lists its models', model: 'It has the model named', answer: 'The model answers' };
const INSTALL = SERVICES.filter((x) => x.kind === 'local'); 

/**
 * The model server a person uses (D-35): any that speaks the OpenAI-compatible chat API. Nothing of a paper is sent
 * from here; the check sends up to three short requests of ResearchBase's own.
 */
/** With `use` the agent for lookups (REQ-GRF-15); none of its own means the model in use. */
export function AiProvider({ core, use }: { core: RemoteCore; use?: 'lookup' }) {
  const { settings: s } = useSnap();
  const p = use ? s.lookupAgent ?? NO_AGENT : s.aiProvider;
  const own = use ? [use] as const : [] as const;
  const [kind, setKind] = useState<Kind>(p.kind);
  const [endpoint, setEndpoint] = useState(p.endpoint);
  const [model, setModel] = useState(p.model ?? '');
  const [room, setRoom] = useState(String(p.room ?? ROOM));
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string; step?: AiCheckStep; notTried?: AiCheckStep[] } | null>(null);
  const [lookSaid, setLookSaid] = useState<{ ok: boolean; text: string } | null>(null);
  // An answer appears where the person is looking: pressed at the window's lower edge, the answer under the button would
  // be out of sight, so it is brought into view, no further than needed (W4; review R4-3-09).
  const lookRef = useRef<HTMLParagraphElement>(null);
  const saidRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (lookSaid) lookRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [lookSaid]);
  useEffect(() => { if (said) saidRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [said]);
  // *Another server* chosen stays chosen whatever the place, until the address names a service of the list (R4-3-11).
  const [other, setOther] = useState(false);
  const derived = serviceOf(kind, endpoint);
  const service: ServiceId = other && (derived === 'lab' || derived === 'other') ? 'other' : derived;
  const [models, setModels] = useState<string[]>([]);
  const [found, setFound] = useState<LocalModelServer[] | null>(null);
  const [places, setPlaces] = useState(unshownPlaces);
  const [notes, setNotes] = useState(notesGoAlong);
  const id = useId();
  const changed = kind !== p.kind || (kind !== 'none' && (endpoint.trim() !== p.endpoint || model.trim() !== (p.model ?? '') || Number(room) !== (p.room ?? ROOM)));
  const tokens = Number(room);
  const roomOk = Number.isInteger(tokens) && tokens >= 2_500 && tokens <= 2_000_000;

  const run = async (what: () => Promise<{ ok: boolean; text: string; step?: AiCheckStep; notTried?: AiCheckStep[] } | null>) => {
    setBusy(true);
    setSaid(null);
    try {
      setSaid(await what());
    } catch (e) {
      setSaid({ ok: false, text: e instanceof Error ? e.message : 'This did not work.' });
    }
    setBusy(false);
  };
  const save = () => run(async () => {
    await core.setAiProvider({ kind, endpoint: kind === 'none' ? '' : endpoint, model: kind === 'none' ? '' : model, room: tokens }, ...own);
    if (kind !== 'none' && key) {
      await core.setAiKey(key, ...own);
      setKey('');
    }
    if (kind === 'none' && use) return s.aiProvider.kind === 'none' ? { ok: true, text: 'No model is set up, so no agent can be asked.' } : look(await core.checkAi(...own));
    return kind === 'none' ? { ok: true, text: 'No model is set up. Nothing can be sent.' } : look(await core.checkAi(...own));
  });
  const look = (r: AiCheck) => {
    if (!r.ok) return { ok: false, text: r.reason, ...(r.step ? { step: r.step } : {}), ...(r.notTried?.length ? { notTried: r.notTried } : {}) };
    setModels(r.models);
    const has = plural(r.models.length, 'model');
    if (r.answers === null) return { ok: true, text: `The server answers and offers ${has}. Choose one and save again.` };
    if (!r.answers) return { ok: false, text: `The server answers, but this model did not keep to the form it was asked for. Its answers may not be usable; try another of its ${has}.` };
    if (use) return { ok: true, text: `The agent answers. ${r.searches ? 'Asked for the title of one of the newest papers on arXiv, it gave the right one: it can look things up.' : r.searches === false ? 'Asked for the title of one of the newest papers on arXiv, it did not give it: it answers from memory. You can still ask it; what it names is looked up in any case.' : 'Whether it can look things up could not be found out: arXiv did not answer or is switched off.'}` };
    return { ok: true, text: `The model answers.${r.place === 'cloud' && kind === 'local' ? ' It runs in a cloud behind the program on this computer, so the rules for cloud services apply.' : r.place === 'cloud' && kind === 'lab' ? ' It is a cloud service, so the rules for cloud services apply, whatever kind was chosen.' : ''} ${r.pictures ? 'It recognises pictures, so you can also ask about a marked part of a page.' : r.pictures === false ? 'It did not recognise a picture, so only text can be sent to it.' : 'Whether it recognises pictures could not be found out.'}` };
  };

  // Its answer stands beside the button, where it is seen (Run 4 W4).
  const lookHere = async () => {
    setBusy(true);
    setLookSaid(null);
    try {
      const servers = await core.findLocalModels();
      setFound(servers);
      const up = servers.filter((x) => x.models);
      setLookSaid(up.length ? { ok: true, text: up.map((x) => `${x.name} answers and offers ${plural(x.models!.length, 'model')}.`).join(' ') } : { ok: false, text: 'Neither Ollama nor LM Studio answers on this computer. Install and start one of them, then look again; or enter the address of another program under Address.' });
    } catch (e) {
      setLookSaid({ ok: false, text: e instanceof Error ? e.message : 'This did not work.' });
    }
    setBusy(false);
  };
  const choose = (id: ServiceId) => {
    const x = SERVICES.find((y) => y.id === id)!;
    setOther(id === 'other');
    if (x.kind) setKind(x.kind);
    setEndpoint(x.endpoint);
    setModels([]);
    setSaid(null);
  };
  const go = kind === 'none' ? 'yes' : maySend(s.aiEnabled ? s.aiMode : 'disabled', kind);
  const take = (server: LocalModelServer, m: string) => { setEndpoint(server.endpoint); setModel(m); setModels(server.models ?? []); };

  return (
    <form className="stack" aria-label={use ? 'Lookup agent' : 'Model provider'} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="field">
        <label htmlFor={`${id}-kind`}>{use ? 'Which agent' : 'Where the model runs'}</label>
        <select id={`${id}-kind`} className="select" value={kind} disabled={!s.aiEnabled || busy} onChange={(e) => setKind(e.target.value as Kind)}>
          {(Object.keys(KIND) as Kind[]).map((k) => <option key={k} value={k}>{use && k === 'none' ? 'The model set up under AI and privacy' : KIND[k]}</option>)}
        </select>
        <span className="field-hint">{use && kind === 'none' ? 'The agent is then the model set up under AI and privacy.' : ABOUT[kind]}</span>
      </div>
      {kind !== 'none' && (
        <div className="field">
          <label htmlFor={`${id}-service`}>Which service</label>
          <select id={`${id}-service`} className="select" value={service} disabled={!s.aiEnabled || busy} onChange={(e) => choose(e.target.value as ServiceId)}>
            {SERVICES.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            <option value="chatgpt" disabled>ChatGPT, signing in with my plan (not offered yet)</option>
          </select>
          <span className="field-hint">
            {(() => { const x = SERVICES.find((y) => y.id === service); return x && 'get' in x ? <><a href={x.get.href} rel="noreferrer">{x.get.text}</a>. </> : null; })()}
            Signing in with a ChatGPT plan waits for OpenAI to say what happens to the text sent and which plans may use it; meanwhile use an OpenAI key or a model on this computer.
          </span>
        </div>
      )}
      {go === 'no' && s.aiEnabled && (
        <p className="callout callout-warn small" role="note">
          Where content may go is set to {s.aiMode === 'local-only' ? '“This computer only”' : s.aiMode === 'lab-only' ? '“This computer and my institution”' : '“Nowhere”'}, so nothing would be sent to {kind === 'cloud' ? 'a cloud service' : 'your institution’s server'}. Choose a model on this computer, or change where content may go{kind === 'cloud' ? ' to ask each time' : ''}.{' '}
          <button type="button" className="btn btn-sm" onClick={() => void core.updateSettings({ aiMode: kind === 'cloud' ? 'cloud-confirm' : 'lab-only' })}>{kind === 'cloud' ? 'Let it go to a cloud, asking each time' : 'Let it go to my institution'}</button>
        </p>
      )}
      {kind === 'local' && (
        <div className="stack" style={{ gap: 6 }}>
          {/* Wraps at the narrowest window, so nothing is pushed out sideways (review R4-3-09). */}
          <div className="row-wrap">
            <button type="button" className="btn btn-sm" disabled={!s.aiEnabled || busy} onClick={() => void lookHere()}>Look for a model on this computer</button>
            <span className="small muted">Asks Ollama and LM Studio at their usual addresses which models they have. Nothing else is sent.</span>
          </div>
          {lookSaid && (
            <p ref={lookRef} className={`callout small ${lookSaid.ok ? '' : 'callout-warn'}`} role="status" data-testid="look-said">
              {/* One piece of text, so the callout does not set the links beside it as columns of their own. */}
              <span>
                {lookSaid.text}
                {!lookSaid.ok && <> {INSTALL.map((x, i) => <span key={x.id}>{i > 0 && ' · '}<a href={x.get.href} rel="noreferrer">{x.get.text}</a></span>)}</>}
              </span>
            </p>
          )}
          {found?.filter((x) => x.models?.length).map((x) => (
            <div key={x.name} className="row" role="group" aria-label={`Models of ${x.name}`}>
              <span className="small">{x.name}:</span>
              {x.models!.slice(0, 12).map((m) => (
                <button key={m} type="button" className={`btn btn-sm${endpoint === x.endpoint && model === m ? ' is-active' : ''}`} aria-pressed={endpoint === x.endpoint && model === m} onClick={() => take(x, m)}>{m}</button>
              ))}
              {x.models!.length > 12 && <span className="small muted">and {x.models!.length - 12} more in the list under Model</span>}
            </div>
          ))}
          {found?.some((x) => x.models && !x.models.length) && <p className="small muted">{found.filter((x) => x.models && !x.models.length).map((x) => `${x.name} answers but has no model yet: download one in ${x.name} first.`).join(' ')}</p>}
        </div>
      )}
      {kind !== 'none' && (
        <>
          <div className="field">
            <label htmlFor={`${id}-at`}>Address</label>
            <input id={`${id}-at`} className="input" value={endpoint} placeholder={EXAMPLE[kind]} disabled={!s.aiEnabled || busy} spellCheck={false} onChange={(e) => setEndpoint(e.target.value)} />
            <span className="field-hint">{kind === 'local' ? 'Ollama: http://localhost:11434/v1. LM Studio: http://localhost:1234/v1. ResearchBase does not install a model.' : 'The address the service gives for its OpenAI-compatible API, often ending in /v1.'}</span>
          </div>
          <div className="field">
            <label htmlFor={`${id}-model`}>Model</label>
            <input id={`${id}-model`} className="input" list={`${id}-models`} value={model} disabled={!s.aiEnabled || busy} spellCheck={false} onChange={(e) => setModel(e.target.value)} />
            <datalist id={`${id}-models`}>{models.map((m) => <option key={m} value={m} />)}</datalist>
            {models.length > 0 && (
              <select className="select" aria-label="Models the server offers" value={models.includes(model) ? model : ''} disabled={!s.aiEnabled || busy} onChange={(e) => setModel(e.target.value)}>
                <option value="" disabled>Choose one of its {plural(models.length, 'model')}</option>
                {models.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            )}
            <span className="field-hint">Leave it empty and save to see which models the server offers.</span>
          </div>
          <div className="field">
            <label htmlFor={`${id}-room`}>How much text the model takes (tokens)</label>
            <input id={`${id}-room`} className="input" type="number" min={2500} max={2000000} value={room} disabled={!s.aiEnabled || busy} onChange={(e) => setRoom(e.target.value)} />
            <span className="field-hint">Its context length. Many programs on one’s own computer start with a small one and cut longer texts without saying so; set the same number there.</span>
          </div>
          <div className="field">
            <label htmlFor={`${id}-key`}>Key</label>
            <div className="row">
              <input id={`${id}-key`} className="input grow" type="password" autoComplete="off" value={key} placeholder={p.keyKept ? 'One is kept' : 'Only if the server asks for one'} disabled={!s.aiEnabled || busy} onChange={(e) => setKey(e.target.value)} />
              {p.keyKept && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void run(async () => { await core.setAiKey(null, ...own); return { ok: true, text: 'The key was removed from this computer.' }; })}>Remove the key</button>}
            </div>
            <span className="field-hint">Kept by your operating system’s protection for this server only, or where there is none only until ResearchBase closes; never in backups or exports. A chat subscription usually does not include use through a key: what a request costs is between you and the service.</span>
          </div>
        </>
      )}
      <div className="row">
        <WhyNot when={!busy && (!s.aiEnabled || (kind !== 'none' && (!endpoint.trim() || !roomOk)))} id="why-aiprovider-147">{!s.aiEnabled ? 'AI is off. Tick AI features enabled above, then choose where content may go.' : !endpoint.trim() ? 'Type the server address first.' : 'The context size must be a whole number from 2,500 to 2,000,000.'}</WhyNot>
        <button type="submit" className="btn btn-primary btn-sm" aria-describedby={(!busy && (!s.aiEnabled || (kind !== 'none' && (!endpoint.trim() || !roomOk)))) ? 'why-aiprovider-147' : undefined} disabled={!s.aiEnabled || busy || (kind !== 'none' && (!endpoint.trim() || !roomOk))}>{busy ? 'Asking the server…' : kind === 'none' && !use ? 'Save' : 'Save and check'}</button>
        {changed && !busy && <span className="small muted">Not saved yet.</span>}
      </div>
      {kind === 'cloud' && <p className="field-hint">The check sends up to three short requests of ResearchBase’s own, never a paper; the service may charge for them.</p>}
      {said && (
        <div ref={saidRef} className={`callout small ${said.ok ? '' : 'callout-warn'}`} role="status">
          {said.step && (
            <ol aria-label="Steps of the check" style={{ margin: '0 0 6px', paddingLeft: 18 }}>
              {AI_CHECK_STEPS.slice(0, AI_CHECK_STEPS.indexOf(said.step) + 1).map((x) => (
                <li key={x} data-step={x} data-passed={x !== said.step && !said.notTried?.includes(x)}>{x === said.step ? <strong>✗ {STEP[x]}: no</strong> : said.notTried?.includes(x) ? <>– {STEP[x]}: not tried, nothing was sent</> : <>✓ {STEP[x]}</>}</li>
              ))}
            </ol>
          )}
          {said.text}
        </div>
      )}
      {!use && <><fieldset className="stack" style={{ gap: 4 }}>
        <legend className="small">Show each request before it is sent</legend>
        {PLACES.map((x) => (
          <label key={x} className="check small">
            <input type="checkbox" checked={!places.includes(x)} disabled={!s.aiEnabled} onChange={(e) => { setUnshown(x, !e.target.checked); setPlaces(unshownPlaces()); }} /> to {PLACE[x]}
          </label>
        ))}
        <span className="field-hint">Where a rule asks for your confirmation, a request is shown in any case.</span>
      </fieldset>
      <label className="check small">
        <input type="checkbox" checked={notes} disabled={!s.aiEnabled} onChange={(e) => { setNotesGoAlong(e.target.checked); setNotes(e.target.checked); }} /> What I wrote about related papers goes along to a model on this computer
      </label>
      <span className="field-hint">To any other place it goes only when you tick it for that request.</span></>}
    </form>
  );
}

/** The instructions to the model: the built-in ones, or the person's own file (READ-PRIN-05). */
export function AiMethod({ core }: { core: Pick<RemoteCore, 'aiMethod' | 'aiMethodCopy'> }) {
  const [state, setState] = useState<AiMethodState | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    core.aiMethod().then((s) => { if (live) setState(s); }, () => undefined);
    return () => { live = false; };
  }, [core]);
  const load = (what: () => Promise<AiMethodState>) => what().then((s) => { setState(s); setProblem(''); }, (e: unknown) => setProblem(e instanceof Error ? e.message : 'This did not work.'));
  if (!state) return null;
  const broken = !state.own && state.problems.length > 0;
  return (
    <div className="stack">
      <p className="small">{state.own ? 'Your own file is in use:' : broken ? 'Your file cannot be used, so the built-in instructions are:' : 'The built-in instructions are in use. Your own would be in:'} <span className="mono">{state.where}</span></p>
      {state.problems.length > 0 && <p className="callout callout-warn small">{broken ? state.problems.join(' ') : `These parts of it cannot be used, and the built-in ones stand in their place: ${state.problems.join(', ')}.`}</p>}
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
      <div className="row">
        {state.own || broken
          ? <button type="button" className="btn btn-sm" onClick={() => void load(() => core.aiMethod())}>Read it again</button>
          : <button type="button" className="btn btn-sm" onClick={() => void load(() => core.aiMethodCopy())}>Write a copy to change</button>}
      </div>
      <span className="field-hint">A change counts from the next request. A backup holds the file too. Delete it to go back.</span>
    </div>
  );
}
