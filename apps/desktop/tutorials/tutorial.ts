/// <reference types="node" />
import { test } from '@playwright/test';
import { assemble } from './assemble.ts';
import { Director, narrator, type Actor, type RecordOptions } from './director.ts';
import { TOURS } from '../src/tours/tours';
import type { Target } from '../src/tours/find';
import type { Locator, Page } from '@playwright/test';
import { expect as check } from '@playwright/test';

export { expect } from '@playwright/test';
export type { Actor, Director };

/** The name the example person is given in every video: invented, like the rest of the data. */
export const PERSON = 'Sam Rivera';

/**
 * The usual start: a library on this computer, the invented example in it, the tour offers set aside (the videos show
 * the tours where they are the subject), and the person's name.
 */
export async function standardSetup(d: Director, opts: { example?: boolean; name?: string } = {}): Promise<Actor> {
  const me = await d.actor('me');
  await me.call('completeOnboarding', ['local']);
  await me.call('setDisplayName', [opts.name ?? PERSON]);
  await me.call('updateSettings', [{ tours: { done: [], declined: TOURS.map((t) => t.id) } }]);
  if (opts.example !== false) await me.call('addExample');
  await me.page.getByRole('button', { name: 'Home', exact: true }).click();
  return me;
}

test.afterAll(() => narrator.stop());

/** A tour's target as Playwright finds it: by role and exact name, as `tours.spec.ts` checks the window finds it too. */
export function locateTarget(page: Page, t: Target): Locator {
  const base: Page | Locator = t.within ? locateTarget(page, t.within) : page;
  return base.getByRole(t.role, t.name === undefined ? {} : { name: t.name, exact: true }).nth(t.index ?? 0);
}

/**
 * Plays steps of a tour as a scene (REQ-UX-08, ADR 0053 §4; review R4-4-03): its sentence is said while what the step
 * shows is done, and the step's result is awaited. The tour and the video are one source: a changed sentence changes
 * both, and a renamed control fails the video here as it fails the tour in `tours.spec.ts`.
 */
export async function tourScene(d: Director, id: string, opts: { steps?: number[]; actor?: Actor } = {}): Promise<void> {
  const tour = TOURS.find((t) => t.id === id);
  if (!tour) throw new Error(`no tour ${id}`);
  const me = opts.actor ?? d.on;
  for (const i of opts.steps ?? tour.steps.map((_, n) => n)) {
    const step = tour.steps[i];
    if (!step) throw new Error(`tour ${id} has no step ${i}`);
    const target = step.target ? locateTarget(me.page, step.target) : null;
    // A renamed control fails here, naming the tour and the step, as it fails the tour's own tests.
    if (target) await check(target, `${d.where()}: tour ${id}, step ${i + 1}`).toBeVisible({ timeout: 15_000 });
    const show = step.show;
    await d.say(step.say, {
      during: async () => {
        if (!target) return;
        if (!show) { await me.highlight(target); return; }
        if (show === 'click') await me.click(target, { settle: 600 });
        else if (show === 'open') await me.click(target, { double: true, settle: 1500 });
        else if ('fill' in show) await me.type(target, show.fill, { clear: true });
        else { await me.point(target); await me.press(show.press); }
      },
    });
    if (step.until) {
      const u = 'visible' in step.until ? step.until.visible : step.until.gone;
      const l = locateTarget(me.page, u);
      if ('visible' in step.until) await check(l, `${d.where()}: tour ${id}, step ${i + 1}`).toBeVisible({ timeout: 20_000 });
      else await check(l, `${d.where()}: tour ${id}, step ${i + 1}`).toHaveCount(0, { timeout: 20_000 });
    }
    await me.highlight(null);
  }
}

/**
 * One video: a Playwright test that prepares the data (not recorded), records the body, and makes the video. Set
 * RB_TUTORIAL_ASSEMBLE=0 to record only, RB_TUTORIAL_WEBM=1 to make a WebM as well.
 */
export function tutorial(opts: RecordOptions & { setup?: (d: Director) => Promise<unknown> }, body: (d: Director) => Promise<void>): void {
  test(`${opts.id}: ${opts.title}`, async () => {
    const d = new Director(opts);
    try {
      await (opts.setup ? opts.setup(d) : standardSetup(d));
      await d.start();
      await body(d);
      const t = await d.finish();
      console.log(`[tutorial] ${opts.id}: recorded ${t.seconds.toFixed(1)} s, ${Director.pace(t)} words a minute`);
    } catch (e) {
      await d.abandon();
      throw e;
    }
    if (process.env.RB_TUTORIAL_ASSEMBLE !== '0') {
      const made = assemble(opts.id, { webm: process.env.RB_TUTORIAL_WEBM === '1' });
      console.log(`[tutorial] ${opts.id}: ${made.mp4}, ${made.seconds.toFixed(1)} s, ${made.chapters.length} chapters, ${made.cues.length} captions`);
    }
  });
}
