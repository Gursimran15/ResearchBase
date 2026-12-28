import type { ReactNode } from 'react';
import { Bot, CheckCircle2, Circle } from 'lucide-react';
import type { AiFragment, Grounding, HighlightCategory } from '@researchbase/domain/types';
import { CATEGORY_LABEL, CATEGORY_SHAPE, GROUNDING_LABEL, GROUNDING_MEANS } from '../format';

/** Small reusable presentational pieces. */

export function Pill({ children, tone = 'neutral', title, icon }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'danger' | 'ai' | 'muted'; title?: string; icon?: ReactNode }) {
  return (
    <span className={`pill pill-${tone}`} title={title}>
      {icon}
      {children}
    </span>
  );
}

export function CategoryMark({ category, withLabel = true }: { category: HighlightCategory; withLabel?: boolean }) {
  return (
    <span className={`cat-mark cat-${category}`} title={CATEGORY_LABEL[category]}>
      <span className="cat-shape" aria-hidden>
        {CATEGORY_SHAPE[category]}
      </span>
      {withLabel && <span className="cat-label">{CATEGORY_LABEL[category]}</span>}
      {!withLabel && <span className="sr-only">{CATEGORY_LABEL[category]}</span>}
    </span>
  );
}

export function GroundingTag({ g }: { g: Grounding }) {
  return <span className={`grounding grounding-${g}`} title={GROUNDING_MEANS[g]}>{GROUNDING_LABEL[g]}</span>;
}

/** Every AI fragment carries the AI label, its grounding and its checked state (READ-PRIN-03). */
export function AiHeader({ f, onToggleChecked, simulated = true }: { f: AiFragment; onToggleChecked?: () => void; simulated?: boolean }) {
  return (
    <div className="ai-header">
      <span className="ai-badge" title={f.model}>
        <Bot size={12} aria-hidden /> {simulated && __RB_DEMO__ ? 'Simulated AI' : 'AI'}
      </span>
      <GroundingTag g={f.grounding} />
      {onToggleChecked ? (
        <button type="button" className={`checked-toggle ${f.checked ? 'is-checked' : ''}`} onClick={onToggleChecked} aria-pressed={f.checked} title={f.checked ? 'You checked this against the source' : 'Not yet checked by you'}>
          {f.checked ? <CheckCircle2 size={12} aria-hidden /> : <Circle size={12} aria-hidden />}
          {f.checked ? 'Checked' : 'Unchecked'}
        </button>
      ) : (
        <span className={`checked-toggle ${f.checked ? 'is-checked' : ''}`}>{f.checked ? 'Checked' : 'Unchecked'}</span>
      )}
    </div>
  );
}

export function Empty({ title, children, icon, actions }: { title: string; children?: ReactNode; icon?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <p className="empty-title">{title}</p>
      {children && <div className="empty-text">{children}</div>}
      {actions && <div className="empty-actions">{actions}</div>}
    </div>
  );
}

export function SectionTitle({ children, actions, id }: { children: ReactNode; actions?: ReactNode; id?: string }) {
  return (
    <div className="section-title">
      <h3 id={id}>{children}</h3>
      {actions && <div className="section-actions">{actions}</div>}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function Avatar({ initials, title, size = 22 }: { initials: string; title?: string; size?: number }) {
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.42 }} title={title} aria-label={title}>
      {initials}
    </span>
  );
}

export function Field({ label, children, hint, htmlFor }: { label: string; children: ReactNode; hint?: ReactNode; htmlFor?: string }) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <div className="field-hint">{hint}</div>}
    </div>
  );
}

export function Toolbar({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="toolbar" role="toolbar" aria-label={label}>
      {children}
    </div>
  );
}

/** Segmented control for a small set of exclusive choices. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? 'is-on' : ''} onClick={() => onChange(o.value)} title={o.title}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
