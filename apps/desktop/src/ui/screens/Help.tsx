import { useEffect, useMemo, useRef, useState } from 'react';
import { Compass, HelpCircle, Keyboard, RefreshCw } from 'lucide-react';
import { useNav } from '../nav';
import { TourList } from '../../tours/TourList';
import { Empty } from '../components/bits';
import { Markdown } from '../wiki/Markdown';
import { GUIDES, slug, TOPICS, type Guide, type HelpTopic } from '../shell/actions';
import { ShortcutSheet } from '../shell/ShortcutSheet';

/** The guides are part of the application: nothing is fetched, so *Help* opens without a network. */
const TEXTS: Record<Guide, () => Promise<{ default: string }>> = {
  USER_GUIDE: () => import('../../../../../docs/USER_GUIDE.md?raw'),
  BACKUP_AND_RECOVERY: () => import('../../../../../docs/BACKUP_AND_RECOVERY.md?raw'),
  PRIVACY: () => import('../../../../../docs/PRIVACY.md?raw'),
  TROUBLESHOOTING: () => import('../../../../../docs/TROUBLESHOOTING.md?raw'),
  GROUP_ADMIN_GUIDE: () => import('../../../../../docs/GROUP_ADMIN_GUIDE.md?raw'),
  SHARED_FOLDER_GROUPS: () => import('../../../../../docs/SHARED_FOLDER_GROUPS.md?raw'),
  INSTALL: () => import('../../../../../docs/INSTALL.md?raw'),
};

export interface Section { guide: Guide; heading: string; level: number; text: string }

