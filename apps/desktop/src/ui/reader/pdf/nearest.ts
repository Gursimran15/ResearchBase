/** A drawn piece of text on a page, in any one system of coordinates. */
export interface Placed { item: number; left: number; top: number; right: number; bottom: number }

const height = (b: Placed) => b.bottom - b.top;
/** A gap wider than this many heights of the text separates two columns, not two words. */
const COLUMN_GAP = 1.2;

/** The pieces on the same line and in the same column as one, from left to right. */
export function lineOf(all: readonly Placed[], one: Placed): Placed[] {
  const row = all
    .filter((b) => Math.min(b.bottom, one.bottom) - Math.max(b.top, one.top) > 0.5 * Math.min(height(b), height(one)))
    .sort((a, b) => a.left - b.left || a.right - b.right);
  const at = row.indexOf(one);
  const near = (a: Placed, b: Placed) => b.left - a.right <= COLUMN_GAP * Math.max(height(a), height(b));
  let [from, to] = [at, at];
  while (from > 0 && near(row[from - 1]!, row[from]!)) from--;
  while (to < row.length - 1 && near(row[to]!, row[to + 1]!)) to++;
  return row.slice(from, to + 1);
}

/**
 * Where a selection ends while the mouse is over no text (U-12): on the line nearest to it in the column where the
 * selection is, at the end of that line the mouse is beyond. Never in another column. Null: leave it where it is.
 */
export function nearestInColumn(all: readonly Placed[], focus: number, x: number, y: number): { item: number; side: 'start' | 'end' } | null {
  const now = all.find((b) => b.item === focus);
  if (!now) return null;
  const line = lineOf(all, now);
  const [left, right] = [line[0]!.left, line.at(-1)!.right];
  const away = (b: Placed) => Math.max(0, b.top - y, y - b.bottom);
  const best = all.filter((b) => b.right > left && b.left < right).reduce((a, b) => (away(b) < away(a) ? b : a), now);
  const target = lineOf(all, best);
  const [first, last] = [target[0]!, target.at(-1)!];
  // Well above or below the column: from its first line, to the end of its last.
  if (away(best) > height(best)) return y < best.top ? { item: first.item, side: 'start' } : { item: last.item, side: 'end' };
  if (x >= last.right) return { item: last.item, side: 'end' };
  if (x <= first.left) return { item: first.item, side: 'start' };
  return null;
}

/**
 * Where a selection begins that was started beside a line, in a margin or between the columns: at the line the mouse
 * moves to from there. `dx`: how far it has moved to the right. Null: there is no text on the page.
 */
export function startBeside(all: readonly Placed[], x: number, y: number, dx: number): { item: number; side: 'start' | 'end' } | null {
  if (!all.length) return null;
  const away = (b: Placed) => Math.max(0, b.top - y, y - b.bottom);
  const least = Math.min(...all.map(away));
  const lines = all.filter((b) => away(b) === least).map((b) => lineOf(all, b)).map((l) => ({ first: l[0]!, last: l.at(-1)! }));
  const beside = (l: (typeof lines)[number]) => Math.max(0, l.first.left - x, x - l.last.right);
  const ahead = lines.filter((l) => (dx > 0 ? l.first.left >= x : dx < 0 ? l.last.right <= x : true));
  const { first, last } = (ahead.length ? ahead : lines).reduce((a, b) => (beside(b) < beside(a) ? b : a));
  return x >= last.right ? { item: last.item, side: 'end' } : { item: first.item, side: 'start' };
}
