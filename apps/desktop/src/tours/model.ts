import { useSyncExternalStore } from 'react';
import type { Area } from '../ui/nav';
import { find, type Target } from './find';

/** What *Show me* does to a step's target (ADR 0053 §1). */
export type Show = 'click' | 'open' | { fill: string } | { press: string };

/** What must be true for a step to count as done. */
export type Until = { visible: Target } | { gone: Target };

export interface TourStep {
  say: string;
  target?: Target;
  show?: Show;
  until?: Until;
}

export interface Tour {
  id: string;
  area: Area;
  title: string;
  minutes: number;
  /** The tour practises on the example (*Look at an example*) where the library has no papers of its own. */
  example?: boolean;
  /** Checked only in the built application: the demonstration shows a simulation here instead (ADR 0053 §4). */
  appOnly?: boolean;
  steps: readonly TourStep[];
}

export const met = (u: Until, root: ParentNode = document): boolean => ('visible' in u ? find(u.visible, root) !== null : find(u.gone, root) === null);

/** Sets a field's value so that React sees the change, as typing would. */
function fill(el: Element, text: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Does to the control what the step shows; false where it is not on screen. */
export function perform(step: TourStep, root: ParentNode = document): boolean {
  if (!step.target || !step.show) return false;
  const el = find(step.target, root) as HTMLElement | null;
  if (!el) return false;
  el.scrollIntoView?.({ block: 'nearest' });
  const s = step.show;
  if (s === 'click') el.click();
  else if (s === 'open') {
    el.focus();
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  } else if ('fill' in s) {
    el.focus();
    fill(el, s.fill);
  } else {
    el.focus();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: s.press, bubbles: true }));
  }
  return true;
}

/** The tour under way, kept in the window only: which tour and which step. */
/** The tour under way; `start` counts the starts, so a tour started again begins again (review R4-4b). */
export interface Running { id: string; step: number; start: number }
let starts = 0;
let running: Running | null = null;
const listeners = new Set<() => void>();
const set = (r: Running | null) => { running = r; for (const l of listeners) l(); };
export const startTour = (id: string) => set({ id, step: 0, start: ++starts });
export const goToStep = (step: number) => running && set({ ...running, step });
export const leaveTour = () => set(null);
export const runningTour = () => running;
export function useRunningTour(): Running | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => running);
}
