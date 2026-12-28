import { foldersOf, isBelow, localPath, samePath, storageOf } from './zoteroFiles';

describe('files that Zotero names (ADR 0042)', () => {
  it('are plain paths on this computer', () => {
    expect(localPath('file:///C:/Users/Ana/Zotero/storage/ABCD1234/Two%20words.pdf')).toEqual({ path: 'C:/Users/Ana/Zotero/storage/ABCD1234/Two words.pdf' });
    expect(localPath('file:///home/ana/Zotero/storage/ABCD1234/%C3%89tude.pdf')).toEqual({ path: '/home/ana/Zotero/storage/ABCD1234/Étude.pdf' });
    expect(localPath('file://localhost/home/ana/a.pdf')).toEqual({ path: '/home/ana/a.pdf' });
  });

  it.each([
    ['another computer', 'file://server/share/a.pdf'], ['another computer, by slashes', 'file:////server/share/a.pdf'], ['another computer, encoded', 'file:///%5C%5Cserver/share/a.pdf'],
    ['a device', 'file:////./C:/a.pdf'], ['the long form of a path', 'file:////%3F/C:/a.pdf'],
  ])('refuses %s', (_what, url) => expect(localPath(url)).toEqual({ refused: 'network' }));

  it.each([
    ['a step upwards', 'file:///C:/Zotero/storage/ABCD1234/../../x.pdf'], ['an encoded step upwards', 'file:///C:/Zotero/storage/ABCD1234/%2e%2e%5C..%5Cx.pdf'],
    ['a stream within a file', 'file:///C:/Zotero/a.txt:b.pdf'], ['the name of a device', 'file:///C:/Zotero/NUL.pdf'], ['a name that Windows shortens', 'file:///C:/Zotero/a.pdf.'],
    ['a control character', 'file:///C:/Zotero/a%00.pdf'], ['a broken code', 'file:///C:/Zotero/a%ZZ.pdf'], ['a web address', 'https://example.org/a.pdf'], ['nothing', ''], ['an empty part', 'file:///C:/Zotero//a.pdf'],
  ])('refuses %s', (_what, url) => expect(localPath(url)).toEqual({ refused: 'not-a-file' }));

  it('stored files lie in the folder of their own key', () => {
    expect(storageOf('C:/Z/storage/ABCD1234/a.pdf', 'ABCD1234')).toBe('C:/Z/storage');
    expect(storageOf('C:/Z/storage/ABCD1234/a.pdf', 'WXYZ9876')).toBeNull();
    expect(storageOf('C:/Z/storage/ABCD1234/deeper/a.pdf', 'ABCD1234')).toBeNull();
    expect(storageOf('C:/Users/Ana/Documents/ABCD1234/a.pdf', 'ABCD1234')).toBeNull();
  });

  it('compares folders whole, and on Windows without regard to case', () => {
    expect(isBelow('c:/papers/x/a.pdf', 'C:/Papers')).toBe(true);
    expect(isBelow('C:/Papers2/a.pdf', 'C:/Papers')).toBe(false);
    expect(isBelow('/papers/a.pdf', '/Papers')).toBe(false);
    expect(samePath('C:/A/b.pdf', 'c:/a/B.pdf')).toBe(true);
  });

  it('names the folders of linked files, each file once, and never a whole drive', () => {
    expect(foldersOf(['D:/Papers/a.pdf', 'D:/Papers/b.pdf', 'D:/Papers/old/c.pdf', 'E:/More/d.pdf'])).toEqual([{ path: 'D:/Papers', files: 3 }, { path: 'E:/More', files: 1 }]);
    const many = foldersOf(Array.from({ length: 40 }, (_, i) => `D:/Papers/by year/${i}/a.pdf`));
    expect(many).toEqual([{ path: 'D:/Papers/by year', files: 40 }]);
    const shallow = foldersOf(Array.from({ length: 30 }, (_, i) => `D:/${i}/a.pdf`));
    expect(shallow.every((f) => f.path !== 'D:')).toBe(true);
    expect(shallow.reduce((n, f) => n + f.files, 0)).toBe(30);
  });

  it('a file at the top of a drive makes no folder, and takes no other folder with it (M52-03)', () => {
    expect(foldersOf(['D:/a.pdf', 'D:/Papers/b.pdf'])).toEqual([{ path: 'D:/Papers', files: 1 }]);
    expect(foldersOf(['/a.pdf', '/home/b.pdf', '/home/ana/c.pdf'])).toEqual([{ path: '/home/ana', files: 1 }]);
    expect(foldersOf(['D:/a.pdf'])).toEqual([]);
  });
});
