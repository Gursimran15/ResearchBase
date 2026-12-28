import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useCore, useSnap } from '../ui/core';
import { useNav } from '../ui/nav';
import { WhyNot } from '../ui/components/WhyNot';
import { describe, find } from './find';
import { goToStep, leaveTour, met, perform, useRunningTour, type Tour } from './model';
import { TOURS } from './tours';

/** How often the step's control and condition are looked at, in milliseconds. */
export const LOOK_MS = 150;

/**
 * The tour under way (ADR 0053 §2): a panel at the bottom of the window, not modal, with the step's sentence, a ring
 * drawn over the control it is about, *Show me*, *Back*, *Next* and *Leave the tour*.
 */
export function TourPanel({ tours = TOURS }: { tours?: readonly Tour[] }) {
  const run = useRunningTour();
  const tour = run ? tours.find((t) => t.id === run.id) : undefined;
  if (!run || !tour) return null;
  // One panel for the whole tour (review R4-4-04): a step changes its text, so the focus stays where it is and the
  // sentence is announced by the same live region. A tour started again is a new panel, at its area (review R4-4b).
  return <Walk key={`${tour.id}:${run.start}`} tour={tour} at={run.step} />;
}

function Walk({ tour, at }: { tour: Tour; at: number }) {
  const core = useCore();
  const snap = useSnap();
  const nav = useNav();
  const panel = useRef<HTMLElement>(null);
  const outside = useRef<HTMLElement | null>(null);
  const step = tour.steps[at]!;
  const last = at === tour.steps.length - 1;
  // What the step's control and condition look like now, for this step only: a step never shows the one before's
  // (review R4-4b-03). Until the first look, its *Next* waits if the step waits.
  const [seen, setSeen] = useState<{ at: number; found: boolean; done: boolean; box: DOMRect | null } | null>(null);
  const look = seen?.at === at ? seen : { found: true, done: !step.until, box: null };
  const wasUndone = useRef(false);
  const showMe = useRef<HTMLButtonElement>(null);
  /** Whether the focus was last in the panel (a focus or a press elsewhere clears it). */
  const focusWasHere = useRef(false);

  // At the first step, the tour's area; the focus to the panel, so that the sentence is read first.
  useEffect(() => {
    if (at === 0) {
      // Where the person was, for F6 to go back to.
      if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) outside.current = document.activeElement;
      nav.goArea(tour.area);
      panel.current?.focus();
      focusWasHere.current = true;
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The first look before the step is painted, then every LOOK_MS.
  useLayoutEffect(() => {
    wasUndone.current = false;
    const check = () => {
      const el = step.target ? find(step.target) : null;
      const done = step.until ? met(step.until) : true;
      // Only a change seen after the step began moves on by itself; a condition true from the start waits for *Next*.
      if (step.until && !done) wasUndone.current = true;
      setSeen({ at, found: !step.target || el !== null, done, box: el ? el.getBoundingClientRect() : null });
      if (step.until && done && wasUndone.current && !last) goToStep(at + 1);
    };
    check();
    const timer = setInterval(check, LOOK_MS);
    return () => clearInterval(timer);
  }, [at, step, last]);

  // The focus never stays on what can no longer be used (review R4-4-04, R4-4b-03): a button gone with the step
  // (*Show me*, *Skip this step*) leaves it on the document, and *Next* pressed into a step that waits is disabled.
  // It goes to *Show me* where the step has one that can be used, else to the panel; only when it was in the panel, so
  // the panel never takes it from where the person works.
  useEffect(() => {
    const a = document.activeElement;
    const lost = (focusWasHere.current && (a === document.body || a === null)) || (a instanceof HTMLButtonElement && a.disabled && !!panel.current?.contains(a));
    if (!lost || !panel.current) return;
    if (showMe.current && !showMe.current.disabled) showMe.current.focus();
    else panel.current.focus();
  });

  // Where the focus was outside the panel, for F6 to go back to; Escape inside the panel leaves the tour.
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      const here = e.target instanceof Node && !!panel.current?.contains(e.target);
      focusWasHere.current = here;
      if (!here && e.target instanceof HTMLElement) outside.current = e.target;
    };
    // A press outside the panel, even on what takes no focus, is the person working there.
    const onPointer = (e: PointerEvent) => { if (!(e.target instanceof Node && panel.current?.contains(e.target))) focusWasHere.current = false; };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F6') {
        e.preventDefault();
        if (panel.current?.contains(document.activeElement)) outside.current?.focus();
        else panel.current?.focus();
      } else if (e.key === 'Escape' && panel.current?.contains(document.activeElement) && !e.defaultPrevented) {
        e.preventDefault();
        leaveTour();
      }
    };
    window.addEventListener('focusin', onFocus);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer, true);
    return () => { window.removeEventListener('focusin', onFocus); window.removeEventListener('keydown', onKey); window.removeEventListener('pointerdown', onPointer, true); };
  }, []);

  const finish = async () => {
    const kept = snap.settings.tours ?? { done: [], declined: [] };
    leaveTour();
    if (!kept.done.includes(tour.id)) await core.updateSettings({ tours: { ...kept, done: [...kept.done, tour.id] } }).catch(() => undefined);
  };
  const missing = !look.found && step.target ? describe(step.target) : '';
  const waiting = !look.done;
  return (
    <>
      {look.box && <div className="tour-ring" aria-hidden style={{ left: look.box.left - 4, top: look.box.top - 4, width: look.box.width + 8, height: look.box.height + 8 }} />}
      <section ref={panel} className="tour-panel" role="region" aria-labelledby="tour-title" tabIndex={-1}>
        <div className="tour-head">
          <h2 id="tour-title" className="small">{tour.title}</h2>
          <span className="small muted">Step {at + 1} of {tour.steps.length}</span>
        </div>
        <p aria-live="polite" aria-atomic="true" className="tour-say">{step.say}</p>
        {missing && (
          <p className="callout small" role="status">
            This step looks for {missing}, which is not on screen. Open what the step names, or skip it.
          </p>
        )}
        <div className="row-wrap">
          <button type="button" className="btn btn-sm btn-ghost" onClick={leaveTour}>Leave the tour</button>
          <span className="spacer" />
          {at > 0 && <button type="button" className="btn btn-sm" onClick={() => goToStep(at - 1)}>Back</button>}
          {step.show && <button ref={showMe} type="button" className="btn btn-sm" disabled={!look.found} aria-describedby={!look.found ? 'tour-why' : undefined} onClick={() => perform(step)}>Show me</button>}
          {missing && !last && <button type="button" className="btn btn-sm" onClick={() => goToStep(at + 1)}>Skip this step</button>}
          {last ? (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void finish()}>Finish</button>
          ) : (
            <button type="button" className="btn btn-sm btn-primary" disabled={waiting} aria-describedby={waiting ? 'tour-why' : undefined} onClick={() => goToStep(at + 1)}>Next</button>
          )}
        </div>
        <WhyNot when={waiting || !look.found} id="tour-why">{!look.found ? 'The control of this step is not on screen.' : 'Do this step first, or choose Show me.'}</WhyNot>
      </section>
    </>
  );
}
