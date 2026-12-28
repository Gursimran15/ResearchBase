import { describe, expect, it } from 'vitest';
import { lineOf, nearestInColumn, startBeside, type Placed } from './nearest';

/** Two columns of justified text: three pieces a line, lines 14 apart and 10 high, with 24 between the columns. */
const page: Placed[] = [];
for (const [col, left] of [50, 274].entries()) for (let line = 0; line < 4; line++) for (let k = 0; k < 3; k++) page.push({ item: page.length, left: left + k * 68, right: left + k * 68 + 64, top: 100 + line * 14, bottom: 110 + line * 14 + 0 * col });
const item = (col: number, line: number, k: number) => col * 12 + line * 3 + k;

describe('where a selection ends over empty space (U-12)', () => {
  it('a line is the pieces of one column', () => {
    expect(lineOf(page, page[item(0, 1, 1)]!).map((b) => b.item)).toEqual([item(0, 1, 0), item(0, 1, 1), item(0, 1, 2)]);
  });
  it('in the gap: the end of the line of its own column, wherever in the gap', () => {
    for (const x of [252, 262, 272]) expect(nearestInColumn(page, item(0, 1, 2), x, 119)).toEqual({ item: item(0, 1, 2), side: 'end' });
    // From the right column into the same gap: the beginning of its line.
    expect(nearestInColumn(page, item(1, 1, 0), 262, 119)).toEqual({ item: item(1, 1, 0), side: 'start' });
  });
  it('a fast hand that jumped over lines ends on the line it stopped at', () => {
    expect(nearestInColumn(page, item(0, 0, 1), 260, 147)).toEqual({ item: item(0, 3, 2), side: 'end' });
  });
  it('far below the last line or above the first: the whole column there', () => {
    expect(nearestInColumn(page, item(0, 1, 0), 60, 600)).toEqual({ item: item(0, 3, 2), side: 'end' });
    expect(nearestInColumn(page, item(1, 2, 2), 300, 10)).toEqual({ item: item(1, 0, 0), side: 'start' });
  });
  it('a start beside a line is at that line, on the side the mouse moves to', () => {
    expect(startBeside(page, 30, 119, 10)).toEqual({ item: item(0, 1, 0), side: 'start' });
    // Between the columns: to the right the right one, to the left the left one, wherever in the gap.
    for (const x of [252, 262, 272]) {
      expect(startBeside(page, x, 119, 10)).toEqual({ item: item(1, 1, 0), side: 'start' });
      expect(startBeside(page, x, 119, -10)).toEqual({ item: item(0, 1, 2), side: 'end' });
    }
    expect(startBeside(page, 500, 119, 10)).toEqual({ item: item(1, 1, 2), side: 'end' });
    expect(startBeside([], 1, 1, 1)).toBeNull();
  });
  it('between two words or two lines inside the text it stays where it is', () => {
    expect(nearestInColumn(page, item(0, 1, 0), 115, 119)).toBeNull();
    expect(nearestInColumn(page, 999, 115, 119)).toBeNull();
  });
});
