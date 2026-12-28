import type { WikiPage } from '../types';
import { backlinks, findPageByTitle, linkMention, missingTargets, pageAndBelow, pagesAbove, parentProblem, parseLinks, renameLinks, linkableTitle, pageTree, titleProblem, unlinkedMentions } from './links';
import { embedPart, partOf, portablePage } from './portable';

const page = (id: string, title: string, body = '', o: Partial<WikiPage> = {}): WikiPage => ({ id, workspaceId: 'ws', title, body, tags: [], parentId: null, audience: { kind: 'private' }, history: [], updatedAt: '', updatedBy: '', serverVersion: 0, ...o });
const in_ = (projectId: string) => ({ audience: { kind: 'project' as const, projectId } });
const ids = (ps: readonly WikiPage[]) => ps.map((p) => p.id);

describe('links between pages (REQ-WIKI-01, REQ-WIKI-03)', () => {
  it('what stands in code is no link and is not rewritten', () => {
    const body = 'See [[Old]] and `[[Old]]`.\n```\n[[Old]]\n```\n[[Old|the `old` one]]\n  ```\n[[Old]]';
    const pages = [page('o', 'Old'), page('a', 'A', body)];
    expect(parseLinks(body).map((l) => [l.target, l.label])).toEqual([['Old', null], ['Old', 'the `old` one']]);
    expect(renameLinks(pages, 'o', 'New')[0]!.body).toBe('See [[New]] and `[[Old]]`.\n```\n[[Old]]\n```\n[[New|the `old` one]]\n  ```\n[[Old]]');
    expect(renameLinks([page('o', 'Old'), page('e', 'E', '![[Old]] and ![[old|as it was]]')], 'o', 'New')[0]!.body).toBe('![[New]] and ![[New|as it was]]');
    expect(backlinks([page('o', 'Old'), page('b', 'B', '`[[Old]]`')], pages[0]!)).toEqual([]);
  });

  it('what stands in a formula is no link either; a link holds what begins inside it, as on the page (review M37-04)', () => {
    const body = 'The code $[[7,1,3]]$ and [[7,1,3]].\n$$\n[[7,1,3]]\n$$\n$$[[7,1,3]]$$\n[[7,1,3|costs $5]] and $6, \\$[[7,1,3]]$';
    expect(parseLinks(body).map((l) => [l.target, l.label])).toEqual([['7,1,3', null], ['7,1,3', 'costs $5'], ['7,1,3', null]]);
    const pages = [page('c', '7,1,3'), page('a', 'A', body), page('f', 'F', '$[[7,1,3]]$')];
    expect(renameLinks(pages, 'c', 'Steane').map((p) => [p.id, p.body])).toEqual([['a', 'The code $[[7,1,3]]$ and [[Steane]].\n$$\n[[7,1,3]]\n$$\n$$[[7,1,3]]$$\n[[Steane|costs $5]] and $6, \\$[[Steane]]$']]);
    expect([ids(backlinks(pages, pages[0]!)), missingTargets([pages[2]!], pages[2]!)]).toEqual([['a'], []]);
  });

  it('a block of formulas on one line is none, and a label over two lines stays as it was written', () => {
    expect(parseLinks('$$ [[A]] $$')).toEqual([]);
    const pages = [page('a', 'A'), page('b', 'B', '[[A|two\n`words`]]')];
    expect(renameLinks(pages, 'a', 'C').map((p) => p.body)).toEqual(['[[C|two\n`words`]]']);
  });

  it('a title of an older library that no link can hold is not offered to be linked', () => {
    const pages = [page('o', 'C# and [x]'), page('a', 'A', 'On C# and [x] here')];
    expect(unlinkedMentions(pages, pages[0]!)).toEqual([]);
    expect(linkMention('On C# and [x] here', 'C# and [x]')).toBeNull();
  });

  it('reads a page again only when it changed', () => {
    let read = 0;
    const counted = (i: number): WikiPage => Object.defineProperty(page(`p${i}`, `P ${i}`), 'body', { get: () => { read++; return `[[P ${i + 1}]]`; } });
    const pages = Array.from({ length: 50 }, (_, i) => counted(i));
    expect(ids(backlinks(pages, pages[3]!))).toEqual(['p2']);
    read = 0;
    const next = pages.map((p, i) => (i === 7 ? counted(7) : p));
    expect(ids(backlinks(next, next[8]!))).toEqual(['p7']);
    expect(read).toBe(1);
  });

  it('a page is no backlink of itself, the first of two shared titles is meant, and only pages of the same readers can stand above', () => {
    const pages = [page('a', 'A', '[[A]] [[S]]'), page('s1', 'S', '', in_('x')), page('s2', 'S', '', in_('y')), page('b', 'B')];
    expect(backlinks(pages, pages[0]!)).toEqual([]);
    expect([ids(backlinks(pages, pages[1]!)), ids(backlinks(pages, pages[2]!))]).toEqual([['a'], []]);
    expect(ids(pagesAbove(pages, pages[0]!))).toEqual(['b']);
  });

  it('is asked about thousands of pages without reading all of them each time (review M37-02)', () => {
    const many = Array.from({ length: 3_000 }, (_, i) => page(`p${i}`, `Page ${i}`, `${'Words of a page. '.repeat(60)} [[Page ${i + 1}]] $x$`, i ? { parentId: `p${i - 1}` } : {}));
    const at = Date.now();
    for (const p of many) backlinks(many, p);
    for (const p of many) findPageByTitle(many, p.title);
    expect(ids(backlinks(many, many[7]!))).toEqual(['p6']);
    expect(pageAndBelow(many, 'p0').size).toBe(3_000);
    expect(pagesAbove(many, many[5]!)).toHaveLength(5);
    expect(Date.now() - at).toBeLessThan(4_000);
  });

  it('a link leads to pages the same people see; one’s own pages lead to shared ones too', () => {
    const [mine, theirs, other] = [page('m', 'Plan'), page('t', 'plan', '', in_('p1')), page('o', 'Only there', '', in_('p2'))];
    const pages = [theirs, mine, other, page('x', 'X', '[[Plan]] [[Only there]]'), page('y', 'Y', '[[Plan]] [[Only there]] [[X]]', in_('p1'))];
    expect(findPageByTitle(pages, 'PLAN ')!.id).toBe('m');
    expect(findPageByTitle(pages, 'Plan', in_('p1').audience)!.id).toBe('t');
    expect([ids(backlinks(pages, mine)), ids(backlinks(pages, theirs)), ids(backlinks(pages, other))]).toEqual([['x'], ['y'], ['x']]);
    // What only the writer has is missing on a shared page.
    expect(missingTargets(pages, pages[4]!)).toEqual(['Only there', 'X']);
    expect(missingTargets(pages, pages[3]!)).toEqual([]);
    expect(renameLinks(pages, 'm', 'Plans').map((p) => [p.id, p.body])).toEqual([['x', '[[Plans]] [[Only there]]']]);
  });

  it('a link to a paper is none to a page of an older library that is called like it', () => {
    const pages = [page('p', 'paper:w1'), page('a', 'A', 'See [[paper:w1]].')];
    expect(backlinks(pages, pages[0]!)).toEqual([]);
    expect(renameLinks(pages, 'p', 'New')).toEqual([]);
  });

  it('a rename also changes what the page says of itself, and nothing that is called alike', () => {
    const pages = [page('a', 'Cache', 'On [[cache]] and [[Cache#top|it]], not [[Cache size]] or [[paper:cache]].')];
    expect(renameLinks(pages, 'a', 'Caches')[0]!.body).toBe('On [[Caches]] and [[Caches#top|it]], not [[Cache size]] or [[paper:cache]].');
    expect(renameLinks(pages, 'gone', 'x')).toEqual([]);
  });

  it('a mention is the title as words of its own, outside code, formulas, addresses and links', () => {
    expect(linkMention('`Cache` $Cache$ [Cache](https://a.example/Cache) [[Other|Cache]] caches, a cache. Cache', 'Cache')).toBe('`Cache` $Cache$ [Cache](https://a.example/Cache) [[Other|Cache]] caches, a [[Cache|cache]]. Cache');
    expect(linkMention('The Cache (v2.0) works', 'Cache (v2.0)')).toBe('The [[Cache (v2.0)]] works');
    expect(linkMention('LRU-K is', 'LRU-K')).toBe('[[LRU-K]] is');
    expect(linkMention('caches', 'Cache')).toBeNull();
    expect(linkMention('It is so', 'It')).toBeNull();
    const pages = [page('c', 'Cache'), page('a', 'A', 'A cache'), page('b', 'B', 'Caches'), page('d', 'D', 'A cache and [[Cache]]'), page('s', 'S', 'A cache', in_('p1'))];
    // A shared page cannot link to one that only the writer has.
    expect(ids(unlinkedMentions(pages, pages[0]!))).toEqual(['a']);
  });

  it('a title can be written in a link and stands once for the same people', () => {
    const pages = [page('a', 'Cache'), page('b', 'Cache', '', in_('p1'))];
    for (const t of ['a|b', 'a#b', 'a]', '[a', 'paper:x', 'a\nb', '  ']) expect(titleProblem(pages, pages[0]!, t)).toBeTruthy();
    expect(titleProblem(pages, { audience: { kind: 'private' } }, ' cache')).toBe('A page with this title already exists. Choose another title.');
    expect(titleProblem(pages, pages[0]!, 'CACHE')).toBeNull();
    expect(linkableTitle('paper: C# and [x|y]\nrest')).toBe('C and x y rest');
    expect(titleProblem(pages, pages[0]!, linkableTitle('paper: paper:C# [1]'))).toBeNull();
    expect(titleProblem(pages, { audience: { kind: 'project', projectId: 'p2' } }, 'Cache')).toBeNull();
  });
});

