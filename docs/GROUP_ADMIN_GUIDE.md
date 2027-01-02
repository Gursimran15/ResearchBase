# Running a group on a server

This guide is for a group **on a server**. A group can also work without any server, through a folder that Google Drive, OneDrive, SharePoint, another synchronized folder or a network folder shares between its computers: see [SHARED_FOLDER_GROUPS.md](SHARED_FOLDER_GROUPS.md), which also says when a server is the better choice.

Two jobs, often done by one person: the **operator** runs the server, and an **administrator** runs the group in ResearchBase.

## At a glance

1. Choose where the server runs ([The operator](#the-operator)).
2. *Sync and storage › Create a group on a server*.
3. In *Members and projects…*, make projects (*New project*) and set their rules for files and AI.
4. *Make an invitation*, send it privately, and approve the people who ask to join.
5. Every week or so, check that the server's last backup was made.

Roles on a server (viewer, contributor, researcher, admin, owner) differ from those of a group in a shared folder (reader, member, administrator, owner).

## The operator

Choose one way. A group can move from one to the other later.

| | Your own computer | Cloudflare |
|---|---|---|
| Needs | A computer that is always on, Node.js 22.13 or later, an address with `https` | An account at Cloudflare |
| Costs | The computer | Nothing for a small group by the published figures; files beyond 10 GB are charged. Prices can change: check them |
| Tried | On one Windows computer (the server and several windows of the real application), not over a network | On Cloudflare's emulator only |
| Guide | [SELF_HOSTING.md](SELF_HOSTING.md) | [CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md) |

Each can be set up in two ways:

- **Prepared by ResearchBase** (*Sync and storage › Create a group on a server › No, I want to run one ›* then *At Cloudflare, prepared by ResearchBase* or *On a computer of the group, prepared by ResearchBase*): no sign-in provider. Members join with an invitation link, without an account anywhere; the computer that prepared it creates the group.
- **By hand, with a provider people sign in with** (OpenID Connect), such as an institution's (*Several computers, with a sign-in provider I have*).

*Only this computer, to try it* starts a trial server that only this computer reaches. The server can also keep the group's files in SharePoint ([MICROSOFT_SETUP.md](MICROSOFT_SETUP.md)) or in a shared folder ([SELF_HOSTING.md](SELF_HOSTING.md)).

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

**Internal Research Group Reading** (a project's *PDF sharing…*, or *Members and projects…* on a server) is off by default. Only the project's owner, or an owner or admin of the group who can see the project, turns it on, in a project that allows files. When it is on, a member may share a PDF they have through an institutional licence, or whose rights they do not know, with that project's members for internal research reading, on their confirmation that every member who can open the project is an authorized user under that licence. Turn it on only if that is true of everyone you let into the project. It changes nothing else:

- Publisher-restricted PDFs stay links only.
- Unpublished work, and work under review, needs the institution's approval.
- Such a file is read in ResearchBase and never offered as *Save a copy…*, and it is not shared outside the project.
- Turning it off stops such files being listed or served in the project at once. A copy a member's computer keeps for offline reading stays readable there until that computer next exchanges with the group; after that it is not opened. Turning it on again brings them back; each sharer's confirmation stays in the record.
- The audit log records who turned it on or off, and each file shared this way with its reason.

A server older than rc.7 does not offer the option; the window says so. In a group in a shared folder it works differently: the group's owner or an administrator turns it on, and each member's computer enforces it for itself ([SHARED_FOLDER_GROUPS.md](SHARED_FOLDER_GROUPS.md#working-together)).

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
