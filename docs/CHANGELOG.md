# Changelog

What changed in each version of ResearchBase, newest first. 1.0.0-rc.5 was the first version published, and the section of each version is also its release notes on GitHub; the earlier candidates were tried only by their owner and are summarised once below. Lines marked *Added after the release* or *Updated after the release* were changed in rc.6's section after it was published; its release notes on GitHub stay as they were published.

## 1.0.0-rc.7

A release candidate: a version to try, not yet a final release. The packages are not signed by Apple or Microsoft; [INSTALL.md](https://github.com/Gursimran15/ResearchBase/blob/main/docs/INSTALL.md) says what each system asks at the first start. The release itself is signed for the updater. No account is needed, at GitHub or anywhere else, to download, install or use it.

### Updates from the application

- **Check for updates:** *Settings › Updates*, and *Help › Check for updates*, find a newer release on GitHub, show its notes, download it and install it. Choose *Stable* or *Prerelease*. Automatic checks, at most once a day, are off until you turn them on, and each new version is announced once.
- **Only a signed release is installed:** its list of files is signed with the project's key, which this version carries with a second key kept offline, and the file's size and SHA-256 are checked against it twice. A backup of your library is made first.
- **How each package is updated:** on Windows the installer replaces the old version, ResearchBase starts again, and the next start says whether it worked. An AppImage is replaced in place, with the old one kept beside it as `.previous`. The `.deb` is installed through your system's password prompt, by a helper that checks the file again as the administrator. On macOS, and for the Windows zip, ResearchBase checks the file and then guides you through installing it.
- **If the new version cannot bring your library up to date,** it puts every database back as it was and says so, or, if it cannot, names each copy to put back and finishes the work at the next start. A library you put back by hand is never overwritten.
- **Versions before rc.7 do not check for updates:** upgrade to rc.7 once by hand ([INSTALL.md](https://github.com/Gursimran15/ResearchBase/blob/main/docs/INSTALL.md#upgrade)). rc.7 opens rc.6's library and groups as they are.

### Linux

- **The `.deb` is the package we recommend on Linux.** It puts *ResearchBase* in the applications menu under *Science*, with its icon in every size and a window the menu recognises, and a `researchbase` command. It starts as yourself, with no `sudo`, `chmod`, `gtk-launch` or `--no-sandbox`, and keeps Chromium's sandbox on, also where the system refuses user namespaces. It installs over an earlier version without removing it first, and keeps your library and groups: the release's checks install it over rc.6 before the release is made.
- **rc.6's `.deb` is corrected by this version.** The `.deb` of 1.0.0-rc.6 installed its program folder so that only the administrator could open it: on Ubuntu, `researchbase` said *command not found* to everyone else. This version's package is checked for that when it is built, opens the folder when it is installed over rc.6, and names the graphics and sound libraries Electron needs, which a minimal system may lack.
- **The AppImage never turns its sandbox off in silence.** Where the system does not let an AppImage use Chromium's sandbox (Ubuntu 24.04 and later by default), ResearchBase says so before anything starts, explains why, recommends the `.deb`, with a button that opens its download page; it starts without the sandbox only if you choose so, and asks again at each such start. If you start it with `--no-sandbox` yourself where the sandbox works, it offers to restart with the sandbox.
- **The AppImage in the menu:** it offers at the first start to add itself to the applications menu, and *File › Add to / Remove from the applications menu* does it later. The entry follows the file when it moves.

### Groups: sharing PDFs

- **Internal research group reading:** a group project's owner or an administrator can turn it on in the project's *PDF sharing…*. Members can then share PDFs they hold through an institutional licence, or whose rights they do not know, with that project's members, on a confirmation that every member who can open the project is an authorized user under the licence. Such a PDF is read inside ResearchBase, offline too, but has no *Save a copy…*, is not printed, and parts drawn from it are left out of a printed wiki page. It is not given to an older ResearchBase. Publisher-restricted PDFs stay links. Unpublished work and work under review need the institution's approval. Works in groups on a server and in a shared folder.
- **Share several PDFs at once:** from *Share with a group…*, from a project's selection (*Share their PDFs…*), or from *PDF sharing…* for the papers without a PDF in the group. One confirmation, then a report of what was shared, what was skipped and why, and what failed. *Remember my preference for this project* shares the PDFs of papers added later the same way, until who can open the project changes or you turn it off.

### Videos

- **Two new tutorials:** *Keeping ResearchBase up to date* (checking, the notes, the download, what is checked and the backup, channels, automatic checks, the one upgrade by hand from earlier versions; a small server on the computer stands in for GitHub) and *Sharing PDFs for internal reading* (turning it on for a project, sharing several PDFs at once with one confirmation and its report, and reading such a PDF as a member).
- The videos are recorded again from this version with a new narrator voice (Chatterbox, on the recording computer), written to be spoken, each line checked against its script; *Every setting, section by section* now shows *Updates* too. A short introduction joins them, and the walkthrough joins all twenty-three tutorials.

### The website and the guides

- **The website is made from the guides:** the same Markdown files GitHub shows, with search, navigation by topic and each guide's videos. [What this release was tested on](https://github.com/Gursimran15/ResearchBase/blob/v1.0.0-rc.7/docs/RELEASE_STATUS.md) gathers what was tested and every known limitation.

### Known limitations

This version's full list, as it stood at its release, is in [What this release was tested on](https://github.com/Gursimran15/ResearchBase/blob/v1.0.0-rc.7/docs/RELEASE_STATUS.md#known-limitations). The most important:

- **Not code-signed:** Windows and macOS warn before the first start. Compare the checksum with `SHA256SUMS.txt` first.
- **Not tried by hand yet:** nobody has installed this version by hand, and no version on a Mac. The previous version was tried by hand on Windows and on Ubuntu 20.04.
- **The updater has not yet installed a real release:** its first real use is the update to a later version. It is tried automatically with a build made for the purpose.
- **The AppImage where user namespaces are refused** (Ubuntu 24.04 and later by default) cannot use Chromium's sandbox: it asks before starting without it, each time. The `.deb` keeps the sandbox.
- **A Mac may ask about the keychain after an update;** choose *Allow* for a ResearchBase whose checksum you compared. This is inferred from the release's trial update, not seen.
- **Outside services were tried with stand-ins:** the scholarly services, Zotero, AI models and applications, OneDrive, SharePoint, Cloudflare and sign-in providers. A group in Google Drive was tried by hand with the previous version.
- **Not in this version:** recognising text in scanned PDFs (OCR).

## 1.0.0-rc.6

A release candidate: a version to try, not yet a final release. The packages are not signed; [INSTALL.md](https://github.com/Gursimran15/ResearchBase/blob/main/docs/INSTALL.md) says what each system asks at the first start. No account is needed, at GitHub or anywhere else, to download, install or use it.

### Groups in a shared folder, without a server

- **Create a group in a folder you already share:** Google Drive, OneDrive, a SharePoint library you sync, another synchronized folder (Dropbox, Nextcloud, Syncthing and the like) or a network folder. No server, Node.js, domain, certificate, sign-in provider or API key. *Sync and storage › Create a group in a shared folder* guides you in eight steps for your provider; your storage provider's own application carries the files, and ResearchBase never signs in to it.
- **Joining:** an invitation code (`rbg1.…`) sent by email or chat, the shared folder accepted in the provider, and a check code read to the person who invited you. **Another computer of yours** joins as you, not as a new person.
- **Working together:** projects, papers, PDFs, shared notes, discussions, wiki pages, ideas and reading sessions, as in a group on a server. A PDF goes into the folder encrypted. Work goes on offline; two changes of the same text are both kept, and the person whose change is not shown is asked which to keep. Each computer chooses what it keeps offline.
- **People:** the owner, administrators, members and readers. The owner makes and ends administrators; an owner or an administrator invites, approves, removes, changes roles and decides who is in a restricted project. A lost computer can be cut while its person stays. A recovery code, shown once, makes a new computer the owner's if every computer of the owner is lost.
- **Private stays private:** your own library, private notes and reading status never go to the folder; each computer keeps its own database outside it.
- **Trusted shared-folder mode:** there is no server to refuse a change, so each computer checks what the others wrote. Its limits are listed below and in the [guide](https://github.com/Gursimran15/ResearchBase/blob/main/docs/SHARED_FOLDER_GROUPS.md#limits). For a server's check of every change, project rules for files and AI, or an access log, use a group on a server; both kinds can be used side by side.

### Reading and Help

- **Selecting PDF text across a figure:** a selection whose first movement crossed empty space (from a running head into a figure, for instance) was taken for dragging text, so nothing could be highlighted. It now stays a selection, also across pages and after another passage was selected.
- **Ctrl+A in the reader** selects the text of the page in view and offers the selection's actions, so `H` highlights it.
- **Help scrolls** with the mouse wheel and the keys, at every window size tried, and the window fits small screens at high display scales.
- **Restoring a backup keeps your groups in shared folders.**
- **The eraser and the scroll bar:** with the eraser on, a press on the reader's scroll bar is left to the bar where the bar takes its own room beside the page: on Windows and Linux, and on a Mac set to show scroll bars always. Where macOS draws its bars over the page, see the known limitations. *Added after the release.*

### Videos

- **Two new tutorials:** *A group in Google Drive, OneDrive or SharePoint* (making the group, the recovery code, inviting, approving, another computer of your own) and *Working in a group in a shared folder* (sharing a PDF, what each computer keeps, reading offline, a page changed on two computers, roles, backups). In both, a small program stands in for the provider's application.
- The other videos were recorded again from this version, except *Claude Desktop, ChatGPT desktop and your papers*, which shows nothing that changed. The walkthrough joins all twenty-one.

### Known limitations

- **Not signed.** Windows and macOS warn before the first start; compare the checksum first.
- **Installed by hand on Windows only:** the author installed this version with the Windows installer; nobody has installed it by hand on a Mac or a Linux desktop, and upgrading from rc.5 and uninstalling were not tried by hand. *Updated after the release.*
- **A keyring on Linux (B-96).** Without a desktop keyring (GNOME Keyring or KWallet) ResearchBase works, but keeps sign-ins and keys only until it closes, refuses joining a group without a sign-in provider, and refuses creating, joining and recovering a group in a shared folder. The release's Linux tests start GNOME Keyring and must pass with it; a keyring on a Linux desktop was not tried by hand.
- **A Mac may ask about the keychain** when one unsigned build replaces another. This was not seen on a Mac; allow it only for a ResearchBase whose checksum you compared.
- **macOS: the eraser and a scroll bar over the page.** When the annotation eraser is on, dragging a scroll bar that macOS draws over the PDF page (the usual setting with a trackpad) may not scroll, and the press may erase a mark under it (⌘Z brings it back). Switch to the *Select* tool (`Esc`) before dragging the bar, or scroll with the trackpad, wheel or keys. Separately, an automated test of dragging the scroll bar failed at times on GitHub's Apple silicon machine. Its cause is still being investigated, and neither has been checked on a Mac by hand yet. *Added after the release.*
- **A group on a server was tried on one computer** (several windows and a server), not on two computers over a network.
- **Groups in a shared folder were tried by hand only with Google Drive, between two Windows computers:** the author created a group on one and joined it from the other. OneDrive, SharePoint, other synchronized folders and network shares were tried only with stand-ins, with three computers' worth of ResearchBase on one machine; nothing by hand on a Mac or Linux. *Updated after the release.*
- **What trusted shared-folder mode does not do:** anyone who has the folder and a member's computer can read what that member reads; removing someone or cutting a lost computer does not take back what it already received, and does not take away the folder: stop sharing it in your provider too; a computer altered to ignore the group's rules is not stopped by the others, though its changes are signed. Not in this version: invitations that expire, taking back what a cut set aside, a backup of the group itself, and the owner's settling of a computer key used for two requests to join.
- **Real services were not tried:** Zotero, the scholarly services, AI models, Claude Desktop and ChatGPT desktop, OneDrive, SharePoint, Dropbox, Cloudflare and sign-in providers were tried only with stand-ins; Google Drive by hand only for a group in a shared folder, on Windows. *Updated after the release.*
- **Not in this version:** recognising text in pictures (OCR).

## 1.0.0-rc.5

A release candidate: a version to try, not yet a final release. The packages are not signed; [INSTALL.md](https://github.com/Gursimran15/ResearchBase/blob/main/docs/INSTALL.md) says what each system asks at the first start. No account is needed, at GitHub or anywhere else, to download, install or use it.

**1.0.0-rc.4 was tagged but never released.** The build of its tag on GitHub failed two window tests on the Apple silicon machine, both at one check. The tests were at fault, not the application: the check that the joining dialog names the group's server was met by the invitation's own box, which holds that name inside its text. The tag stays as it was. rc.5 has the same application; only its tests, their runs on GitHub and these changed:

- the window tests' check of the server's name in the joining dialog is exact, and fails when the dialog does not show it;
- on GitHub's Linux machine the runs start GNOME Keyring and check that it keeps a secret before any test, and on every system a test that needs the system's secret store fails instead of being skipped (B-96, below);
- the group server's commands in the window tests have a time limit;
- the version number, and the installation guide inside *Help* (the new file names, and that no account is needed).

What the application brings is listed under [1.0.0-rc.4](https://github.com/Gursimran15/ResearchBase/blob/main/docs/CHANGELOG.md#100-rc4-tagged-not-released) in the changelog.

### Known limitations

- **Not signed.** Windows and macOS warn before the first start; compare the checksum first.
- **Not installed by a person yet:** nobody has run the Windows installer, or installed by hand on a Mac or a Linux desktop. The automatic tests on GitHub's machines start the packaged program from its folder; they do not install it.
- **B-96, a keyring on Linux.** Before rc.5, no automatic run showed on Linux that group sign-ins and keys are kept between starts by a desktop keyring: on GitHub's Ubuntu machine the keyring the tests started could not be used, and the two group tests that need one were skipped. rc.5's runs start GNOME Keyring there and check that it keeps a secret before any test, and those tests must pass rather than skip; the release is made only from a run in which they passed. A keyring on a Linux desktop (GNOME Keyring or KWallet) was not tried by hand. Without a keyring ResearchBase works, but it keeps sign-ins and keys only until it closes: a sign-in or an AI key is asked for again after a restart, and joining a group without a sign-in provider is refused.
- **A Mac may ask about the keychain** when one unsigned build replaces another: macOS can ask whether the new program may read what the old one kept, before the first window. This was not seen on a Mac; allow it only for a ResearchBase whose checksum you compared.
- **Real services were not tried:** Zotero, the scholarly services, AI models, Claude Desktop and ChatGPT desktop, OneDrive, SharePoint, Google Drive, Dropbox, Cloudflare and sign-in providers were tried only with stand-ins. Whether ChatGPT desktop accepts a local server is not confirmed.
- **A group was tried on one computer** (several windows and a server), not on two computers over a network.
- **Not in this version:** groups kept in a shared folder without a server (their design is still under review), and recognising text in pictures (OCR).

The tutorial videos were recorded from test builds of rc.4's application before the release, so *Settings › About* in them names version 1.0.0-rc.4.

## 1.0.0-rc.4 (tagged, not released)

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
