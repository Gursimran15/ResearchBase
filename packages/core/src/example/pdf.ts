import { EXAMPLE_NOTE, EXAMPLE_VENUE, type ExamplePaper } from './papers';

const PAGE = { width: 595, height: 842, left: 72, top: 770, bottom: 78 };
const COLUMN = PAGE.width - 2 * PAGE.left;
/** Letters on a line of body text: Times at 11 points is some 4.7 points wide on average, and a line must never be too long. */
const WRAP = 86;

const literal = (s: string) => `(${s.replace(/[\\()]/g, (c) => `\\${c}`)})`;
const wrapped = (text: string, width: number): string[] => {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + 1 + word.length > width) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, line];
};

/** A paper of the example as a PDF: text in PDF's standard fonts, which the reader brings itself. The same paper always gives the same file. */
export function examplePdf(paper: ExamplePaper): Uint8Array {
  const pages: string[][] = [];
  let page: string[] = [];
  let y = 0;
  const begin = () => {
    page = [];
    pages.push(page);
    y = PAGE.top;
    page.push(`BT /F1 8 Tf 0.45 g ${PAGE.left} ${PAGE.height - 40} Td ${literal(EXAMPLE_NOTE)} Tj ET`);
    page.push(`BT /F1 8 Tf 0.45 g ${PAGE.width / 2} 40 Td (${pages.length}) Tj ET 0 g`);
  };
  const room = (height: number) => { if (y - height < PAGE.bottom) begin(); };
  const line = (text: string, font: string, size: number, x = PAGE.left) => page.push(`BT /${font} ${size} Tf ${x} ${y.toFixed(1)} Td ${literal(text)} Tj ET`);
  const paragraph = (text: string, font: string, size: number, width: number, leading: number) => {
    for (const l of wrapped(text, width)) { room(leading); y -= leading; line(l, font, size); }
  };
  begin();
  paragraph(paper.title, 'F2', 18, 46, 23);
  y -= 4;
  paragraph(paper.authors.map((a) => `${a.given} ${a.family}`).join(', '), 'F1', 12, 80, 16);
  paragraph(`${EXAMPLE_VENUE}, ${paper.year}`, 'F3', 11, 80, 15);
  y -= 8;
  for (const b of paper.body) {
    if (typeof b === 'string' && b.startsWith('# ')) {
      room(60);
      y -= 12;
      paragraph(b.slice(2), 'F2', 13, 70, 17);
      y -= 2;
    } else if (typeof b === 'string') {
      paragraph(b, 'F1', 11, WRAP, 14.5);
      y -= 5;
    } else if ('table' in b) {
      room(40 + b.table.length * 16);
      y -= 8;
      const rule = () => page.push(`0.6 w ${PAGE.left} ${(y - 4).toFixed(1)} m ${PAGE.width - PAGE.left} ${(y - 4).toFixed(1)} l S`);
      b.table.forEach((row, i) => {
        y -= 16;
        row.forEach((cell, k) => line(cell, i ? 'F1' : 'F2', 10, PAGE.left + 4 + Math.round((k * COLUMN) / row.length)));
        if (i === 0 || i === b.table.length - 1) rule();
      });
      y -= 10;
      paragraph(b.caption, 'F3', 10, 90, 13);
      y -= 10;
    } else {
      room(60 + b.bars.length * 24);
      y -= 8;
      const most = Math.max(...b.bars.map(([, v]) => v));
      for (const [label, value] of b.bars) {
        y -= 24;
        line(label, 'F1', 10);
        page.push(`0.15 0.34 0.65 rg ${PAGE.left + 70} ${(y - 4).toFixed(1)} ${((value / most) * 300).toFixed(1)} 15 re f 0 g`);
        line(value.toLocaleString('en'), 'F1', 10, PAGE.left + 78 + Math.round((value / most) * 300));
      }
      y -= 10;
      paragraph(b.caption, 'F3', 10, 90, 13);
      y -= 10;
    }
  }

  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  const kids = pages.map((_, i) => 7 + 2 * i);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`,
    font('Times-Roman'), font('Helvetica-Bold'), font('Times-Italic'),
    `<< /Title ${literal(paper.title)} /Author ${literal(paper.authors.map((a) => `${a.given} ${a.family}`).join(', '))} /Subject ${literal(EXAMPLE_NOTE)} >>`,
    ...pages.flatMap((p, i) => {
      const stream = p.join('\n');
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Contents ${8 + 2 * i} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
    }),
  ];
  let out = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const here = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return here; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}
