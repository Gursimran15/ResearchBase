/**
 * The window's first size and its smallest size, fitted to the screen's work area (Run 6 M6, REQ-UX-11).
 *
 * A window bigger than the work area has its bottom behind the taskbar or off the screen, where nothing can scroll to
 * it: a 1366 × 768 screen at 125 % gives a work area of about 1093 × 574 (in the display's own units), smaller than
 * the 960 × 600 minimum the window had. The preferred size and minimum stay where the screen is big enough.
 */
export interface Area { width: number; height: number }

export const PREFERRED: Area = { width: 1440, height: 900 };
export const SMALLEST: Area = { width: 960, height: 600 };

export function fitWindow(work: Area): { size: Area; min: Area } {
  const w = Math.max(1, Math.floor(work.width));
  const h = Math.max(1, Math.floor(work.height));
  const min = { width: Math.min(SMALLEST.width, w), height: Math.min(SMALLEST.height, h) };
  return { size: { width: Math.max(min.width, Math.min(PREFERRED.width, w)), height: Math.max(min.height, Math.min(PREFERRED.height, h)) }, min };
}
