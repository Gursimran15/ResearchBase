# Zotero

ResearchBase can import your papers from the Zotero desktop application running on the same computer. It reads Zotero and never writes to it, and it never opens Zotero's database file.

> **Not tried with a real Zotero.** The import is tested with a stand-in built from Zotero's public source, with invented libraries and real files. If your Zotero behaves differently from this page, please report it as an issue at <https://github.com/Gursimran15/ResearchBase/issues>.

## Before you start

- **Zotero 7 or later,** running on this computer. Zotero 6 has no interface for other programs; update it first.
- In Zotero's settings, under *Advanced*, tick *Allow other applications on this computer to communicate with Zotero*. Keep Zotero open while you import.
- Make a backup first: *Settings › Backup and restore › Back up now*.

## Import

*Library › Import › Import from Zotero…* (or *Connect Zotero* at the first start).

1. **Choose what to import.** Pick the *Library*: your own, or a group library you have in Zotero; each library is imported by itself. Tick collections, or *The whole library*. A ticked collection brings the collections below it. Under *Bring along*, choose what comes with the details, and under *Add to*, where it goes: in a project, Zotero's folders are kept; without one, the papers go to your library without Zotero's folders. Then *Preview*.
2. **Allow the folders.** ResearchBase lists the folders the files lie in, with their number of files. Zotero's own storage is ticked; folders of files that Zotero only links to are not, unless you tick them. Nothing in a folder is read before you allow it, and nothing is changed. Choose *Allow and go on*, or *Go on without files*: you can import again later and allow them then.
3. **Decide about papers you may have already.** *Merge the … that match surely* does the clear ones at once. For the others choose *Import as a new paper*, *Leave out* or *Decide later*. What you do not decide waits, and is asked again at the next import. Merging fills only the details the paper in your library lacks, except where its details were guessed from its PDF and not yet checked: then Zotero's replace them.
4. **Import.** You can close the window and go on working. If you stop it, it goes on where it was at the next import, and nothing comes twice.
5. **Read the report.** One line for every entry of Zotero you chose, with what became of it and why. *To look at* shows what is missing, with the reason. *Save as CSV* keeps a copy. The last ten reports are kept under *Import from Zotero*.

## What comes across

- **Details and citation keys,** always. Each record passes the same checks as a record from a BibTeX file: an invalid DOI or arXiv identifier is left out, and over-long fields are cut. The preview says so.
- **PDFs,** copied into ResearchBase; Zotero keeps its own. The same file in two papers is stored once.
- **Further files** of a paper, such as appendices and data.
- **Highlights and notes made on the pages** become your private notes at the same place in the PDF, with their colour. Annotations in web pages or e-books have no place in a PDF and are named in the report, not imported.
- **Notes,** as plain text and private. A note that belongs to no paper becomes a wiki page.
- **Tags,** if you choose them; those Zotero took from catalogues and web pages only if you also tick that.
- **Collections** become folders of the project, empty ones too.
- **A PDF without a record** becomes a paper of its own, with details read from its first page. Check them.

## Citation keys

ResearchBase takes the key Zotero has: from Zotero's own citation key field first, otherwise from a `Citation Key:` line in the *Extra* field, where Better BibTeX and earlier Zotero versions kept it. If both exist and differ, Zotero's field is used and the other is kept as an alias. A key is kept from then on, also when you correct the paper's details.

## Importing again

Zotero is not watched: importing the same again is the update. Nothing comes twice.

- A field changed in Zotero is updated, unless you corrected it in ResearchBase. Your correction is kept, and Zotero's value is shown beside it.
- A note or annotation changed in Zotero is updated, unless you changed it in ResearchBase.
- An item deleted in Zotero, or moved to Zotero's trash, is marked as removed there; the paper and your notes on it stay. This is found only when you import the whole library: from chosen collections, nothing is marked as removed.
- An item whose paper is in ResearchBase's *Trash* is left out unless you restore the paper. One you deleted for good stays away unless you tick it.
- An item moved in Zotero follows within the collections you chose. One moved out of all of them stays in the project.

## What it does not do

- It does not watch Zotero for new items, and it does not send changes back to Zotero.
- Single papers cannot be chosen: only collections or the whole library.
- A library of more than 100,000 entries (items, notes and attachments together) cannot be read at once. Choose some collections instead, or export a BibTeX or RIS file from Zotero and use *Import references*.
- Files on a network drive or another computer are named in the report, not copied. Add such a PDF by hand.
- Group libraries have not been tried with a real Zotero either.

## If something goes wrong

| You see | Do this |
|---|---|
| Zotero is not reachable | Start Zotero, and tick *Allow other applications on this computer to communicate with Zotero* in its settings, under *Advanced*. Then *Check again* |
| Zotero is running, but its local API is off | The same setting. Zotero 6 does not have it: update Zotero |
| Zotero did not answer in time, or answers slowly | It may be busy syncing or indexing. Wait until its sync icon stops, then check again. *Zotero slow? Measure each request* times each request without importing anything, for a report |
| The library changed while it was read | Zotero may be syncing. Wait until it stops, then *Try again*. What was read is kept |
| Files are *Not on this computer* | Zotero has not downloaded them. Open each once in Zotero, then import the same again |
| A file was not copied because it lies on a network drive, or at the top of a drive | Move it into a folder of its own in Zotero, or add the PDF to the paper by hand |

More cases: [TROUBLESHOOTING.md](TROUBLESHOOTING.md#papers-and-pdfs).

## Privacy

The import talks only to Zotero on this computer, and only reads. Nothing leaves the computer. Files are copied only from the folders you allowed. ResearchBase takes whatever answers on Zotero's port on this computer to be Zotero, for records and notes.
