/// <reference types="node" />
/**
 * Invented material for the tutorials: PDFs and a reference file whose papers, authors and venues do not exist. Each
 * PDF says so on its first page. Written beside the actor's data folder, never into the library itself.
 */
import fs from 'node:fs';
import path from 'node:path';
import { syntheticPdf } from '../../../packages/core/src/testing';

export const NOTE = 'Invented for the ResearchBase tutorials. No such authors, venue or results exist.';

export const PAPERS = [
  {
    file: 'shared-margins.pdf', title: 'Shared Margins: Annotating Papers Together in Small Groups', author: 'Nora Invent; Omar Madeup', year: 2024,
    body: ['Abstract', 'We study how five reading groups annotate the same papers over one term.', 'Groups that agree on a few kinds of mark disagree less about what a paper claims.', 'Method', 'Each group read six papers and marked claims, evidence and open questions.'],
  },
  {
    file: 'quiet-sync.pdf', title: 'Quiet Sync: Exchanging Notes Only When Asked', author: 'Petra Sample; Quinn Fictive', year: 2023,
    body: ['Abstract', 'A notebook that exchanges changes only when its owner asks loses nothing offline.', 'We compare asking each time with exchanging every minute.', 'Results', 'Asking each time sent four times fewer messages with no lost edits.'],
  },
  {
    file: 'reading-in-passes.pdf', title: 'Reading in Passes: How Far to Read Before Deciding', author: 'Rhea Example', year: 2022,
    body: ['Abstract', 'Most papers can be judged after a first pass of five minutes.', 'A second pass finds the evidence; a third checks the method in detail.', 'Discussion', 'Readers who decided after the first pass were right four times in five.'],
  },
] as const;

export const BIBTEX = `@inproceedings{madeup2021tags,
  title = {Tags or Folders? How Readers Find Papers Again},
  author = {Madeup, Omar and Invent, Nora},
  booktitle = {Invented Workshop on Examples},
  year = {2021}
}

@article{fictive2020citations,
  title = {Citation Keys That Stay Put},
  author = {Fictive, Quinn},
  journal = {Invented Journal of Examples},
  volume = {3},
  pages = {1--9},
  year = {2020}
}
`;

export function writeMaterials(dir: string): { pdfs: string[]; folder: string; bibtex: string } {
  fs.mkdirSync(dir, { recursive: true });
  const pdf = (p: (typeof PAPERS)[number]) => syntheticPdf([[p.title, p.author.replace(/;/g, ','), `${p.year}`, NOTE, '', ...p.body], ['Second page of an invented paper.']], { title: p.title, author: p.author });
  const pdfs = PAPERS.slice(0, 2).map((p) => { const f = path.join(dir, p.file); fs.writeFileSync(f, pdf(p)); return f; });
  const folder = path.join(dir, 'reading-group-folder');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, PAPERS[2].file), pdf(PAPERS[2]));
  const bibtex = path.join(dir, 'references.bib');
  fs.writeFileSync(bibtex, BIBTEX);
  return { pdfs, folder, bibtex };
}
