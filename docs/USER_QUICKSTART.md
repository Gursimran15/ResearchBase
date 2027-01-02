# Quick start

For version 1.0.0-rc.7. Names in *italics* are what you see on the screen. The full guide, also inside the application under *Help*: [USER_GUIDE.md](USER_GUIDE.md). Each section says how it was checked:

- **Tested in the app:** an automated test (a "window test") does it in the real application's window, built from the same code.
- **Tested with a stand-in:** the same, with a program on the same computer answering in place of the outside service.
- **Tested without the window:** tests of the screen and of the core, but no test in the real application.
- **Not tried:** nobody did it.

The tests behind each section are named at the end, in [How each section was tested](#how-each-section-was-tested).

> **Back up first:** *Settings › Backup and restore › Back up now*, and again before a large import or many merges.
>
> **Then know these four things.**
> 1. **Check details before you cite.** ResearchBase reads details from the PDF's first pages and never invents them, but about one author list in eight is not exactly right (measured on 156 published papers it had not seen). *Look up details…* corrects much of this; check what you cite.
> 2. **Mark unpublished work as *Unpublished*.** Until you confirm that a paper is published, its text and its title go nowhere outside this computer. A DOI or arXiv identifier read from it may still be looked up, or searched around once you ask; *Unpublished* keeps that here too.
> 3. **Outside services were tried with stand-ins.** The automated tests never contact Crossref, OpenAlex, arXiv, AI models, OneDrive, SharePoint, Cloudflare or a real Zotero. (The scholarly services were asked live once during development; see [USER_GUIDE.md](USER_GUIDE.md#find-new-papers).) If a real service behaves differently from this guide, please report it.
> 4. **Your personal library is not synchronized between your computers.** Groups are; for your own library use backups.

## Papers

### Import PDFs (tested in the app)

*Library › Import › Import PDFs…* (or *Import a folder…*), choose the files. Each paper says *check details* until you have checked it. A PDF whose paper is in your library already without a file: open that paper's details, *Files › Add the PDF…*.

### Check and correct details (tested in the app)

- **Many at once:** *Check them in a table…* above the list. Correct, tick the rows, *Save*.
- **One paper:** *Edit details*. The fields follow the type: article, conference paper, chapter, book, thesis, report, preprint and others, with volume, pages, publisher and editors where they belong.
- **Publication status:** *Unpublished*, *Under review* or *Published*. Tick papers, *Publication status…*.
- **Citation key:** stored at the first save, and kept from then on, also when details are corrected. A key 1.0.0-rc.1 exported is kept as an earlier key.

### Look up details online (tested with a stand-in)

Tick papers, *Look up details…*. The list shows what would be sent: identifiers are public, titles of unconfirmed papers are not ticked, and drafts never go. *Fill in what is missing or unchecked*, look at the rows, *Save*. A record that may be another version of the paper (a preprint, a supplement) is marked, and its venue and type are not taken over at once.

### Merge two records of one paper (tested without the window)

*Duplicates*, or tick any two papers, then *Merge*. Choose field by field. The notes on the passes of the other record become a note of the kept one, and *Unpublished* on either record is kept. The other record goes to *Trash*; restoring it undoes the merge.

### Trash (tested in the app; taking a paper out of a project, without the window)

*Move to Trash*, then *Undo* or `Ctrl+Z`. In *Trash*: tick several, *Restore*; *Delete for good…* or *Empty Trash…* names first what goes. To take a paper out of one project or folder only: open it, tick the paper, *Remove from this project* or *Remove from this folder*.

### Projects and export (tested in the app)

*Projects › New project*; folders inside; *Add to…* from the Library. Select papers, *Export BibTeX or TeX*. A key that may mean more than one paper is shown in the Library with *Decide…*.

## Reading and marking (tested in the app)

Double-click a paper. Above it: *Select, Highlight, Underline, Note, Region, Eraser*, and *Undo* and *Redo*.

- Select text: buttons appear at the selection, and the right mouse button offers the same. Letting go of the mouse beside the page keeps the selection.
- Choose a tool first to mark many passages in a row; `Esc` ends it.
- Kinds: research question, claim, evidence, assumption, note, and kinds of your own (*Settings › Appearance*). Click a mark to change its kind, colour or note, or delete it.
- *Eraser* (`X`): click one of your marks, or drag across several. `Ctrl+Z` and `Ctrl+Y` undo and redo the changes of marks in the paper you are reading, each paper on its own.
- *Region* marks a figure, table or equation.
- `H`, `U`, `N`, `R`, `1`–`4`, `.` and `,`, `Ctrl+\`: every listed shortcut does what it says (`?` lists them).

## AI (tested with a stand-in)

*Settings › AI and privacy*, tick *AI features enabled*, choose where the model runs; each choice says what it costs and where the text goes.

- **On this computer:** install Ollama or LM Studio and a model, start it, then *Look for a model on this computer* and pick a model. *Save and check* must say *The model answers*. Not tried with a real Ollama or LM Studio.
- **A cloud service with your own key:** its address (for Claude `https://api.anthropic.com/v1`), the model and the key. Each request may cost money, and the preview says so before it is sent. Not tried with a real service.
- **A ChatGPT or Claude subscription cannot be used.** Anthropic does not allow other programs to use a Claude subscription, and a ChatGPT plan cannot be used yet either.

Open a paper, tab *Ask*, type, *Ask*. *Before it is sent* shows the whole text and where it goes.

### Your papers in Claude Desktop or ChatGPT desktop (tested in the app, with a stand-in for the AI application)

ResearchBase can let an AI application on this computer read papers you choose, while ResearchBase is open. It sends nothing itself; what the application reads goes to its provider under your plan's terms.

1. *Settings › AI applications*, tick *Share with AI applications on this computer*.
2. In the Library, select papers (or open a project or folder), then *Share with AI applications…* on the right-click menu or the actions. Choose what may be read; a paper whose status is not confirmed public needs your tick. The reader then says *AI applications can read it*, *Shared with AI applications, not readable now* (with why), or *Not shared with AI applications*.
3. Set up the application, under *Set up an application*:
   - **Claude Desktop:** *Save the extension…*, then double-click the saved `researchbase.mcpb` (or Claude Desktop › Settings › Extensions › Advanced settings › *Install Extension…*).
   - **ChatGPT desktop:** *Prepare the script*, then paste the fields shown into ChatGPT desktop's settings for a local (STDIO) MCP server. Not tried with a real ChatGPT desktop: if its settings offer only servers on the internet, it cannot use this. Codex is set up from the same place.
4. *Test connection* checks ResearchBase's side; *Last request* shows when the application has asked. *Why can't Claude or ChatGPT see my papers?* goes through what to check. *Revoke* ends a share.

Not tried with a real Claude Desktop either: the test runs the same script as the applications would.

## Zotero (tested with a stand-in)

In Zotero: *Settings › Advanced*, tick *Allow other applications on this computer to communicate with Zotero*, keep Zotero open. In ResearchBase: *Import › Import from Zotero…*, tick collections or *The whole library*, tick the folders whose files may be copied, decide about papers you may have, read the report. Folders, PDFs, notes, tags, keys and annotations come along. ResearchBase never writes to Zotero. Not tried with a real Zotero.

## Wiki, graph and discovery (tested in the app; discovery with a stand-in)

- **Wiki:** *Link*, or two square brackets, links pages and papers.
- **Graph** in the left bar: who cites whom among your papers, without a network.
- **Discover:** asks before the first search of each kind; nothing stays unless you add it.

## Groups

A group works through a folder your storage provider already shares (no server), or through a group server. You can be in groups of both kinds.

### A group in a shared folder (tested in the app, with a stand-in for the provider)

- **Create:** make a new, empty folder in Google Drive, OneDrive, a SharePoint library you sync, another synchronized folder or a network folder. *Sync and storage › Create a group in a shared folder*, choose your provider, the group's name and yours, *Choose the folder and create*. Keep the recovery code it shows, on paper. Share the folder with each person in your provider, with edit access, then *Make an invitation* and send the code (`rbg1.…`) by email or chat.
- **Join:** accept the shared folder in your provider so that it is on your computer and available offline. *Sync and storage › Join a group in a shared folder*, paste the code, type your name, *Choose the folder and ask to join*, and read the check code to the person who invited you, by phone or in person. They approve you under *Requests to join…*.
- **Another computer of yours:** on a computer already in the group, *Add another of my computers…* › *Make a code for my other computer*. On the new one, *Join a group in a shared folder* with that code: it joins as you, not as a new member. Approve it under *Requests to join…* with the check code it shows.

This is **trusted shared-folder mode**: each computer checks what the others wrote, and anyone who has the folder and a member's computer can read what that member reads. Every step, each provider, and the limits: [SHARED_FOLDER_GROUPS.md](SHARED_FOLDER_GROUPS.md). By hand it has been tried only with Google Drive, with the previous version (1.0.0-rc.6): the author created a group in a shared Google Drive folder on one Windows computer and joined it from a second. OneDrive, SharePoint, other synchronized folders and network shares have not been tried yet.

### Join a group on a server (tested with a stand-in)

*Sync and storage › Join with an invitation*, paste the link, *Continue*, and check the server's name with the person who gave it. Then one of two things happens, depending on the server:

- **A server with a sign-in provider:** *Sign in and join*; your browser opens. If the invitation named you, you are in; otherwise an administrator approves you.
- **A server without one** (*no account anywhere else is needed*): type your name as the group will see it and *Join*. The group shows *Waiting for approval* and a **check code** of sixteen digits. Read it out to the administrator, by phone or in person, not in the same message as the invitation. They type it under *Members and projects… › Approve…*, and you are a member at your next exchange. A wrong code is refused.

*Why is it here?* (a paper selected in the group's library) says what this computer keeps of it and why. A group whose server keeps its files in a shared Google Drive, OneDrive or Dropbox folder is joined in the same way: the folder belongs to the server, not to you ([SELF_HOSTING.md](SELF_HOSTING.md)).

### Create, or run a server yourself (tested in the app)

*Sync and storage › Create a group on a server*. *Does somebody run a group server for you?*

- **Yes:** its address and the group's name, *Continue*, *Sign in and create*.
- **No, I want to run one › Only this computer, to try it:** install Node.js 22.13 or later; copy the command shown and run it in PowerShell; keep its window open. *Check the server*, then the group's name and *Sign in and create*; the browser asks for the code the server printed. A window test followed exactly these steps.
- **No › At Cloudflare, prepared by ResearchBase:** ResearchBase prepares a folder; you run its one script once with your Cloudflare account. No sign-in provider; members join with an invitation link ([CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md)). Tried on Cloudflare's emulator only.
- **No › On a computer of the group, prepared by ResearchBase:** a folder with the server and its settings, for a computer that is always on, with an `https` address ([SELF_HOSTING.md](SELF_HOSTING.md)). No sign-in provider.
- **No › Several computers, with a sign-in provider I have:** a sign-in provider, an address with a certificate, and who may create groups; the commands appear filled in. Not tried with a real provider, Caddy or certificate.

Then *Members and projects…* beside the group: *New project*, *Make an invitation*.

## OneDrive (tested with a stand-in)

It keeps encrypted copies of your backups and nothing else. If ResearchBase brings its own registration at Microsoft, *Settings › Zotero and Microsoft* says so and you only sign in. **This version brings none yet**, so someone must register an application at Microsoft and give you its identifier ([MICROSOFT_SETUP.md](MICROSOFT_SETUP.md)). Then: *Sign in with Microsoft…*, *Save the backup key…* to a place outside OneDrive, *Back up and copy now*.

## Protect your work (tested in the app)

*Settings › Backup and restore › Back up now*. ResearchBase reminds you after 14 days without one. A backup lies in the data folder; choose a folder on another disk there, and each backup is copied to it, encrypted, with a key file you keep elsewhere. *Restore…* puts a backup back; the library it replaces is kept.

## How each section was tested

The automated tests behind each section. Files ending in `.spec.ts` are window tests, which drive the real application's window; the others test the screen or the core without it.

| Section | How | Tests |
|---|---|---|
| Import PDFs | In the app | `app.spec.ts`, `details.spec.ts` |
| Check and correct details | In the app | `details.spec.ts` |
| Look up details online | With a stand-in for the services | `lookup.spec.ts`, `discovery.spec.ts` |
| Merge two records of one paper | Without the window | `mergeWorks.test.ts`, `status.test.tsx` |
| Trash | In the app; taking a paper out of a project without the window | `trash.spec.ts` |
| Projects and export | In the app | `workspace.spec.ts`, `app.spec.ts` |
| Reading and marking | In the app | `marks.spec.ts`, `selection.spec.ts`, `reader.spec.ts`, `history.spec.ts` |
| AI | With a stand-in for the model | `ai.spec.ts`, `AiProvider.test.tsx` |
| Your papers in Claude Desktop or ChatGPT desktop | In the app; the test runs the same script as such an application would, not the real application | `serve.spec.ts` |
| Zotero | With a stand-in: a synthetic Zotero | `zotero.spec.ts` |
| Wiki and graph | In the app | `wiki.spec.ts`, `graph.spec.ts` |
| Discovery | With a stand-in for the services | `discovery.spec.ts` |
| A group in a shared folder | In the app, with a stand-in for the provider | `folderGroups.spec.ts`, `folderScenario.spec.ts` |
| Join a group on a server | With a stand-in | `groups.spec.ts`, `groupKeys.spec.ts` |
| Create, or run a server yourself | In the app | `runServer.spec.ts` |
| OneDrive | With a stand-in for Microsoft | `onedrive.spec.ts` |
| Protect your work | In the app | `backupFolder.spec.ts`, `restore.spec.ts` |
