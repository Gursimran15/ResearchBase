# Changelog

What changed in each version of ResearchBase, newest first. 1.0.0-rc.4 is the first version published, and the section of each version is also its release notes on GitHub; the earlier candidates were tried only by their owner and are summarised once below.

## 1.0.0-rc.4

A release candidate: a version to try, not yet a final release. The packages are not signed; [INSTALL.md](https://github.com/Gursimran15/ResearchBase/blob/main/docs/INSTALL.md) says what each system asks at the first start.

### Claude Desktop, ChatGPT desktop and your papers

- **Share with AI applications…** on a paper, several papers, a project or a folder. You choose the parts: the details, the abstract, the text, the passages you marked, your notes. A share lasts for this session or until you revoke it.
- **Papers whose status nobody confirmed as public** are shared only when you confirm them in the dialog. The dialog names each one. An unpublished paper, one under review, and one whose status is not known each need their own tick.
- **Settings › AI applications** has:
  - the switch and the connection's state;
  - what is shared, with *Revoke*;
  - *Test connection*, *Papers readable now* and *What was read*;
  - the set-up of each application;
  - *Why can't Claude or ChatGPT see my papers?*, which checks the reasons in order and explains one paper.
- **Claude Desktop** installs ResearchBase's extension (`.mcpb`).
- **ChatGPT desktop and Codex** start the same script, where their settings offer a local (STDIO) MCP server. This was **not tried with a real ChatGPT desktop**, and its settings may accept only servers on the internet.
- **An application finds papers better:**
  - common words are left out of a search;
  - English words are stemmed;
  - partial matches are given, and said to be partial;
  - a fifth tool, `get_notes`, gives your marks in pages.
- The reader says whether AI applications can read the open paper, and why not.

### Eraser, undo and redo

- **Eraser** (`X`): click one of your marks, or drag across several. Another member's mark is never erased.
- **Undo and redo for each paper:** `Ctrl+Z`, `Ctrl+Y`, `Ctrl+Shift+Z` (`Command` on a Mac), and buttons naming the step. A step whose mark was changed elsewhere meanwhile is refused, and says so.
- `Delete` removes the present mark. *Notes › Deleted marks* brings deleted marks back.

### Selecting PDF text reliably

- A page is no longer refused whole when its text is drawn differently from the text ResearchBase read. The pieces are paired one by one.
- Where a selection cannot be matched to the text, it is **marked by area**, line by line, and labelled so. A mark is never placed on a neighbouring cell of a table.
- A selection across pages makes one mark on each page, in one undo step.
- A page with only a picture says so. Recognising text in pictures (OCR) is not built.

### Groups

- **A group server can keep its files in a folder the group already shares:** Google Drive for desktop, OneDrive, Dropbox, a synchronized SharePoint library or a network folder.
  - Every file is encrypted, under a name that says nothing.
  - The database and the key stay on the server's computer.
  - The *Run a server* guide writes the commands.
  - **Not tried with a real storage provider:** ordinary folders stood in for them.
- **Groups kept in a shared folder without a server are not in this version.** Their design is still under review.
- **Research ideas in a group's project:** *Pages, ideas and reading group… › Share an idea…* writes one with the idea template, a status and the project's papers it builds on. Members read, comment on and change it as their roles allow. Your own ideas stay on your computer.
- **Why is it here?** says, for a group's paper on this computer, what is kept, which setting decides, and how to change it. **Why?** says the same for a project or folder, and for papers left out.
- **Tested:** the owner's scenario with three computers' windows and a server, on one computer. The test covered sharing, a restricted viewer, a private project, changes made offline by two people, a deletion meeting a change, reconnection, a member leaving and a computer removed.

### Smaller windows

- **A wide dialog fits a window narrower than itself,** such as on a screen 1024 pixels wide; its buttons stay within reach. Before, the import dialog's buttons could lie past the window's edge.

### Packages and licence

- **ResearchBase is open source**, under the Apache License 2.0 ([LICENSE](https://github.com/Gursimran15/ResearchBase/blob/main/LICENSE), [NOTICE](https://github.com/Gursimran15/ResearchBase/blob/main/NOTICE)).
- **Downloads:**
  - Windows (installer and ZIP);
  - macOS (Apple silicon and Intel);
  - Linux (`.deb` and AppImage);
  - one `SHA256SUMS.txt` for all of them.

  GitHub builds and tests each package before the release.
- **The installation guide** is written for downloads from the release page. On macOS, use *Open Anyway*. The guide gives no command that removes the system's quarantine mark.

### Smaller changes

- A project's AI chip shows the rule that holds: the stricter of yours and the project's. Each AI mode has one name everywhere.
- Sizes read from kB to TB.
- Help's index keeps long guide names whole, and the reader's footer keeps each item whole.

## Before 1.0.0-rc.4

The candidates 1.0.0-rc.1 to rc.3 were not published. They built what rc.4 starts from:

- the library, import, the reader with marks by kind, notes and three-pass reading;
- citations, discovery of related papers, graphs, the wiki and ideas;
- AI that is off until you turn it on, with privacy modes;
- groups on a server of the group's own, with invitations, check codes and selective synchronization;
- backups and recovery, and import from Zotero.
