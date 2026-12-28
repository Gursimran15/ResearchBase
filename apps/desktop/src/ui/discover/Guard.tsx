import type { ReactNode } from 'react';
import { Compass, Dices } from 'lucide-react';
import type { Id } from '@researchbase/domain/types';

/** What an order would hide is always named, also where there is none of it or the reader switched it off (READ-TRI-03, READ-PRIN-06). */
export function Guards({ far, below, asked, farNote, row }: { far: readonly Id[]; below: readonly Id[]; asked: { far: number; below: number }; farNote: string; row: (id: Id) => ReactNode }) {
  const part = (title: string, icon: ReactNode, note: string, n: number, ids: readonly Id[]) => {
    const rows = ids.map(row).filter(Boolean);
    return (
      <section className="guard-section" aria-label={title}>
        <header>{icon}<strong>{title}</strong><span className="muted small">{note}</span></header>
        {rows.length ? rows : <p className="muted small" style={{ padding: '0 10px 8px' }}>{n === 0 ? 'Switched off in Settings › Appearance.' : 'None here.'}</p>}
      </section>
    );
  };
  return (
    <>
      {part('Outside your interests', <Compass size={14} aria-hidden />, farNote, asked.far, far)}
      {part('Drawn from further down', <Dices size={14} aria-hidden />, 'Chosen at random, so that you can judge the order.', asked.below, below)}
    </>
  );
}