/** A link that shows the name of a file says the name of the guide instead. */
const named = (text: string) => text.replace(/\[([A-Z_]+)\.md\](?=\()/g, (_, id: string) => `[${GUIDES.find((g) => g.id === id)?.label ?? 'the project’s documentation'}]`);

/** A guide as its sections, each from one heading to the next. The title of the guide is the first. */
export function sectionsOf(guide: Guide, text: string): Section[] {
  const out: Section[] = [];
  let code = false;
  for (const line of named(text).replace(/\r\n?/g, '\n').split('\n')) {
    if (line.startsWith('```')) code = !code;
    const m = code ? null : /^(#{1,3})\s+(.*)$/.exec(line);
    if (m) out.push({ guide, heading: m[2]!, level: m[1]!.length, text: line });
    else if (out.length) out.at(-1)!.text += `\n${line}`;
  }
  return out;
}

const plain = (s: string) => s.replace(/\]\([^)]*\)/g, '').replace(/[[\]*`|]/g, ' ').replace(/\s+/g, ' ');

/** The sections that hold all the words; those with them in the heading come first. */
export function searchGuides(all: readonly Section[], query: string): Section[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const heads = (s: Section) => terms.filter((t) => s.heading.toLowerCase().includes(t)).length;
  return all.filter((s) => { const text = plain(s.text).toLowerCase(); return terms.every((t) => text.includes(t)); }).sort((a, b) => heads(b) - heads(a));
}

export function HelpScreen({ params }: { params?: Record<string, string> }) {
  const [all, setAll] = useState<Section[] | null>(null);
  const [at, setAt] = useState<{ guide: Guide; place: string }>({ guide: 'USER_GUIDE', place: '' });
  const [query, setQuery] = useState('');
  const [keys, setKeys] = useState(false);
  const [tours, setTours] = useState(false);
  // *Take a tour…* in the palette opens the list of tours (ADR 0053 §3).
  useEffect(() => { if (params?.tours) setTours(true); }, [params]);
  const text = useRef<HTMLDivElement>(null);
  const nav = useNav();

  useEffect(() => {
    let here = true;
    void Promise.all(GUIDES.map(async ({ id }) => sectionsOf(id, (await TEXTS[id]()).default))).then((x) => { if (here) setAll(x.flat()); });
    return () => { here = false; };
  }, []);
  useEffect(() => {
    const topic = params?.topic as HelpTopic | undefined;
    if (!topic || !(topic in TOPICS)) return;
    setQuery('');
    setAt({ guide: TOPICS[topic][0], place: slug(TOPICS[topic][1]) });
  }, [params]);
  // Each visit to a place scrolls there, also a second one to the same place.
  useEffect(() => {
    if (!all || query) return;
    const el = at.place ? text.current?.querySelector<HTMLElement>(`[id="help-${at.place}"]`) : null;
    if (el) { el.scrollIntoView?.({ block: 'start' }); el.focus({ preventScroll: true }); } else text.current?.scrollTo?.({ top: 0 });
  }, [all, at, query]);

  const found = useMemo(() => (all && query.trim() ? searchGuides(all, query) : null), [all, query]);
  const go = (guide: Guide, place = '') => { setQuery(''); setAt({ guide, place }); };
  /** Links between the guides; a document that is not among them is named without a link. */
  const link = (url: string) => {
    const m = /^(?:([A-Z_]+)\.md)?(?:#(.+))?$/.exec(url);
    const guide = m && (m[1] ?? at.guide);
    return m && GUIDES.some((g) => g.id === guide) ? () => go(guide as Guide, m[2] ?? '') : null;
  };
  const shown = all?.filter((s) => s.guide === at.guide) ?? [];
  const label = (g: Guide) => GUIDES.find((x) => x.id === g)!.label;

  return (
    <div className="page" data-testid="help-screen">
      <div className="page-header">
        <div>
          <h1>Help</h1>
          <div className="subtitle">These guides are part of ResearchBase and open without a network.</div>
        </div>
        <span className="spacer" />
        <button type="button" className="btn" onClick={() => setTours(true)}><Compass size={14} aria-hidden /> Tours</button>
        <button type="button" className="btn" onClick={() => setKeys(true)}><Keyboard size={14} aria-hidden /> Keyboard shortcuts</button>
        <button type="button" className="btn" onClick={() => nav.goArea('settings', { section: 'updates' })}><RefreshCw size={14} aria-hidden /> Check for updates</button>
      </div>
      <div className="split">
        <nav className="help-side" aria-label="Guides">
          <input className="input input-search" type="search" placeholder="Search the guides" aria-label="Search the guides" value={query} onChange={(e) => setQuery(e.target.value)} />
          {GUIDES.map((g) => (
            <div key={g.id}>
              <button type="button" className={`tree-item ${at.guide === g.id ? 'is-active' : ''}`} aria-current={at.guide === g.id ? 'page' : undefined} onClick={() => go(g.id)}><strong>{g.label}</strong></button>
              {at.guide === g.id && shown.filter((s) => s.level === 2 || s.level === 3).map((s) => (
                <button key={s.heading} type="button" className="tree-item" style={{ paddingLeft: s.level === 2 ? 22 : 36 }} onClick={() => go(g.id, slug(s.heading))}>{s.heading}</button>
              ))}
            </div>
          ))}
        </nav>
        {/* A region of its own that takes the focus, so Home, End, Page Up and Page Down move it (REQ-UX-11). */}
        <div className="split-main help-text" ref={text} role="region" aria-label="Guide text" tabIndex={0}>
          {!all ? <p className="muted" role="status">Opening the guides…</p> : found ? (
            <>
              <p className="muted small" role="status">{found.length === 0 ? 'Nothing found.' : `${found.length} place${found.length === 1 ? '' : 's'} found.`}</p>
              {found.length === 0 && <Empty title="No guide has these words" icon={<HelpCircle size={24} />} actions={<button type="button" className="btn" onClick={() => setQuery('')}>Show the guides again</button>}>Try one word, or a simpler one.</Empty>}
              {found.map((s) => (
                <section key={`${s.guide}-${s.heading}`} className="help-hit">
                  <button type="button" className="linklike title" onClick={() => go(s.guide, slug(s.heading))}>{s.heading}</button>
                  <div className="small muted">{label(s.guide)}</div>
                  <p className="small">{plain(s.text.split('\n').slice(1).join(' ')).trim().slice(0, 180)}…</p>
                </section>
              ))}
            </>
          ) : shown.map((s) => (
            <section key={s.heading} id={`help-${slug(s.heading)}`} tabIndex={-1} aria-label={s.heading}><Markdown source={s.text} link={link} /></section>
          ))}
        </div>
      </div>
      {keys && <ShortcutSheet onClose={() => setKeys(false)} />}
      {tours && <TourList onClose={() => setTours(false)} />}
    </div>
  );
}
