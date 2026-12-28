import { useState } from 'react';
import { Dialog } from '../components/Dialog';
import { Kbd } from '../components/bits';
import { GLOBAL_SHORTCUTS, LIST_KEYS, READER_SHORTCUTS, SYSTEM_NAME, WINDOW_KEYS } from './shortcuts';
import { SYSTEM } from '../system';
import { keys } from '../platformKeys';

const GROUPS = [
  { title: 'Everywhere', rows: GLOBAL_SHORTCUTS },
  { title: 'Reader', rows: READER_SHORTCUTS },
  { title: 'Library and lists', rows: LIST_KEYS },
  { title: SYSTEM_NAME[SYSTEM], rows: WINDOW_KEYS },
] as const;

/** Every key and what it does, searched by its words or its keys (Run 4 W7). */
export function ShortcutSheet({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (r: { keys: string; what: string }) => words.every((w) => `${r.keys} ${keys(r.keys)} ${keys(r.what)}`.toLowerCase().includes(w));
  const shown = GROUPS.map((g) => ({ ...g, rows: (g.rows as readonly { keys: string; what: string }[]).filter(fits) })).filter((g) => g.rows.length);
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} wide>
      <input className="input" type="search" aria-label="Search the shortcuts" placeholder={keys('Search: print, trash, zoom, Ctrl+Z…')} value={q} onChange={(e) => setQ(e.target.value)} data-autofocus style={{ marginBottom: 12, maxWidth: 360 }} />
      {shown.length === 0 && <p className="muted small" role="status">No shortcut matches “{q}”. Press {keys('Ctrl+K')} and type what you want to do.</p>}
      <div className="grid-3">
        {shown.map(({ title, rows }) => (
          <div key={title}>
            <h3 style={{ marginBottom: 8 }}>{title}</h3>
            <dl className="dl">
              {rows.map(({ keys: k, what: v }) => (
                <div key={k + v} style={{ display: 'contents' }}>
                  <dt>
                    <Kbd>{keys(k)}</Kbd>
                  </dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
