# Running a research group

This guide is for a group **on a server**. A group can also work without any server, through a folder that Google Drive, OneDrive, SharePoint, another synchronized folder or a network folder shares between its computers: see [SHARED_FOLDER_GROUPS.md](SHARED_FOLDER_GROUPS.md), which also says when a server is the better choice.

Two jobs, often done by one person: the **operator** runs the server, and an **administrator** runs the group in ResearchBase.

## The operator

Choose one way. A group can move from one to the other later.

| | Your own computer | Cloudflare |
|---|---|---|
| Needs | A computer that is always on, Node, an address with `https` | An account at Cloudflare |
| Costs | The computer | Nothing for a small group by the published figures; files beyond 10 GB are charged |
| Tried | On Windows, with the real application | On Cloudflare's emulator only |
| Guide | [SELF_HOSTING.md](SELF_HOSTING.md) | [CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md) |

Each can be set up in two ways:

- **Prepared by ResearchBase** (*Create a group › No, I want to run one › At Cloudflare, prepared by ResearchBase* or *On a computer of the group, prepared by ResearchBase*): no sign-in provider. Members join with an invitation link, without an account anywhere; the computer that prepared it creates the group.
- **By hand, with a provider people sign in with** (OpenID Connect), such as an institution's (*Several computers, with a sign-in provider I have*).

*Only this computer, to try it* starts a trial server that only this computer reaches. Files can lie in SharePoint instead ([MICROSOFT_SETUP.md](MICROSOFT_SETUP.md)).

**The operator can read everything on the server.** Tell the group who that is.

Every week or so:

- Look whether the last backup was made. Nobody is told when one fails.
- Try a restore into an empty folder from time to time.
- Keep the backup key, the signing key and the access ledger apart from the backups.

## The administrator

**Create the group.** *Sync and storage › Create a group on a server*. On a server prepared by ResearchBase, the computer that prepared it creates the group with its key; on a server with a sign-in provider, the operator must have allowed your account to create groups (`RB_WORKSPACE_CREATORS`). If nobody runs a server yet, answer *No, I want to run one*: ResearchBase shows the steps and commands, and checks the server.

Everything else is in *Sync and storage › Members and projects…*.

### Invite people

Make an invitation and send it in a private way. It works once and is shown only once.

- **For one email address:** that person is a member as soon as they sign in. The sign-in service must have verified the address.
- **Without an address:** whoever has it can ask to join, and you approve them.

### Roles

| Role | Can |
|---|---|
| Viewer | Read, open files, keep private notes |
| Contributor | Also add papers and folders, share notes, discuss, write pages |
| Researcher | Also create projects and share files where the project allows it |
| Admin | Also invite and remove people, administer projects, see everyone's address |
| Owner | Everything, also naming other owners |

Whoever owns a project administers it, whatever their role in the group.

### Projects

| Setting | Choices |
|---|---|
| Who sees it | Only its owner, chosen members, or the whole group |
| Files | None, only with chosen members, or with everyone who sees the project |
| Copies on members' computers | Allowed, or online only. Online only means fewer copies. It does not stop anyone from copying what they read |
| AI | Off, only a model on the member's computer, one run by the group's institution, or a cloud service |

**Before you let files be shared,** think about the publisher's rights. ResearchBase asks each person for the reason why they may share a file and records it. It cannot check whether the reason is right.

Making a project visible to more people does not open files that were shared before. Someone has to share them again with everyone.

### When someone leaves

1. Give their projects to somebody first, if they own any. You can also do it afterwards.
2. Remove them from the group.

Their computers lose access at the next exchange, and ResearchBase removes the group's papers and files there. Their own words stay in their own library. **What they exported, printed or copied cannot be taken back,** and neither can what is on a computer that never connects again.

### When someone loses a computer

The person removes it themselves from another computer of theirs: *Sync and storage ›* the group's *Your computers…*.

- Each computer is listed by its system, such as “A Windows computer”, with the day it signed in. *(this computer)* marks the one they are using.
- Removing one asks them to sign in once more, so that nobody who only found a computer open can do it.
- At its next contact, the lost computer locks its copy of the group (*Access ended*) and then removes the group's papers and files. Its own library stays.
- What it showed or copied before that cannot be taken back. Neither can its copy, if it never connects again.

If the computer turns up again, they choose *Remove from this computer…* on the group there, then *Add a group you belong to*, and sign in.

If they have no other computer, remove them from the group and invite them again.

**In a group without a sign-in provider,** where people join from a link, each computer is a member of its own. There is no *Your computers…*: an administrator removes the lost computer's member under *Members and projects…*. If that computer turns up again, its owner removes the group there with *Also delete this computer's key for this server* checked, and joins again with a new invitation.

### What was recorded

The same dialog shows who gave, changed or took away access, and when. Admins and owners see the whole record.

## When something is wrong

[TROUBLESHOOTING.md](TROUBLESHOOTING.md#in-a-group) has the usual cases, and [BACKUP_AND_RECOVERY.md](BACKUP_AND_RECOVERY.md#a-groups-server) what to do after a loss.
