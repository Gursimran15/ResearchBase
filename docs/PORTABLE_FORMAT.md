# The portable archive

What is in a ZIP archive that ResearchBase writes, so that another program or a person can use it without ResearchBase (REQ-GEN-10, REQ-EXP-05; decisions D-63 and D-76).

There are two ways to get one:

- **Export > Portable archive (ZIP)**, for the selected papers. Your notes and reading progress go in only when you tick "Include my private notes and reading progress".
- **Settings > Backup and restore > Export everything**, for the whole personal library, with your notes. The PDFs can be left out.

An archive is not encrypted, and it is not a backup: ResearchBase restores a library only from its backups ([BACKUP_AND_RECOVERY.md](BACKUP_AND_RECOVERY.md)). It can import the references again, from any of the files named `references.*` except the Markdown list, or from `researchbase-works.json`.

## The files

All text is UTF-8. The archive's entries are stored without compression.

| File | Content |
|---|---|
| `README.txt` | What is in this archive, for a person |
| `manifest.json` | Which folder and which files belong to which paper |
| `references.bib`, `.ris`, `.csl.json`, `.csv`, `.md` | The papers as BibLaTeX, RIS, CSL-JSON, spreadsheet and Markdown list |
| `researchbase-works.json` | The papers with every bibliographic detail ResearchBase keeps |
| `papers/<paper>/<file>` | The PDFs, as they were imported, byte for byte |
| `papers/<paper>/notes.md` | With notes: what you wrote about the paper |
| `projects.md` | With notes, whole library: projects, folders and the papers in them |
| `wiki/<title>.md` | With notes, whole library: your pages |
| `ideas/<title>.md` | With notes, whole library: your research ideas |
| `tables/<title>.md` | With notes, whole library: your comparison tables |
| `open-problems.md` | With notes, whole library: open problems |
| `notes-on-papers-of-groups.md` | With notes, whole library: your own words about papers shared in your groups |
| `researchbase-records.json` | With notes: every record of the above, for programs |

A file of which there is nothing to say is not written. `<paper>` is the citation key, or the first author and the year, or the title.

Names are made safe for Windows, macOS and Linux: characters that a system refuses become `_`, a part of a path has at most 100 characters, and a name that is taken gets a number, as in `notes (2).md`. The exact title of a page or an idea is in `researchbase-records.json`.

## manifest.json

```json
{
  "format": "researchbase-portable-archive",
  "version": 1,
  "createdAt": "2026-12-19T10:00:00.000Z",
  "papers": [
    {
      "id": "…", "title": "…", "citationKey": "… or null",
      "folder": "papers/muller2024",
      "files": [{ "versionId": "…", "path": "papers/muller2024/paper.pdf", "size": 123, "sha256": "…" }],
      "fileNotIncluded": false
    }
  ]
}
```

`id` is the paper's identifier. `researchbase-records.json` uses it as `workId`. `fileNotIncluded` is true when the paper has no file in the archive, because this computer held none, because a file could not be read, or because the PDFs were left out.

## notes.md

Markdown, in this order, each part only if there is something in it: the paper's title, authors and year; the reading status; the reading history, a line for each event with its day; your reading notes (the five Cs, what you considered, your plan, the rebuild from memory); your annotations in the order of the pages, each with its kind, its page and the marked words as a quotation, followed by your text and replies; what you collected from the paper; under "Compared with other papers", for each comparison the relation, a passage of both papers with its page, why, and your remark; your notes with their dates. Where a passage was not found in a text of its paper, "not found" stands in place of the page: it is then what somebody typed, not a checked quotation.

