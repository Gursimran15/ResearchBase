# A group in a shared folder

A group in ResearchBase can work through a folder that your storage provider already shares between the group's computers: Google Drive, OneDrive, SharePoint, another synchronized folder (Dropbox, Nextcloud, Syncthing and the like) or a network folder. You need no server, no Node.js, no domain, no certificate, no sign-in provider and no API key. ResearchBase calls this **trusted shared-folder mode**.

> **Tried by hand with Google Drive only.** The author created a group in a shared Google Drive folder on one Windows computer and joined it from a second, with the previous version (1.0.0-rc.6). Otherwise ResearchBase's tests use an ordinary folder, or a stand-in that copies files between folders the way a provider's application does. OneDrive, SharePoint, Dropbox, Nextcloud, Syncthing and network shares have not been tried, nor any group on a Mac or Linux or with more than two computers. Please report what you see as an issue at <https://github.com/Gursimran15/ResearchBase/issues>.

## How it works

- Each computer keeps its own library and database, outside the shared folder. **The shared folder never holds a database.** It holds signed statements of who is in the group and packs of changes, and a small marker file, `researchbase-group.json`, that names no one.
- The statements and packs are encrypted with keys that only the group's computers hold. Someone who can open the folder but is not in the group sees file names made of random letters, and sizes rounded up.
- The group decides who may do what: owner, administrator, member or reader. Your storage provider decides only who can reach the folder. **These are two different things.** When you take someone out of the group, also stop sharing the folder with them.
- Your private notes, your reading status and your own library never go to the folder. Only what you share with the group does.

### When to choose a server instead

A group server (*Sync and storage › Create a group on a server*) checks every change as it arrives and can refuse it. In a shared folder, each computer checks what the others wrote, and anyone who has the folder and a member's computer can read what that member reads. Choose a server when you need a server's check of every change, project rules for files and AI, or an access log. Both kinds of group can be used side by side.

## Create the group

You need: ResearchBase on your computer, your provider's application installed and signed in, and a new, empty folder for the group.

