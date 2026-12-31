# Backup and recovery

Two things are backed up apart from each other: **your own library** on your computer, and **a group's server**, by whoever runs it. A group's papers and shared notes are in the server's backup, not in yours. A group in a shared folder has no server: see [below](#a-group-in-a-shared-folder).

## Your own library

**Make a backup:** *Settings › Backup and restore › Back up now*. It holds the database and your PDF files, with a SHA-256 of each. A damaged file stops the backup with the reason. It goes to `backups` in your library's folder ([INSTALL.md](INSTALL.md#where-your-library-is)).

- Backups are **not made by themselves**. Make one before an upgrade and after much work. After 14 days without one ResearchBase reminds you; *Remind me* changes that.
- A backup on the same disk does not help when the disk fails. Let it be copied to another place, as follows.
- A backup is not encrypted. Keep it where only you can read it. It holds no passwords and no access to services.

**Copies in a folder of your choice,** such as one on another disk, a USB stick or a network share:

1. *Settings › Backup and restore › Copies in another place › Choose a folder…* ResearchBase warns you if it is on the same disk as your library.
2. *Save the backup key…* **Keep this file apart from the copies.** Without it nobody can open them, not you either.
3. From then on each backup is copied there, encrypted. The newest five stay; you can change that. Other files in the folder are never touched.

If the disk is not connected, the backup is made all the same and ResearchBase says that the copy is missing.

**Copies in OneDrive,** if an application is registered for it ([MICROSOFT_SETUP.md](MICROSOFT_SETUP.md)): *Settings › Zotero and Microsoft*. They are encrypted in the same way, and the same key file opens them.

**Restore:** choose a backup under *Settings › Backup and restore*. ResearchBase checks it whole, shows what it holds, and replaces the library at the next start. The library you had until then stays in `replaced` in the library's folder. Delete it yourself when you are sure that you do not need it.

### On a new computer

1. Install ResearchBase and start it once.
2. In *Settings › Backup and restore › Copies in another place* choose the folder with your copies. Under *Use a key file from another computer* choose the key file. Then *Show the copies in the folder* and *Bring here*. Copies in OneDrive come back in the same way.
3. Restore it.
4. Sign in to your groups again, and give ResearchBase your keys for AI and search services again. A backup never holds them. A group in a shared folder comes back from another computer of yours (*Add another of my computers…*), or, if you had no other, by being invited again; the owner uses the recovery code instead ([below](#a-group-in-a-shared-folder)).

### To leave ResearchBase

*Settings › Backup and restore › Export everything…* writes your papers, files, notes and pages as ordinary files: PDF, Markdown, BibTeX and JSON ([PORTABLE_FORMAT.md](PORTABLE_FORMAT.md)). That is for other programs. To move to another computer use a backup.

## When something is wrong

| What happened | What to do |
|---|---|
| A paper, page or folder was deleted | Papers are in *Library › Trash* (what was deleted for good is only in a backup), pages under the deleted pages of the wiki. Ideas, tables and open problems are erased at once: only a backup has them |
| Two papers were merged by mistake | Restore the other paper from *Library › Trash*. That undoes the merge |
| ResearchBase ended in the middle of an import | Start it again. What was finished is there; import the other files again |
| ResearchBase cannot open the library | It says why and changes nothing. The reason is also in `logs/researchbase.log` in the library's folder. Restore the newest backup |
| The program's settings file was lost | ResearchBase rebuilds what it needs from your library and says so |
| A restore was the wrong one | Restore another backup. The library before the restore is in `replaced` |

## A group's server

| The server runs | Backup | Restore |
|---|---|---|
| On your own computer | `node server.mjs backup` ([SELF_HOSTING.md](SELF_HOSTING.md#back-it-up)) | [SELF_HOSTING.md](SELF_HOSTING.md#restore) |
| At Cloudflare | `node server.mjs backup --hosted` ([CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md)) | Going back in time, or moving the group: the same guide |

- These backups are encrypted. Keep the key, the server's signing key and the access ledger apart from them.
- **The access ledger** remembers who lost access. With it, a restore gives nobody back what was taken away after the backup.
- After a restore everyone signs in again. Their computers send what the backup did not have yet.
- Nobody is told when a backup was missed. Whoever runs the server looks now and then.

**When the server is gone for good** and there is no backup: every member's computer still has what it kept. Nothing puts a group together again from that. Members can export what they have.

## A group in a shared folder

- **Your backup holds your own library, not the group.** The group is kept by the folder and by every member's computer.
- **Restoring a backup on this computer keeps the groups it is in.** Each catches up from the folder at its next exchange.
- **If you lose every computer of yours** and you are the group's owner, the **recovery code** you kept when you created the group makes a new computer the owner's: *Sync and storage › Recover my group with its recovery code…*. Without it, nobody can take the owner's place.
- **If you are not the owner and lose your only computer,** ask the owner or an administrator to remove you and invite you again, then join from the new computer. Your own library and private notes come back from your backup.
- **Files deleted from the folder** come back from your provider's recycle bin, on its website.
- **Not in this version:** a backup of the group itself, restoring it into the folder, and starting a new group from a computer's copy.

More: [SHARED_FOLDER_GROUPS.md](SHARED_FOLDER_GROUPS.md).

## Try it once

A backup that was never restored is a hope. Restore one into an empty library: set `RB_DATA_DIR` to a new folder, start ResearchBase, copy the backup into its `backups` folder, and restore it. Your real library is not touched by this.