describe('a page’s place (REQ-WIKI-02)', () => {
  const pages = [page('a', 'A'), page('b', 'B', '', { parentId: 'a' }), page('c', 'C', '', { parentId: 'b' }), page('d', 'D', '', { parentId: 'gone' }), page('s', 'S', '', in_('p1'))];
  it('is under another page of the same people, never in a circle', () => {
    expect(pageAndBelow(pages, 'a')).toEqual(new Set(['a', 'b', 'c']));
    expect(parentProblem(pages, pages[0]!, null)).toBeNull();
    expect(parentProblem(pages, pages[2]!, 'a')).toBeNull();
    expect(parentProblem(pages, { audience: { kind: 'private' } }, 'c')).toBeNull();
    for (const to of ['a', 'c', 'gone', 's']) expect(parentProblem(pages, pages[0]!, to)).toBeTruthy();
  });
  it('every page is found from the top, also one whose place is lost', () => {
    const circle = [...pages, page('x', 'X', '', { parentId: 'y' }), page('y', 'Y', '', { parentId: 'x' })];
    expect(pageTree(circle).map((x) => [x.page.id, x.depth])).toEqual([['a', 0], ['b', 1], ['c', 2], ['d', 0], ['s', 0], ['x', 0], ['y', 1]]);
    expect(pageTree(circle, (p) => p.id === 'c' || p.id === 'd').map((x) => x.page.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(pageTree([page('2', 'b'), page('1', 'A')]).map((x) => x.page.id)).toEqual(['1', '2']);
    expect(pageAndBelow(circle, 'x')).toEqual(new Set(['x', 'y']));
  });
});

describe('parts of a paper, and pages for other programs (REQ-WIKI-04, REQ-WIKI-05)', () => {
  it('a part is written and read again', () => {
    const part = { page: 3, rect: { x: 0.12345678, y: 0, w: 0.5, h: 1 }, versionId: '0192-ab' };
    const line = embedPart('w-1', part, 'Figure [2]: a | b\nand `c`');
    expect(line).toBe('![[paper:w-1#p3@0.1235,0,0.5,1;0192-ab|Figure 2 : a b and c]]');
    const l = parseLinks(line)[0]!;
    expect([l.embed, l.target, l.label]).toEqual([true, 'paper:w-1', 'Figure 2 : a b and c']);
    expect(partOf(l.fragment)).toEqual({ ...part, rect: { ...part.rect, x: 0.1235 } });
    expect(embedPart('w', { ...part, rect: { x: 0, y: 0, w: 1, h: 1 } }, ' ')).toBe('![[paper:w#p3@0,0,1,1;0192-ab]]');
  });
  it.each([['p2', { page: 2 }], ['p0', null], ['fig2', null], [null, null], ['p1@0,0,0,1', null], ['p1@0.6,0,0.5,1', null], ['p1@0,0,1', null], ['p1@9,9,9,9', null], ['p1@0,0,1,1;a b', null]])('%s', (f, is) => expect(partOf(f)).toEqual(is));

  it('links become Markdown links, papers their names; code stays', () => {
    const out = (b: string) => portablePage(b, {
      page: (t) => (t === 'Cache (v2)' ? 'Cache (v2).md' : null),
      paper: (id) => (id === 'w' ? { title: 'On [caches]' } : id === 'd' ? { title: 'With DOI', doi: '10.1/a(b)' } : null),
    });
    expect(out('[[Cache (v2)|it]] ![[Cache (v2)]] [[Gone]] `[[Gone]]`')).toBe('[it](Cache%20%28v2%29.md) [Cache (v2)](Cache%20%28v2%29.md) Gone `[[Gone]]`');
    expect(out('[[paper:w]], [[paper:w#p2|p. 2]]')).toBe('“On \\[caches\\]”, p. 2 (“On \\[caches\\]”)');
    expect(out('[[paper:d#p2|p. 2]] and [[paper:none]]')).toBe('[p. 2](https://doi.org/10.1/a%28b%29) and a paper that is not here');
    expect(out('![[paper:w#p3@0,0,1,1;v|The plot]]')).toBe('The plot (“On \\[caches\\]”, page 3)');
  });
});

describe('escaped signs in a page (review R4-2-01)', () => {
  it('an escaped bracket makes no link, and an escaped backtick hides no mention', () => {
    expect(parseLinks(String.raw`\[\[Evil\]\] and [[Real]]`).map((l) => l.target)).toEqual(['Real']);
    expect(linkMention(String.raw`a \`quote about Lattice methods\` here`, 'Lattice methods')).not.toBeNull();
  });

  it('a link after an escaped bracket is no link: the page shows it as text (review R4-2b-02)', () => {
    expect(parseLinks(String.raw`\[[Shown as text]] then [[Real]]`).map((l) => l.target)).toEqual(['Real']);
    // An escaped backslash, then a link: a link, as on the page shown.
    expect(parseLinks(String.raw`\\[[Real]]`).map((l) => l.target)).toEqual(['Real']);
  });
});
