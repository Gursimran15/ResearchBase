/**
 * The reader's default panel widths for a window width (walkthrough W-I01), and the widest each panel may be at that
 * width, so a size chosen in a wide window leaves the paper its share in a narrow one (review M12-06): the outline at
 * most 22 % of the window and the side panel 34 %.
 */
export function readerDefaults(layout: 'standard' | 'guided', width: number): { outlineWidth: number; rightWidth: number; narrow: boolean; outlineMax: number; rightMax: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));
  const outlineMax = clamp(width * 0.22, 160, 380);
  const rightMax = clamp(width * 0.34, 190, 620);
  return layout === 'standard'
    ? { outlineWidth: 180, rightWidth: clamp(width * 0.18, 190, 300), narrow: width < 1280, outlineMax, rightMax }
    : { outlineWidth: width < 1440 ? 160 : 180, rightWidth: clamp(width * 0.18, 280, 360), narrow: width < 1280, outlineMax, rightMax };
}
