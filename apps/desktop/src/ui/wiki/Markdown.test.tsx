import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Markdown, parseBlocks } from './Markdown';
import { Tex } from './Tex';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderWithCore } from './testUtils';

describe('parseBlocks', () => {
  it('recognizes headings, lists, code, math, tables, quotes and embeds', () => {
    const b = parseBlocks('# T\n\n- a\n- b\n\n1. x\n\n```\ncode\n```\n\n$$x^2$$\n\n| h | i |\n|---|---|\n| 1 | 2 |\n\n> q\n\n![[paper:w-lattice]]\n\n---\n\ntext\nmore');
    expect(b.map((x) => x.t)).toEqual(['h', 'ul', 'ol', 'code', 'math', 'table', 'quote', 'embed', 'hr', 'p']);
    const p = b[b.length - 1] as { t: 'p'; text: string };
    expect(p.text).toBe('text more');
  });

  it('handles an empty document and an unterminated code fence', () => {
    expect(parseBlocks('')).toEqual([]);
    expect(parseBlocks('```\nopen')).toEqual([{ t: 'code', text: 'open' }]);
  });
});

describe('Markdown', () => {
  it('renders formatting and keeps raw HTML as text', () => {
    const { container } = renderWithCore(<Markdown source={'## Head\n\n**bold** and *it* and `code` <script>alert(1)</script> <img src=x onerror=alert(1)>'} />);
    expect(screen.getByRole('heading', { name: 'Head' })).toBeInTheDocument();
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script>');
  });

  it('shows an escaped sign as itself, and an escaped sign neither opens nor closes markup; the rest is as before (review R4-2-01)', () => {
    const { container } = renderWithCore(<Markdown source={String.raw`\*not em\* and \_not\_ and a\_b\_c, \[\[No\]\], \`no code\`, \$5, \\ and \alpha; but *it* _too_ **bold** a_b and [x\]y](https://example.org) $x$`} onOpenPage={() => {}} />);
    const text = container.textContent!;
    expect(text).toContain(String.raw`*not em* and _not_ and a_b_c, [[No]], ` + '`no code`, $5, \\ and \\alpha; but ');
    expect([...container.querySelectorAll('em')].map((e) => e.textContent)).toEqual(['it', 'too']);
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('code')).toBeNull();
    expect(screen.queryByRole('button', { name: 'No' })).toBeNull();
    expect(screen.getByRole('link', { name: 'x]y' })).toHaveAttribute('href', 'https://example.org');
    expect(container.querySelector('[class*="md-tex"], [class*="md-math"]')).not.toBeNull();
  });

  it('opens wiki links and marks missing pages', () => {
    const onOpenPage = vi.fn();
    renderWithCore(<Markdown source="See [[One-hit wonders]] and [[Nowhere|a ghost]]." onOpenPage={onOpenPage} isMissing={(t) => t === 'Nowhere'} />);
    fireEvent.click(screen.getByRole('button', { name: 'One-hit wonders' }));
    expect(onOpenPage).toHaveBeenCalledWith('One-hit wonders');
    const ghost = screen.getByRole('button', { name: 'a ghost' });
    expect(ghost).toHaveClass('is-missing');
    fireEvent.click(ghost);
    expect(onOpenPage).toHaveBeenLastCalledWith('Nowhere');
  });

  it('opens embedded papers and shows unavailable ones as disabled', () => {
    const onOpenPaper = vi.fn();
    renderWithCore(<Markdown source={'![[paper:w-lattice]]\n\n![[paper:w-does-not-exist]]'} onOpenPaper={onOpenPaper} />);
    const cards = screen.getAllByRole('button');
    expect(cards[0]).not.toBeDisabled();
    fireEvent.click(cards[0]!);
    expect(onOpenPaper).toHaveBeenCalledWith('w-lattice');
    expect(screen.getByText('Paper not available to you').closest('button')).toBeDisabled();
  });

  it('opens a paper at the page a link names', () => {
    const onOpenPaper = vi.fn();
    renderWithCore(<Markdown source={'(*[[paper:w-lattice#p2|p. 2]]*) [[paper:w-lattice#nonsense|it]]\n\n![[paper:w-lattice#p3]]'} onOpenPaper={onOpenPaper} />);
    for (const b of screen.getAllByRole('button')) fireEvent.click(b);
    expect(onOpenPaper.mock.calls).toEqual([['w-lattice', { page: 2 }], ['w-lattice'], ['w-lattice', { page: 3 }]]);
    expect(screen.getByText(/page 3/)).toBeInTheDocument();
  });

  it('draws formulas as elements, and shows the source with the reason where it cannot (REQ-WIKI-02)', async () => {
    const { container } = renderWithCore(<Markdown source={'So $E = mc^2$ holds.\n\n$$\n\\frac{a}{b}\n$$\n\nBad: $\\frac{a$'} />);
    await waitFor(() => expect(container.querySelectorAll('.katex')).toHaveLength(2));
    expect(container.querySelectorAll('math')).toHaveLength(2);
    expect(container.querySelector('.katex-display mfrac')).not.toBeNull();
    const bad = container.querySelector('.is-wrong')!;
    // The reason is there for a screen reader too.
    expect(bad.textContent).toMatch(/^\\frac\{a .*end of input/);
    expect(bad.getAttribute('title')).toMatch(/end of input/);
  });

  it('a formula that was wrong is drawn once it was corrected', async () => {
    const Typed = () => { const [tex, setTex] = useState('\\frac{a'); return <><Tex tex={tex} /><button type="button" onClick={() => setTex('\\frac{a}{b}')}>Correct it</button></>; };
    const { container } = renderWithCore(<Typed />);
    await waitFor(() => expect(container.querySelector('.is-wrong')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Correct it' }));
    await waitFor(() => expect(container.querySelector('mfrac')).not.toBeNull());
    expect(container.querySelector('.is-wrong')).toBeNull();
    expect(container.textContent).not.toContain('end of input');
  });

  it('a formula can open no address, load nothing and set no style; it cannot grow without end', async () => {
    const tex = ['\\href{javascript:alert(1)}{x}', '\\includegraphics{https://a.example/x.png}', '\\htmlStyle{position:fixed}{x}', '\\def\\a{\\a\\a}\\a', 'x'.repeat(5001), `\\def\\b{${'x'.repeat(2000)}}${'\\b'.repeat(1400)}`, '\\newcommand{\\c}{\\c\\c}\\c', '\\global\\let\\d=x'];
    const { container } = renderWithCore(<Markdown source={[...tex.map((t) => `$$${t}$$`), '$$y$$'].join('\n\n')} />);
    await waitFor(() => expect(container.querySelector('.katex')).not.toBeNull());
    expect(container.querySelector('a, img')).toBeNull();
    expect(container.innerHTML).not.toMatch(/position:\s*fixed;/);
    // The others are said to be wrong, not tried for ever: also one that would end, after minutes.
    const why = [...container.querySelectorAll('.is-wrong')].map((x) => x.getAttribute('title'));
    expect(why.filter((x) => x === 'A formula that defines commands of its own is not drawn.')).toHaveLength(4);
    expect(why).toContain('This formula is too long to be drawn.');
  });

  it('a long derivation is drawn (review M37-07)', async () => {
    const line = (i: number) => `x_{${i}} &\\iff \\sum_{k=1}^{n} a_k \\, b_k \\neq 0, \\quad \\dots, \\; \\text{for } i = ${i} \\\\`;
    const { container } = renderWithCore(<Markdown source={`$$\n\\begin{aligned}\n${Array.from({ length: 40 }, (_, i) => line(i)).join('\n')}\n\\end{aligned}\n$$\n\n$$\\left(\\longrightarrow\\right)$$`} />);
    await waitFor(() => expect(container.querySelectorAll('.katex-display')).toHaveLength(2));
    expect(container.querySelector('.is-wrong')).toBeNull();
  });

  it('links, cards and parts lead to the paper a merged one was merged into (review M37-03)', () => {
    const core = new SimulatedCore({ persist: false });
    const snap = { ...core.getSnapshot(), mergedPapers: [{ from: 'w-merged', to: 'w-lattice' }] };
    vi.spyOn(core, 'getSnapshot').mockReturnValue(snap);
    const title = snap.works.find((w) => w.work.id === 'w-lattice')!.work.title;
    const onOpenPaper = vi.fn();
    renderWithCore(<Markdown source={'See [[paper:w-merged#p4|p. 4]].\n\n![[paper:w-merged]]\n\n![[paper:w-merged#p2@0,0,0.5,0.5;v1|Plot]]'} onOpenPaper={onOpenPaper} />, core);
    fireEvent.click(screen.getByRole('button', { name: 'p. 4' }));
    expect(onOpenPaper).toHaveBeenLastCalledWith('w-lattice', { page: 4 });
    fireEvent.click(screen.getAllByRole('button', { name: (n) => n.includes(title) })[0]!);
    expect(onOpenPaper).toHaveBeenLastCalledWith('w-lattice');
    expect(screen.getByRole('figure')).toHaveTextContent(`${title}, page 2`);
  });

  it('names a part of a paper read in a group, which is not in the library', () => {
    const core = new SimulatedCore({ persist: false });
    const snap = core.getSnapshot();
    const one = snap.works.find((w) => w.work.id === 'w-lattice')!;
    vi.spyOn(core, 'getSnapshot').mockReturnValue({ ...snap, groupPapers: [{ ...one, work: { ...one.work, id: 'w-group', title: 'A paper of the group' } }] });
    renderWithCore(<Markdown source="![[paper:w-group#p2@0,0,0.5,0.5;v1|The plot]]" />, core);
    expect(screen.getByRole('figure')).toHaveTextContent('A paper of the group, page 2');
  });

  it('where parts are not drawn, a card names the paper and the page (review M37-05)', () => {
    renderWithCore(<Markdown source="![[paper:w-lattice#p2@0,0,0.5,0.5;v1|The plot]]" parts={false} />);
    expect(screen.queryByRole('figure')).toBeNull();
    expect(screen.getByRole('button', { name: /page 2/ })).toBeDisabled();
  });

  it('an escaped bar stays in its table cell, shown as a bar (review R4-2b-02)', () => {
    const { container } = renderWithCore(<Markdown source={'| a | b |\n|---|---|\n| x \\| y | z |'} />);
    expect([...container.querySelectorAll('tbody td')].map((td) => td.textContent)).toEqual(['x | y', 'z']);
  });

  it('a price is no formula', () => {
    const { container } = renderWithCore(<Markdown source={'It costs $5 and $6, or \\$7 and $8. Not $ x$ either. Nor \\$a + b$.'} />);
    // An escaped dollar shows as the sign itself (review R4-2-01); before, its backslash was shown too.
    expect(container.textContent).toContain('It costs $5 and $6, or $7 and $8. Not $ x$ either. Nor $a + b$.');
    expect(container.querySelector('[class*="md-tex"], [class*="md-math"]')).toBeNull();
  });

  it('a part of a page says why it is not drawn', () => {
    const onOpenPaper = vi.fn();
    renderWithCore(<Markdown source={'![[paper:w-lattice#p2@0,0,0.5,0.5;v1|The plot]]\n\n![[paper:w-none#p2@0,0,0.5,0.5;v1]]'} onOpenPaper={onOpenPaper} />);
    const [first, second] = screen.getAllByRole('figure');
    expect(first).toHaveTextContent(/in the application, not in this demonstration.*The plot/);
    expect(second).toHaveTextContent('This paper is not in your library.');
    fireEvent.click(screen.getByRole('button', { name: /page 2/ }));
    expect(onOpenPaper).toHaveBeenCalledWith('w-lattice', { page: 2, rect: { x: 0, y: 0, w: 0.5, h: 0.5 }, versionId: 'v1' });
  });

  it('renders only https links as anchors', () => {
    const { container } = renderWithCore(<Markdown source="[safe](https://example.org) [bad](javascript:alert(1))" />);
    const anchors = container.querySelectorAll('a');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.getAttribute('href')).toBe('https://example.org');
    expect(anchors[0]!.getAttribute('rel')).toContain('noopener');
  });
});
