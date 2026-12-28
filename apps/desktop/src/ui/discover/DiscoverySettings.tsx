import { useEffect, useId, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { WhyNot } from '../components/WhyNot';
import type { DiscoveryBudget, WebSearchSettings } from '@researchbase/domain/client';
import { SERVICE_IDS, SERVICES, type Service } from '@researchbase/domain/discovery/found';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { AiProvider } from '../screens/AiProvider';

const HAS: Record<Service, string> = {
  openalex: 'Papers of all fields, what they cite and what cites them. Searches around papers need it.',
  crossref: 'What publishers registered with a DOI, with their reference lists.',
  arxiv: 'Preprints. It knows no citations, so it is asked only by words.',
  semanticscholar: 'Papers of all fields, what cites them and what their authors wrote. Asked by words, and around papers where OpenAlex cannot answer. Data from Semantic Scholar; nothing it answers completes the details of your papers.',
};

/** Where a person gets a key of their own, and what it gives (Run 4 W3). */
const KEYS = {
  openalex: { where: 'https://openalex.org/settings/api-key', gives: 'Without a key, everyone on your network shares $0.10 of searches a day; a free key gives you $1.00 a day of your own. Make one at openalex.org (an account of yours), then paste it here.' },
  semanticscholar: { where: 'https://www.semanticscholar.org/product/api#api-key-form', gives: 'Without a key, Semantic Scholar shares one pool with everyone who has none, and it is often busy. A key is sent to you by e-mail after a request on its site.' },
} as const;

/** Which services Discover may ask, and what the reader set up for the internet and for an agent (REQ-GRF-11, 14, 15). */
export function DiscoverySettings({ core }: { core: RemoteCore }) {
  const { settings: s } = useSnap();
  return (
    <>
      <section aria-labelledby="set-disc">
        <h2 id="set-disc">Scholarly services</h2>
        <p className="lead">Discover asks them only when you search, and shows what would be sent before the first search of each kind: the DOI or arXiv identifier of the papers you begin with, or the words you type. Never your notes, files or answers of a model.</p>
        {SERVICE_IDS.map((x) => (
          <div key={x} className="field">
            <label className="check">
              <input type="checkbox" checked={s.discoveryProviders[x]} onChange={(e) => void core.updateSettings({ discoveryProviders: { ...s.discoveryProviders, [x]: e.target.checked } })} /> Use {SERVICES[x].name} ({SERVICES[x].host})
            </label>
            <span className="field-hint">{HAS[x]}</span>
          </div>
        ))}
        <p className="small muted">A project can keep its papers out of these searches in its own settings. Unpublished papers, those under review and papers of a group are never used for them, also not through an agent.</p>
        <p className="small muted">DBLP is not asked: its pages refuse automated reading, so its terms could not be read. Google Scholar allows no program to read it; it opens in your browser from Discover.</p>
      </section>
      <section aria-labelledby="set-keys">
        <h2 id="set-keys">Keys and contact</h2>
        <p className="lead">Optional. A key of your own gives a budget no one else on your network uses up.</p>
        <ServiceKey core={core} service="openalex" />
        <ServiceKey core={core} service="semanticscholar" />
        <CrossrefMailto core={core} />
      </section>
      <section aria-labelledby="set-web">
        <h2 id="set-web">Searching the internet</h2>
        <p className="lead">Google Scholar, Google, Bing and DuckDuckGo open in your browser from Discover and need nothing here. To see results inside ResearchBase, use a search service of your own.</p>
        <WebSearchForm core={core} />
      </section>
      <section aria-labelledby="set-agent">
        <h2 id="set-agent">Lookup agent</h2>
        <p className="lead">An AI agent you choose can be asked to find papers, best one that can search. Every request is shown first, and each paper it names is looked up at the services above before it counts as one.</p>
        {!s.aiEnabled && <p className="callout small">AI is turned off under AI and privacy, so no agent is asked.</p>}
        <AiProvider core={core} use="lookup" />
      </section>
    </>
  );
}

const KIND: Record<WebSearchSettings['kind'], string> = { none: 'None', brave: 'Brave Search, with a key of mine', searxng: 'A SearXNG server' };

function WebSearchForm({ core }: { core: RemoteCore }) {
  const { settings: { webSearch: was } } = useSnap();
  const [kind, setKind] = useState(was.kind);
  const [address, setAddress] = useState(was.address);
  const [key, setKey] = useState('');
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const run = (what: () => Promise<string>) => {
    setBusy(true);
    what().then((text) => setSaid({ ok: true, text }), (e: unknown) => setSaid({ ok: false, text: e instanceof Error ? e.message : 'This did not work.' })).finally(() => setBusy(false));
  };
  const save = () => run(async () => {
    await core.setWebSearch(kind, address);
    if (kind !== 'none' && key) { await core.setWebSearchKey(key); setKey(''); }
    return kind === 'none' ? 'No service is set up. Searches open in your browser.' : 'Saved. It is asked when you search in Discover, and not before.';
  });
  const kept = was.keyKept && was.kind === kind;
  return (
    <form className="stack" aria-label="Internet search service" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="field">
        <label htmlFor={`${id}-kind`}>Service</label>
        <select id={`${id}-kind`} className="select" value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as WebSearchSettings['kind'])}>
          {(Object.keys(KIND) as WebSearchSettings['kind'][]).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
        </select>
      </div>
      {kind === 'searxng' && (
        <div className="field">
          <label htmlFor={`${id}-at`}>Address</label>
          <input id={`${id}-at`} className="input" value={address} placeholder="https://search.example.org" spellCheck={false} disabled={busy} onChange={(e) => setAddress(e.target.value)} />
          <span className="field-hint">One you or your institution runs. It must allow the JSON format in its settings; most public ones do not.</span>
        </div>
      )}
      {kind !== 'none' && (
        <div className="field">
          <label htmlFor={`${id}-key`}>Key</label>
          <div className="row">
            <input id={`${id}-key`} className="input grow" type="password" autoComplete="off" value={key} placeholder={kept ? 'One is kept' : kind === 'brave' ? 'From your Brave Search API account' : 'Only if the server asks for one'} disabled={busy} onChange={(e) => setKey(e.target.value)} />
            {kept && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run(async () => { await core.setWebSearchKey(null); return 'The key was removed from this computer.'; })}>Remove the key</button>}
          </div>
          <span className="field-hint">Kept by your operating system’s protection, or where there is none only until ResearchBase closes; never in backups or exports.{kind === 'brave' && ' What a search costs is between you and Brave.'}</span>
        </div>
      )}
      <WhyNot when={!busy && kind === 'searxng' && !address.trim()} id="why-discoverysettings-92">{'Type the address of your SearXNG service first.'}</WhyNot>
      <div className="row"><button type="submit" className="btn btn-primary btn-sm" aria-describedby={(!busy && kind === 'searxng' && !address.trim()) ? 'why-discoverysettings-92' : undefined} disabled={busy || (kind === 'searxng' && !address.trim())}>Save the search service</button></div>
      {said && <p className={`callout small ${said.ok ? '' : 'callout-warn'}`} role="status">{said.text}</p>}
    </form>
  );
}

