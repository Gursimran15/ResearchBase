# Troubleshooting

The log often has the reason: `logs/researchbase.log` in your library's folder ([INSTALL.md](INSTALL.md#where-your-library-is)). It can hold titles of files: look through it before you send it to anyone.

## Starting

| You see | Do this |
|---|---|
| Windows warns of an unknown publisher | The installer is not signed. Compare its SHA-256 first ([INSTALL.md](INSTALL.md#windows)) |
| Windows blocks it and offers no *Run anyway* | *Smart App Control* is on, and it blocks applications that are not signed. ResearchBase cannot start on that computer until it is signed. Do not turn Smart App Control off for ResearchBase alone: on many versions of Windows it cannot be turned on again without reinstalling Windows ([INSTALL.md](INSTALL.md#windows)) |
| macOS refuses to open it | It is not signed by a registered developer. Compare its SHA-256, then *System Settings › Privacy & Security › Open Anyway* ([INSTALL.md](INSTALL.md#macos)) |
| macOS says it "is damaged" | Do not go around it. Download it again and compare the checksum; if it still says so, report it as an issue ([INSTALL.md](INSTALL.md#macos)) |
| After an update, the Mac asks whether ResearchBase may use a key in the keychain | Choose *Allow* or *Always Allow*, but only for a ResearchBase whose checksum you compared. Nobody has seen this question yet ([INSTALL.md](INSTALL.md#upgrade)) |
| On Linux the AppImage does not start | It needs FUSE 2 (`libfuse2`, on Ubuntu 24.04 `libfuse2t64`). Without it, start it with `--appimage-extract-and-run`, or install the `.deb` ([INSTALL.md](INSTALL.md#linux)) |
| The AppImage ends at once, naming a library such as `libgbm.so.1` | The system lacks graphics or sound libraries that desktops have. Install the `.deb`, which brings them ([INSTALL.md](INSTALL.md#linux)) |
| The AppImage says "ResearchBase cannot use its sandbox here" | The system does not let ordinary programs use Chromium's sandbox (Ubuntu 24.04 and later, by default). Choose *Get the .deb package (recommended)* and install the `.deb`, which keeps the sandbox on. *Start without the sandbox* works too, and asks again at every start ([INSTALL.md](INSTALL.md#linux)) |
| On Linux, "cannot keep a key for the group safely" or "cannot keep a group's keys safely", or a sign-in or an AI key is asked for after every start | The desktop has no keyring, such as GNOME Keyring or KWallet. Use a desktop that has one ([INSTALL.md](INSTALL.md#linux)) |
| Nothing opens | ResearchBase runs only once. Look for its window. Otherwise read the log |
| It says that the library comes from a newer version | Start the newer version again. An older one never changes such a library |
| It cannot open the library | Nothing was changed. Close programs that may use the folder, such as a backup program. Then restore the newest backup ([BACKUP_AND_RECOVERY.md](BACKUP_AND_RECOVERY.md)) |
| It says that the folder looks synchronized | Close ResearchBase and move the folder out of OneDrive, Dropbox or the like |

## Papers and PDFs

| You see | Do this |
|---|---|
| A PDF cannot be found by its words | It may be a scan without text. ResearchBase does not recognise text in pictures. Chinese, Japanese and Korean text is found only by whole runs of signs |
| "The PDF is password-protected" | Remove the protection with the program that made it, and import it again |
| Wrong title, authors or year | They were read from the PDF. Correct them in the details, or add the paper by its DOI |
| A PDF is refused as too large | The limit is 512 MB |
| The graph shows no citations | The paper's reference list was not recognised, or the cited papers are not in your library. The graph says which |
| Zotero is not found | Start Zotero, and allow other programs on this computer to communicate with it, in Zotero's advanced settings |
| PDFs are missing after an import from Zotero | Open *Import from Zotero* and the report of the import. *Not on this computer* means that Zotero has not downloaded the file: open it once in Zotero, then import the same again |

## AI and searches

| You see | Do this |
|---|---|
| The model does not answer | *Settings › AI and privacy › Save and check* says why. Is the program with the model running, and is the model loaded? |
| A button for AI is missing | AI is off in Settings, or the paper or its project does not allow it |
| A search finds nothing or fails | Each service has its own line with the reason. Services limit how often they can be asked: try again later |
| A paper is left out of a search around papers | It has neither a DOI nor an arXiv ID, it is unpublished or under review, or a project it is in forbids it. The window says which |

## In a group

| You see | Do this |
|---|---|
| The invitation does not work | A server's invitation works once and for a limited time (1 to 7 days); a shared-folder invitation works once and does not expire. Ask for a new one. On a server: did you sign in with the address it was made for? |
| An invitation link opens a page in the browser | That page only says what to do: copy the link and paste it in ResearchBase, *Sync and storage › Join with an invitation* |
| "This link names another server than the invitation inside it" | The link was changed on its way. Nothing was sent. Ask the administrator for a new invitation |
| "Waiting for approval" | An administrator has to approve you. In a group you joined with this computer, read them the check code shown under the group |
| "This computer's keys for groups cannot be read here" | The data folder was copied from another computer or account, or the key file is damaged. *Sync and storage › Start again with a new key…* sets the old keys aside; then join each group with a new invitation. Nothing is deleted: in the library's folder ([INSTALL.md](INSTALL.md#where-your-library-is)) the old files are renamed `device-keys.bin.unreadable-<time>`, `device-keys.bin.prev.unreadable-<time>` and `device-sessions.json.unreadable-<time>`. To put them back, for instance because they were readable after all, close ResearchBase, move any newer `device-keys.bin`, `device-keys.bin.prev` and `device-sessions.json` to another folder, remove the `.unreadable-<time>` ending from the old ones, and start ResearchBase again |
| "This computer's keys for groups are kept with … which is not available now", or "keys for groups in a shared folder are kept with … which is not available now" | The system's protection is locked or declined: on Linux the keyring is not unlocked, or another desktop session is used; on macOS access to the Keychain was declined. The keys are not damaged, and nothing was changed. Unlock the keyring or sign in to the computer as usual, then start ResearchBase again. Do not start again with a new key for this |
| An owner removed this computer from a group you joined with it | Remove the group with *Also delete this computer's key for this server*, then join with a new invitation |
| Signed out again and again | Is the computer's clock right? Sign in again under *Sync and storage* |
| Changes are not sent | *Sync and storage* shows when the last exchange was and what waits. Nothing is lost while it waits |
| Two versions of the same thing | Somebody changed it at the same time. *Sync and storage* shows both and asks you |
| A file cannot be opened | It was withdrawn, its sharing ended when more people got to see the project, or the server cannot reach its files now |
| A project or paper is gone | Your access ended. Your own words about it are in your library |
| The server says that it is closed | Its operator is working on it. Your changes are sent later |

**A group in a shared folder:** what its card says, and what to do, is in [SHARED_FOLDER_GROUPS.md](SHARED_FOLDER_GROUPS.md#if-something-goes-wrong). The first thing to check is always that your provider's application is running, not paused, and shows the folder as up to date; then *Exchange now*.

**For operators:** the server writes the reason for a failed start to its log. At Cloudflare `npx wrangler@4 tail` shows it.

## Report a problem

Report it as an issue at <https://github.com/Gursimran15/ResearchBase/issues>. A security problem goes privately, by *Security › Report a vulnerability* there, never as an issue. Say what you did, what you expected and what you saw, with the version from *Settings › About*. Leave out papers, notes and names.