1. **Make the folder** in your provider's application:
   - **Google Drive:** in File Explorer (or Finder) open Google Drive › My Drive and make a new folder. Right-click it › *Offline access › Available offline* (or use Drive's mirror mode).
   - **OneDrive:** in File Explorer open OneDrive and make a new folder. Right-click it › *Always keep on this device*.
   - **SharePoint:** make a folder in a document library you may edit, choose *Sync* (or *Add shortcut to My files*), then in File Explorer right-click it › *Always keep on this device*.
   - **Another synchronized folder:** make a new folder inside the folder your program keeps up to date.
   - **A network folder:** make a new folder on a shared drive every member can open, for example a mapped drive.
2. In ResearchBase open **Sync and storage › Create a group in a shared folder** and choose your provider. The window repeats the step for it.
3. Type the group's name and your name as the others will see it.
4. Choose **Choose the folder and create**, and pick the folder.
5. **Keep the recovery code** the window shows. It is shown once. With it you can make a new computer the owner's if you lose all of yours. Keep it away from your computer, for example on paper, and tick **I have kept the recovery code somewhere safe**.
6. **Share the folder** with each person in your provider, with permission to **edit**. Readers need it too: the files are encrypted, and the group's roles decide who may change what.
7. Pick the person's role, choose **Make an invitation**, and send them the invitation code (it begins with `rbg1.`) by email or chat, **not** through the folder. For each further person, choose **Invite…** on the group's card: an invitation lets one person in.
8. When their request arrives, open **Requests to join…**, type the **check code** they read to you, and choose **Approve**.

## Join a group

1. Accept the shared folder in your provider so that it is on your computer:
   - **Google Drive:** at drive.google.com open *Shared with me*, right-click the folder › *Organize › Add shortcut*, put it in My Drive, and make it available offline.
   - **OneDrive:** at onedrive.com open *Shared*, choose the folder › *Add shortcut to My files*, then *Always keep on this device*.
   - **SharePoint:** open the folder › *Sync* or *Add shortcut to My files*, then in File Explorer right-click it › *Always keep on this device*.
   - Wait until its files have arrived.
2. In ResearchBase open **Sync and storage › Join a group in a shared folder** and choose your provider.
3. Paste the invitation code and type your name.
4. Choose **Choose the folder and ask to join**, and pick the group's folder.
5. **Read the check code** to the person who invited you, by phone or in person. It proves that the request in the folder is yours.
6. Wait for the approval. The group then opens on your computer.

## Another computer of yours

You stay one person in the group with several computers. On a computer already in the group, choose **Add another of my computers…** › **Make a code for my other computer**. On the new computer, choose **Join a group in a shared folder** and join with that code: the code itself says that the computer is yours. On the first computer, open **Requests to join…**, where it shows as *Another computer of yours*, type the check code the new computer shows, and approve.

## Working together

- **Projects:** **New project…**. An owner or an administrator can choose who sees a project: every member, or **only you and the people you choose** (a restricted project). People outside a restricted project cannot read its name, papers or files, even with the folder. **Restricted projects…** changes who is in each.
- **Papers and PDFs:** add papers from your library to a project, and share a PDF from the paper's files. Members open it from the folder, and it stays readable offline once opened. **Internal Research Group Reading** works here too: the group's owner or an administrator turns it on in the project's *PDF sharing…*, and a licensed PDF can then be shared with the project for internal reading, with no *Save a copy…* ([USER_GUIDE.md](USER_GUIDE.md#work-in-a-group)). Each computer enforces it for itself, as every rule here. An administrator's setting counts while they are one: one who loses the role takes it with them, and given the role again, their earlier setting counts again, unless someone turned it off meanwhile.
- **Shared notes, discussions, pages, ideas and reading sessions** work as in a group on a server. A comment can be changed only by its author, and an owner or an administrator can remove someone's comment or discussion but not change it. Without a server, each computer of the group enforces these rules for itself: a computer altered to ignore them is not stopped by the others (see *Limits* below).
- **Offline:** work goes on without the provider. ResearchBase writes your changes to the folder at most every five minutes, or at once with **Exchange now**, and the provider carries them when it can.
- **Two changes of the same text** made apart are both kept. The person whose change is not shown is asked which to keep, or to keep both. Nothing is dropped silently.
- **What this computer keeps:** as for any group, each computer chooses what it keeps offline: the whole group, a project, a folder or a paper.

## People

**People…** lists everyone in the group and their computers. The owner, and an administrator, can:

- **Make a reader** or **Make a member**. A reader reads everything their projects hold but writes nothing to the group, not even a comment.
- **Remove…** someone. Their computers stop at their next look at the folder. What is written once the removal has reached the other computers is sealed under new keys they do not hold; another computer that has not received the removal yet still writes under the old keys meanwhile. **What they already received stays with them,** and while the folder is still shared with them they can read the group's later names, roles, numbers of computers and project identifiers, never its records or files. What they wrote themselves about the group's papers moves to their own library. Stop sharing the folder with them in your provider, too.
- **Cut** one of someone's computers, when they have more than one and one is lost or stolen: the button names the computer. It stops at its next look at the folder, and what it writes after counts for no one. What is written once the cut has reached the other computers is sealed under new keys it does not hold. The person stays in the group with their other computers, and can add a new one from them. A person's only computer is not cut this way: remove the person and invite them again. An administrator cannot cut a computer of the owner, of an administrator or of a former one; the owner's own computers are cut with the recovery code (below). **Ask the person to sign the lost computer out of their storage provider's account too:** until then it still receives the folder, and can read the group's later names, roles and numbers of computers, never what is written once the cut has reached the others.

### When ResearchBase asks before a removal

**The safe answer is to wait.** Before removing someone, cutting a computer or changing a role, wait until the group's card shows nothing waiting or missing. If ResearchBase still asks, waiting is the choice that loses nothing.

**What "set aside" means.** A change set aside stays in the folder's files but counts for no one: no computer of the group shows it or builds on it, and this version cannot take it back. Going on now sets aside the changes described below; waiting does not.

If this computer cannot yet read some changes that may be theirs (another computer of the group holds the keys and has not given them to this one), **People…** says how many, and asks before a removal, a cut or a role change. For one computer, it counts what this computer cannot read under the keys that computer held: who wrote a change is sealed inside it, so some of these may be the person's other computers'. Wait until that computer has exchanged with the group, or go on now: what of theirs this computer has not read is then set aside for everyone. Taking someone off a restricted project works the same way.

Changes that may be theirs **in a restricted project this computer is not in** are counted apart. A project's keys go to its members' computers only, so they do not come to this one and waiting does not help: going on sets those changes aside for everyone, also for the project's members. To keep them, add yourself in *Restricted projects…* to the restricted projects they are in and you are not (an owner or an administrator always can, and every member sees it), wait until your computer has exchanged with the group so that a member's computer gives it the project's key, and do it again. For someone an administrator may act on, you can also ask an owner or administrator in those projects to do it instead; for the owner's, an administrator's or a former administrator's computers only the owner may, so adding yourself is the way. Making a reader a member is not asked about: it sets nothing aside.

**Before removing someone, cutting a computer, changing a role, making or ending an administrator, or cutting lost computers,** ResearchBase looks at the folder first. If files are still arriving, most of them are gone, or the folder cannot be reached, it says so and asks. Wait until the group's card no longer says that files are waiting or missing, or go on now: what has not arrived on this computer yet is then set aside for everyone, and nothing brings it back. Going on past this never goes past the wait for keys above, nor the other way: each is asked about on its own.

### Administrators

The owner can **Make an administrator…** of a member or a reader, and **End administration…** later. An administrator's computers invite and approve people, change members' roles, remove members, and make restricted projects and change who is in them, from their next exchange with the group. They cannot make or end administrators, and they cannot change, remove or take off a project the owner, another administrator or a former administrator: only the owner can. When administration ends, what this computer has received of what the administrator did stands; what their computers did as one that has not reached it yet is set aside for everyone. They keep their role. Administrators are trusted, as in any shared-folder group: they hold the keys of what they read and can pass them on (see *Limits* below).

## If you lose your computers

If you still have one computer in the group, add the new one from it (above). If every computer of yours is lost, choose **Recover my group with its recovery code…** in *Sync and storage* on a new computer, pick the group's folder, and type the recovery code. The new computer becomes the owner's. Then cut the lost computers, so that nothing they might still write counts: from the group's card, **Cut my lost computers…**, with the recovery code typed again (it is not kept). The entry stays until they are cut, also after a restart. The dialog names your computers; tick the ones that are lost.

- If another computer of the group still holds keys your lost computers held, the cut waits until that computer has exchanged with the group and given them to this one, so that everything they wrote stays valid. You can also **cut them now**: what they wrote that this computer has not yet received is then set aside for everyone. Right after a recovery, the recovery window itself never cuts past that wait: it says to use **Cut my lost computers…**, which shows what waits.
- **If you lose one computer and keep another,** cut the lost one from the other: on the group's card, **Cut a lost computer of mine…**, tick it by name, and type the recovery code.
- **If you are not the owner and lose your only computer,** ask the owner or an administrator to remove you and invite you again; then join from the new computer. If you are or were an administrator, only the owner can remove you. You come back as a new person: your role is the invitation’s, your restricted projects come back only when an owner or an administrator adds you to them, an administrator’s role only when the owner gives it again, and comments you wrote before can no longer be changed by you. What you shared is still in the group; what was only on the lost computer, such as your private notes, comes back only from your own backup.
- **If the owner loses every computer and the recovery code,** nobody can take the owner's place: the group goes on, but no one can make or end administrators, only administrators can still invite and remove, and the owner's lost computers can never be cut.
- Keys that no remaining computer holds, for example those of a restricted project only you were in, can never come back. What was written under them stays unreadable, whether you cut the lost computers or not. If nothing else waits and the folder's files have all arrived, the lost computers are cut at once when you recover; otherwise cut them later, as above.

## Backups

Your backups hold your own library. A group in a shared folder is kept by the folder and by every member's computer, not by your backup. Restoring a backup keeps the groups this computer is in.

## If something goes wrong

- **A request or a change does not arrive.** Check that the provider's application is running, not paused, and shows the folder as up to date. Then choose **Exchange now**.
- **Looking in the folder…** stays for a long time. The folder's files may still be online only: make the folder available offline.
- **Joining is refused because the group's files have not arrived.** The provider has not finished copying the shared folder to this computer, or you chose another folder. Wait until the folder shows its files, check it is the one shared with you, and join again.
- **This is not the group's folder,** or most of its files are missing. In the first case ResearchBase writes nothing there; in the second it does not publish the missing files again. It tells you either way. Pick the right folder, or wait until the provider has finished copying; files that were deleted come back from the provider's recycle bin on its website.
- **The group's marker file was missing.** Someone deleted `researchbase-group.json` from the folder. ResearchBase writes it again by itself and says so; nothing else is needed.
- **Some records are hidden.** Someone wrote a record with the identifier of another. Between a restricted project and the rest of the group, ResearchBase shows the project's record and hides the other; between two restricted projects it shows neither rather than guess. The group's status says so and names who wrote the records involved. Ask the owner to look into it.
- **Files with a computer's name or "(1)" in their names.** These are the provider's conflict copies. ResearchBase reads them by their content and tidies them.
- **The card says changes are only on this computer.** The shared folder refused ResearchBase's writes: it is full, or it is shared with you as view only. Free space, or ask the person who shared it for edit access. ResearchBase writes the changes as soon as the folder takes them.
- **The card says this computer waits for the group's new keys.** After a removal or a change of a project's people, another computer of the group gives them at its next exchange: ask its person to open ResearchBase. If none has within about ten minutes, this computer makes new keys itself once the folder's files have all arrived.
- **The card names a file that has not arrived for half an hour.** Make the group's folder available offline in your provider, and check that no other program holds the file. If it is not one of the group's files, delete it in your provider. Until it has arrived or is gone, this computer gives the group's keys to no new computer, and removals and role changes ask before going on.
- **Files named `~rb-….tmp`** are left by a write that was interrupted, for example when the computer was switched off. They are harmless; you may delete them in your provider.
- **A file larger than any file of the group** is left alone and not waited for. If it has the name of one of the group's files that this computer holds, ResearchBase writes the right file over it at once.

## Limits

These are the limits of trusted shared-folder mode in this version; the create and join windows say the main ones before the mode is chosen.

- **The provider decides who can open the folder.** Removing someone here does not take away their access there: stop sharing the folder with them in the provider too.
- Anyone who has the folder and a member's computer can read what that member reads.
- Removing someone does not take back what their computers already received. While they keep the folder, they can read the group's later names, roles, numbers of computers and project identifiers, never what is written once their removal has reached the others' computers.
- **Removal reaches a computer when the provider delivers it.** Until then, that computer still writes under the old keys, which the removed person holds.
- **Words removed stay** in the folder's history, for every member and anyone who kept an old key.
- **The recovery code cannot be changed.** Whoever learns it controls the group's ownership for good. Keep it as you would a password, and never in the shared folder.
- **The owner's and administrators' computers** approve, remove and change roles; only the owner's make or end administrators. Administrators are trusted with keys: they can pass a key on, and add themselves to any restricted project, visibly to every member.
- **Each computer enforces the group's rules for itself.** Without a server, a computer altered to ignore them (to change someone else's comment, say) is not stopped by the others; its changes are signed and attributed.
- **Not built yet:** backing up the group's copy, restoring it into the folder, and starting a new group from a copy; taking a withdrawn file out of the folder; putting back, from this computer, files that were deleted from the folder.
- Not available in a shared folder: project rules for files and AI (except Internal Research Group Reading, above), contributor roles per project, and an access log. Use a group on a server for those.
- A file shared this way can be up to 256 MB. The provider's own limits apply.
- **A computer altered to use one key for two requests to join** is not stopped: ResearchBase counts that key for one of them, which need not be the earlier, and this version neither shows it nor lets the owner settle it. An honest computer never does this, and nothing is deleted.
- An invitation does not expire: it works until it has let one person in. Give it only to that person.
- **Remove from this computer…** takes the group off this computer only; the group still counts the computer as in the group and keeps giving it keys. To leave for good, ask the owner to remove you as well.
- When most of the group's files are missing from the folder, ResearchBase says so and does not publish them again; it does not yet offer to put them back from this computer. Anyone who can change the folder, a removed member who still has the provider's access included, can so stop the files' republication until they are restored from the provider's recycle bin.