/** A key for one scholarly service: kept by the operating system, never shown again, removable (Run 4 W3). */
function ServiceKey({ core, service }: { core: RemoteCore; service: 'openalex' | 'semanticscholar' }) {
  const { settings: s } = useSnap();
  const kept = s.discoveryKeys[service];
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const [budget, setBudget] = useState<DiscoveryBudget | null>(null);
  const id = useId();
  const name = SERVICES[service].name;
  useEffect(() => { if (service === 'openalex') void core.discoveryBudget().then(setBudget, () => setBudget(null)); }, [core, service, kept]);
  const run = (what: () => Promise<string>) => {
    setBusy(true);
    what().then((text) => setSaid({ ok: true, text }), (e: unknown) => setSaid({ ok: false, text: e instanceof Error ? e.message : 'This did not work.' })).finally(() => setBusy(false));
  };
  return (
    <form className="stack field" aria-label={`${name} key`} onSubmit={(e) => { e.preventDefault(); if (key.trim()) run(async () => { await core.setDiscoveryKey(service, key); setKey(''); return `Kept. ${name} is sent it with each search from now on.`; }); }}>
      <label htmlFor={`${id}-key`}>{name} key</label>
      <div className="row">
        <input id={`${id}-key`} className="input grow" type="password" autoComplete="off" spellCheck={false} value={key} placeholder={kept ? 'One is kept' : 'None: searches without a key'} disabled={busy} onChange={(e) => setKey(e.target.value)} />
        <button type="submit" className="btn btn-sm btn-primary" aria-describedby={!busy && !key.trim() ? `${id}-why` : undefined} disabled={busy || !key.trim()}>Keep the key</button>
        {kept && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run(async () => { await core.setDiscoveryKey(service, null); return 'The key was removed from this computer.'; })}>Remove the key</button>}
      </div>
      <WhyNot when={!busy && !key.trim()} id={`${id}-why`}>{`Paste a ${name} key into the field first.`}</WhyNot>
      <span className="field-hint">{KEYS[service].gives} <a href={KEYS[service].where} rel="noreferrer">Get a key at {new URL(KEYS[service].where).host} <ExternalLink size={11} aria-hidden /></a> Kept by your operating system’s protection, never in backups or exports.</span>
      {budget && <p className="small" data-testid="openalex-budget">OpenAlex’s budget at the last search: {budget.said}</p>}
      {said && <p className={`callout small ${said.ok ? '' : 'callout-warn'}`} role="status">{said.text}</p>}
    </form>
  );
}

/** The e-mail address Crossref asks callers to give, so that it can write to them before it blocks anything (Run 4 W3). */
function CrossrefMailto({ core }: { core: RemoteCore }) {
  const { settings: s } = useSnap();
  const [address, setAddress] = useState(s.crossrefMailto);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const id = useId();
  return (
    <form className="stack field" aria-label="E-mail for Crossref" onSubmit={(e) => { e.preventDefault(); core.setCrossrefMailto(address).then(() => setSaid({ ok: true, text: address.trim() ? 'Saved. Crossref is sent it with each search.' : 'Removed. Crossref is sent no address.' }), (x: unknown) => setSaid({ ok: false, text: x instanceof Error ? x.message : 'This did not work.' })); }}>
      <label htmlFor={`${id}-mail`}>E-mail address for Crossref (optional)</label>
      <div className="row">
        <input id={`${id}-mail`} className="input grow" type="email" autoComplete="email" value={address} placeholder="None" onChange={(e) => setAddress(e.target.value)} />
        <button type="submit" className="btn btn-sm">Save the address</button>
      </div>
      <span className="field-hint">Crossref answers callers who give one in a faster “polite” pool and writes to them before it blocks anything. It goes to Crossref with each search, and nowhere else.</span>
      {said && <p className={`callout small ${said.ok ? '' : 'callout-warn'}`} role="status">{said.text}</p>}
    </form>
  );
}
