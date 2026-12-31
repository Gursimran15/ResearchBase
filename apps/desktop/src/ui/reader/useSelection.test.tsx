import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { watchSelecting } from './pdf/selecting';
import { useDocSelection } from './useSelection';

function Paper() {
  const ref = useRef<HTMLDivElement>(null);
  const { sel } = useDocSelection(ref);
  return (
    <>
      <div ref={ref}><p data-block-text="b1" data-piece="p1">Some words of a paper</p></div>
      <aside>panel</aside>
      <output>{sel?.quote ?? 'nothing'}</output>
    </>
  );
}
function select() {
  const r = document.createRange();
  r.selectNodeContents(screen.getByText('Some words of a paper').firstChild!);
  getSelection()!.removeAllRanges();
  getSelection()!.addRange(r);
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
afterEach(() => getSelection()!.removeAllRanges());

describe('a selection ends wherever the button is released (U-12)', () => {
  it.each([['the side panel', () => screen.getByText('panel')], ['outside the window', () => document.documentElement]] as const)('over %s', async (_, on) => {
    render(<Paper />);
    fireEvent.mouseDown(screen.getByText('Some words of a paper'));
    select();
    fireEvent.mouseUp(on());
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('Some words of a paper');
  });

  it('a click that began elsewhere is none of its business', async () => {
    render(<Paper />);
    select();
    fireEvent.mouseDown(screen.getByText('panel'));
    fireEvent.mouseUp(screen.getByText('panel'));
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('nothing');
  });
});

describe('the page is filled while text is being selected', () => {
  it('only on the page with the selection, and not after the release', () => {
    const [a, b] = [0, 1].map(() => { const d = document.createElement('div'); d.className = 'textLayer'; d.innerHTML = '<span>text</span>'; document.body.append(d); return d; }) as unknown as [HTMLElement, HTMLElement];
    const ends = [watchSelecting(a), watchSelecting(b)];
    expect(a.lastElementChild).toHaveClass('endOfContent');
    fireEvent.pointerDown(a);
    const r = document.createRange();
    r.selectNodeContents(a.firstElementChild!.firstChild!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
    document.dispatchEvent(new Event('selectionchange'));
    expect([a, b].map((x) => x.classList.contains('selecting'))).toEqual([true, false]);
    expect(document.documentElement).toHaveClass('paper-selecting');
    fireEvent.pointerUp(document.body);
    expect(a).not.toHaveClass('selecting');
    expect(document.documentElement).not.toHaveClass('paper-selecting');
    // A selection change after the release, or a selection no press made, marks no page: the end marker covering the
    // page took the next press beside the text, which then began no selection (R6-5b scenario 5, R6-5c-04).
    document.dispatchEvent(new Event('selectionchange'));
    expect([a, b].map((x) => x.classList.contains('selecting'))).toEqual([false, false]);
    const s = document.createRange();
    s.selectNodeContents(b.firstElementChild!.firstChild!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(s);
    document.dispatchEvent(new Event('selectionchange'));
    expect([a, b].map((x) => x.classList.contains('selecting'))).toEqual([false, false]);
    ends.forEach((f) => f());
    expect(a.querySelector('.endOfContent')).toBeNull();
    a.remove(); b.remove();
  });
});
