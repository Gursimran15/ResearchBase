# A group server on your own computer

A small computer that is always on is enough. It needs Node 22.13 or later and one file, `packages/server/dist/server.mjs`. Records are kept in SQLite, files in a folder.

> **What was tried.** The server runs and is tested on Windows. On Linux it ran in the window tests of groups, started with `node server.mjs` on Ubuntu 22.04 in WSL (ADR 0056 §7). The set-ups below for systemd and Caddy follow their documentation and were not run.

**To try a group on one computer,** ResearchBase leads you through it: *Sync and storage › Create a group on a server › No, I want to run one › Only this computer, to try it*. It shows the command, with the path of the server's files that come with ResearchBase (`resources\server` in its folder):

```powershell
node "C:\…\resources\server\trial.mjs" "$HOME\ResearchBase trial"
```

The trial server prints its address, `http://127.0.0.1:8787`, and a sign-in code. When you create the group, the browser asks for that code. Only this computer reaches it; anyone who uses this computer could, so keep the code to yourself. Ctrl+C stops it, and the group stays in the folder for the next start. It refuses the settings below, which are for a server that others reach.

**Without a sign-in provider,** *Create a group › No, I want to run one › On a computer of the group, prepared by ResearchBase* writes a folder: the server, `server.env` with its settings (`RB_SIGN_IN=key` and the hash of the creator's code) and a `README.txt`. It needs an address with `https`, Node.js and a web server in front, as in steps 5 and 6 below. Start it in that folder with `node --env-file=server.env server/server.mjs`, then paste the address in ResearchBase, which creates the group with this computer's key. An owner's recovery works as in [CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md#when-no-owner-can-sign-in-any-more), with `RB_OWNER_RECOVERY` in `server.env`, `groups` run with `RB_SERVER_DATA` set for the identifier, and the server started again.

With a sign-in provider, for several computers, you need the steps below, an address with `https` and the provider. *Create a group › No, I want to run one › Several computers, with a sign-in provider I have* fills in the commands from what you enter and checks the result.

## Set it up

1. Take `server.mjs` from `resources\server` in ResearchBase's folder, or the same file from the release's page, or build it on any computer with this repository (`packages/server/dist/server.mjs`), and copy it to the one that is to run it. One taken from the release's page is checked by its line in the release's `SHA256SUMS.txt` (`sha256sum server.mjs`, or `Get-FileHash server.mjs` in PowerShell); from 1.0.0-rc.7 on, the signed list of the updater covers the application's packages only, not this file (D-240). The copy in ResearchBase's folder came with the package that the updater or your system checked:

   ```powershell
   npm install
   npm run build -w @researchbase/server
   ```

2. Register a desktop application at the provider people sign in with (OpenID Connect). Its redirect address is `http://127.0.0.1/callback`, with any port. You get an issuer and a client ID.
3. Choose a folder that **only the server's account can read**. On Windows the server cannot check this.
4. Give the server its settings as environment variables:

   | Name | What it is |
   |---|---|
   | `RB_SERVER_DATA` | The folder for database, files and signing key. Required |
   | `RB_SERVER_PUBLIC_ORIGIN` | The address desktops use, such as `https://rb.example.org`. Sign-ins are bound to it |
   | `RB_SERVER_OIDC_ISSUER`, `RB_SERVER_OIDC_CLIENT_ID` | The sign-in provider |
   | `RB_WORKSPACE_CREATORS` | Emails, separated by commas, of those who may create groups; `*` for anyone who can sign in |
   | `RB_SERVER_LEDGER` | The file of the access ledger. Put it on another disk than the database |
   | `RB_SERVER_PROXY` | `1` when a web server on the same computer passes every request on, as below |
   | `RB_SERVER_PORT` | Default 8787 |
   | `RB_STORAGE_QUOTA_BYTES` | All files together, default 9 GB |

   Files can also be kept in SharePoint ([MICROSOFT_SETUP.md](MICROSOFT_SETUP.md)), or in the group's own shared storage, as [below](#files-in-the-groups-shared-storage).
5. The server listens on its own computer only (`127.0.0.1`). Put a web server with a certificate in front of it. With [Caddy](https://caddyserver.com) this is the whole `Caddyfile`:

   ```
   rb.example.org {
       reverse_proxy 127.0.0.1:8787
   }
   ```

   Set `RB_SERVER_PROXY=1` then. Otherwise all members count as one address, and a few failed sign-ins lock everyone out for ten minutes. Do not set it without such a web server. The web server must itself write the address it sees as the last entry of `x-forwarded-for`, as Caddy does. One that passes on what a client wrote there would let anyone choose an address. With a tunnel or a second proxy in front, all members again count as one address.
6. Open `https://rb.example.org/v1/health`. It answers `"ok": true`. Then create the group in ResearchBase with this address.

**A service on Linux.** `/etc/systemd/system/researchbase.service`, with the settings in `/etc/researchbase.env`, one `NAME=value` in a line:

```ini
[Unit]
Description=ResearchBase group server
After=network-online.target

[Service]
User=researchbase
EnvironmentFile=/etc/researchbase.env
ExecStart=/usr/bin/node /opt/researchbase/server.mjs
Restart=on-failure
UMask=0077

[Install]
WantedBy=multi-user.target
```

**On Windows,** make a task in Task Scheduler that starts `node server.mjs` at system start, under an account of its own, with the settings as that account's environment variables.

## Files in the group's shared storage

The server can keep the group's files in a folder that the group already shares: Google Drive for desktop, OneDrive, Dropbox, a SharePoint library synchronized to this computer, or a network folder. The provider's own application does the copying, so no account or key of the provider is needed. The database, the signing key and the access ledger stay on the server's computer: only the files go to the folder, never a database (ADR 0058 §7).

1. Make the key the files are encrypted with, outside the shared folder, and keep a copy in a safe place:

   ```powershell
   node server.mjs backup-key D:\researchbase-server\files.key
   ```

   **Without this key the files cannot be read again.**
2. Set both, for the server and for its commands:

   | Name | What it is |
   |---|---|
   | `RB_FILES_FOLDER` | The shared folder, as a whole path of at most 79 characters, such as `G:\My Drive\Lab server files` |
   | `RB_FILES_KEY_FILE` | The key from step 1 |

   ResearchBase's window writes these lines for you: *Groups*, *Run a server*, *Files in our shared storage*.
3. **A new server** can be started now. It marks the empty folder as its own. **A server that has files already** is stopped first; `node server.mjs move-files to-shared-folder` copies them, each read back. The way back is `move-files to-folder`.

What the folder holds: one subfolder per upload, and files named like `p3k7….rbo`. Neither a name nor the bytes show a title, a paper or whose it is. The provider's own files (`desktop.ini`, `.DS_Store`, conflict copies such as `name (1).rbo`) are left alone and are not read as the server's. **Use a folder of its own**, set to be kept on this computer (OneDrive: *Always keep on this device*; Google Drive: *Mirror files*; Dropbox: *Available offline*), and let the provider finish fetching it before the server starts: a file the provider has to fetch first holds that request until it arrives. The server refuses a folder that holds files with names like its own, a folder inside its data folder or holding it, a key inside the shared folder, and a folder whose path is too long for the names below it.

**What this choice does not do.** Tell the group before choosing it:

- A file is in the group's storage only **once the provider's application has uploaded it**. Until then it is only on the server's computer. While that application is paused, signed out or out of space, nothing is uploaded, and nothing tells the server.
- **Anyone who may change the shared folder can delete the server's files.** The ways back are then the provider's recycle bin, a backup of the server, or a member who still has the file sharing it again. The encryption stops them reading the files, not deleting them.
- The database and the key are not in the folder. If the server's computer is lost, the files in the folder can be read again only with a backup of the server, or with its database and `files.key` kept elsewhere.

**When the folder is away** (a drive not connected, a placeholder the provider cannot fetch, a file in use), the server starts all the same. Sharing or fetching a file then fails with *the server is busy*, and no file is marked as lost. A folder that is there but holds nothing of the server's (a share not mounted, a provider still fetching, a folder made again) counts as away too. The folder is tried again at every request. Only a server that has never used its folder refuses to start without it.

Real providers were not tried here. The tests imitate what they put in a folder and how their placeholders fail.

## Back it up

```powershell
node server.mjs backup-key D:\keys\backup.key
node server.mjs backup E:\backups --key D:\keys\backup.key
```

- The server may be running. Each backup is read back before it gets its name.
- Run the second line every day, for example as a scheduled task. Nobody is warned when it fails, so look now and then. Old backups are not removed.
- Keep three things apart from the backups: the backup key, the signing key (`server-key.json` in the data folder) and the access ledger.

## Restore

```powershell
node server.mjs restore E:\backups\BACKUP.rbbackup --key D:\keys\backup.key --into D:\researchbase-new --ledger F:\access-ledger.json --server-key D:\keys\server-key.json
```

- It builds a new folder and changes neither the backup nor the old one. Set `RB_SERVER_DATA` to it, and never start the old server again.
- The access ledger must be the newest one, the ledger of the server that ran last, not an earlier copy. The ledger records what was taken away, such as access; the backup does not show what was taken away after it was made, so with an older ledger that comes back. The restore writes a new ledger into the new data folder and says so; if `RB_SERVER_LEDGER` is set, move the new ledger to that place, and the old one away, before the server starts.
- Everyone signs in again. Computers send once more what the backup did not have.
- Give `--server-key` with the old `server-key.json`. With `--new-server-key` instead, members who joined with their computer's own key cannot come back, owners included: their keys belong to the old server key. The command says so. One person then becomes owner again with `RB_OWNER_RECOVERY`, as in [CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md#when-no-owner-can-sign-in-any-more), and invites everyone again.
- A file that was shared after the backup, also with one more project, has to be shared there again.

## Upgrade

Make a backup, stop the server, replace `server.mjs`, and start it. It brings its database up to date by itself. An older version does not start on it afterwards: to go back, restore the backup with the older version.

## Move to Cloudflare

See [CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md#move-a-group).
