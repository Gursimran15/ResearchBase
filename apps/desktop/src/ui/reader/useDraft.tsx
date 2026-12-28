import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';

/** So long after the last key what was typed is saved. */
export const PAUSE_MS = 1_000;

/**
 * A text that is written over minutes (review M36-10): saved after a pause, when the field is left, and when the paper
 * or the window is closed. What comes back from the core never takes the place of newer typing, and what could not be
 * saved stays here, is said, and is tried again. `save` also gets the text this one was written from.
 */
export function useDraft(saved: string, save: (text: string, before: string) => Promise<unknown>, left?: { text: string; given: string }) {
  const [text, show] = useState(left?.text ?? saved);
  const [problem, setProblem] = useState('');
  const [answers, answered] = useState(0);
  const draft = useRef({ text: left?.text ?? saved, given: left?.given ?? saved, base: left?.given ?? saved, seen: saved, onWay: 0, timer: 0, last: Promise.resolve(true), save });
  draft.current.save = save;

  /** True when everything typed until now is saved. */
  const flush = useCallback((): Promise<boolean> => {
    const d = draft.current;
    clearTimeout(d.timer);
    if (d.text === d.given) return d.last;
    const [now, before] = [d.text, d.given];
    d.given = now;
    d.onWay++;
    return (d.last = (async () => {
      try {
        // One that was on its way before this one may have failed: then this is written from what stands there still.
        await d.save(now, before).catch((e: unknown) => { if (d.base === before) throw e; return d.save(now, d.base); });
        d.base = now;
        setProblem('');
        return true;
      } catch (e) {
        if (d.given === now) d.given = d.base;
        setProblem(e instanceof Error ? e.message : 'This could not be saved.');
        return false;
      } finally {
        d.onWay--;
        answered((n) => n + 1);
      }
    })());
  }, []);
  /** Saves over what stands there by now. */
  const overwrite = useCallback((there: string) => {
    draft.current.given = draft.current.base = there;
    return flush();
  }, [flush]);
  /** The text that stands there was changed in a way that holds for the one being written too, as by a rename. */
  const also = useCallback((change: (text: string) => string) => {
    const d = draft.current;
    d.given = d.base = change(d.base);
    d.text = change(d.text);
    show(d.text);
  }, []);
  const set = useCallback((next: string) => {
    const d = draft.current;
    d.text = next;
    show(next);
    clearTimeout(d.timer);
    d.timer = window.setTimeout(() => void flush(), PAUSE_MS);
  }, [flush]);

  useEffect(() => {
    const d = draft.current;
    // While a save is on its way, or there is newer typing, this is an older state.
    if (d.onWay || d.text !== d.given || d.seen === saved) return;
    d.text = d.given = d.base = d.seen = saved;
    show(saved);
  }, [saved, answers]);
  useEffect(() => {
    const leave = () => void flush();
    window.addEventListener('pagehide', leave);
    return () => { window.removeEventListener('pagehide', leave); leave(); };
  }, [flush]);

  /** Whether something else stands there than this text was written from. */
  const clash = (there: string) => there !== draft.current.given;
  return { text, set, flush, overwrite, also, clash, problem, unsaved: text !== saved };
}

type Kept = { saved: string; save: (text: string) => Promise<unknown> };
export const DraftProblem = ({ why }: { why: string }) => (why ? <p className="callout callout-warn small" role="alert">{why}</p> : null);

export function DraftArea({ saved, save, ...rest }: Kept & Omit<ComponentProps<'textarea'>, 'value' | 'defaultValue' | 'onChange' | 'onBlur'>) {
  const d = useDraft(saved, save);
  return <><textarea className="textarea" {...rest} value={d.text} onChange={(e) => d.set(e.target.value)} onBlur={() => void d.flush()} /><DraftProblem why={d.problem} /></>;
}

export function DraftLine({ saved, save, ...rest }: Kept & Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'onChange' | 'onBlur'>) {
  const d = useDraft(saved, save);
  return <><input className="input" {...rest} value={d.text} onChange={(e) => d.set(e.target.value)} onBlur={() => void d.flush()} /><DraftProblem why={d.problem} /></>;
}