Your own text is written as you typed it. ResearchBase does not change Markdown characters in it. In quotations of a document, `\` stands before a picture or tag, so that a program that opens the file shows the words and loads nothing.

## Pages

A page's file is plain Markdown that other programs read. A link to a page of the export is a relative link to its file. A link to a paper shows the paper's title, with its DOI where there is one, and the page it names. A part of a paper's page becomes its caption with paper and page; the picture is not in the file. A link to a page that is not in the export stays as its text. Formulas stay as they were written, between `$` or `$$`.

The page as it was written, with links by title (`[[Title]]`) and by paper (`[[paper:…]]`), is in `researchbase-records.json`.

## researchbase-records.json

```json
{ "format": "researchbase-written", "version": 1, "createdAt": "…", "projects": [], "collections": [], … }
```

Identifiers are strings without meaning outside this file and the manifest. Dates are ISO 8601 in UTC.

| List | One entry |
|---|---|
| `projects` | `id`, `name`, `description`, `goal`, `createdAt`, and settings of the project |
| `collections` | A folder: `id`, `projectId`, `parentId` (null at the top), `name` |
| `memberships` | A paper in a project: `workId`, `projectId`, `collectionId` (null: in no folder), `addedAt` |
| `tags` | `id`, `name` |
| `savedSearches` | `id`, `name`, `filter`, `createdAt` |
| `versions` | A file of a paper: `id`, `workId`, `label`, `kind` (`pdf` or `supplement`), `fileName`, `fileHash` (SHA-256), `pages` |
| `annotations` | `id`, `workId`, `anchor`, `category`, `body`, `createdAt`, `replies`, and `confirmedAnchors`: places confirmed in other versions, by version |
| `notes` | `id`, `workId`, `body`, `createdAt`, `origin` (`user`, or `zotero` with the item's key) |
| `readers` | Reading state: `workId`, `status`, `mode`, `lastPiece`, `pieces`, `pass1`, `pass3`, `updatedAt`, and `history`: when it was read, each entry with `at`, `did` (`read`, `mode` or `status`) and `to`. The times are in UTC; `notes.md` names the days as they were on your computer |
| `nuggets` | Collected from a paper: `id`, `workId`, `kind` (`claim`, `method` or `idea`), `text`, `quote`, and, where it was kept from a passage, `versionId` and `at` (`page`, `start`, `end`, counted as in an anchor). `model` names the model whose words it still has |
| `nuggetLinks` | What a nugget, or a paper as a whole, has to do with a project or another paper: `id`, `workId`, `nuggetId` (null: two papers compared as a whole), `target` (`kind`: `project` or `work`, and `id`), `relation` (`fits`, `changes`, `agrees`, `extends` or `contradicts`), `text` (why), `saidOf` (the relation `text` was written for, only where it was changed since), `here` (only of a comparison: the passage of this paper, `text`, and `at` with `versionId`, `page`, `start` and `end` where it was found), `there` (the passage of the other side; a nugget holds that of its own), `thereAt` (where `there` was found, as `at`; without it, it was not found in a text of the other paper), `remark` (your own words) |
| `problems` | `id`, `title`, `whyItMatters`, `status`, `workId`, `nuggetId`, `projectId` |
| `ideas` | `id`, `title`, `status`, `fields` (by name), `linkedWorkIds`, `nuggetIds`, `updatedAt`; `noveltyVerified` and `noveltyCheckedAt`: whether and when you said that you compared it with a literature search; `taken`: which of its words came from a model's answer or a problem, and the papers they are about |
| `tables` | `id`, `title`, `projectId`, `workIds`, `columns` (`id`, `label`), `cells`: by paper and column, each with `text` and `nuggetIds`, `createdAt`, `updatedAt` |
| `mergedPapers` | Papers that were merged into another: `from` and `to`. A page can still name the first |
| `pages` | `id`, `title`, `body`, `tags`, `parentId`, `updatedAt`, `history` (earlier texts) |
| `groupPapers` | `group` (its name), `citation` (`title`, `authors`, `year`, `doi`), `notes`: your own words, each with where you wrote it |

An annotation's `anchor` gives its place: `versionId`, `page` (from 1) and either `quote` with `prefix`, `suffix`, `start` and `end`, or `rect`, a rectangle whose sides are fractions of the page or figure. `start` and `end` count UTF-16 units in the page's text as ResearchBase read it; another program finds the place more surely by `quote`, `prefix` and `suffix`.

Entries can have more fields than this table names. Programs should ignore those they do not know.

## What is not in it

- Papers in Trash, earlier states of records other than pages, settings, and the search index. A backup has them.
- The recent activity, and which Zotero entry a paper came from. A backup has them.
- Anything of a group: its papers, files, discussions and members. Of papers you read there, only your own words and the paper's citation are written. The marked passages belong to the group.
- What an AI model wrote. An answer you saved as a note, or took into your reading notes, is yours and is there. A backup has all answers.
- Sign-ins and keys.

## Libraries with more than 2,000 MB of PDFs

"Export everything" then writes several archives, one after the other:

| File | What it holds |
|---|---|
| `researchbase-library.zip` | Everything described above except the PDFs. Its manifest marks every paper with `fileNotIncluded` |
| `researchbase-library-pdfs-1-of-3.zip` and so on | The PDFs of some papers, with the details of these papers and a manifest that names each file and its digest |

`papers/<paper>/` has the same name in all of them, and `id` in each manifest is the same paper. The files at the top, such as `manifest.json`, are different in each archive, so unpack each into a folder of its own. A paper with several versions can have them in two archives.

## Changes

A change that breaks a reader of these files gets a new `version` in the file it concerns. New files and fields can come without one. This holds from the first release on. Before it, `nuggetId` in `nuggetLinks` became nullable without a new number, because no version had been released.
