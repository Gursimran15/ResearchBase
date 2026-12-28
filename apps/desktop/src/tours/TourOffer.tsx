import { useCore, useIsDemo, useSnap } from '../ui/core';
import { useNav } from '../ui/nav';
import { startTour, useRunningTour } from './model';
import { TOURS } from './tours';

/**
 * The first visit to an area with a tour (ADR 0053 §3): one line at the top of the area, with *Start* and *Not now*.
 * It takes no focus and covers nothing. Not in the demonstration, which has a notice of its own.
 */
export function TourOffer() {
  const core = useCore();
  const snap = useSnap();
  const demo = useIsDemo();
  const nav = useNav();
  const running = useRunningTour();
  const area = nav.active.target.kind === 'area' ? nav.active.target.area : null;
  const kept = snap.settings.tours ?? { done: [], declined: [] };
  // One offer for each area: its first tour, once; the others are in Help › Tours.
  const tour = TOURS.find((t) => t.area === area);
  if (demo || running || !snap.settings.onboarded || !tour || kept.done.includes(tour.id) || kept.declined.includes(tour.id)) return null;
  // A tour that opens a paper is offered once there is one to open.
  if (tour.example && snap.works.length === 0) return null;
  const decline = () => void core.updateSettings({ tours: { ...kept, declined: [...kept.declined, tour.id] } }).catch(() => undefined);
  return (
    <div className="tour-offer row-wrap" role="region" aria-label="Tour offer">
      <span className="small">New here? Take the {tour.minutes === 1 ? 'one' : 'two'}-minute tour: {tour.title.toLowerCase()}.</span>
      <button type="button" className="btn btn-sm" onClick={() => startTour(tour.id)}>Start the tour</button>
      <button type="button" className="btn btn-sm btn-ghost" onClick={decline}>Not now</button>
    </div>
  );
}
