# Setting up OneDrive and SharePoint

Both are optional, and each works without the other. Nothing in local use or in a group needs a Microsoft account.

- **OneDrive** holds encrypted copies of one person's backups. Set up on the desktop: [part 1](#1-onedrive-copies-of-a-persons-backups).
- **SharePoint** holds the files of a group server, encrypted, instead of the server's own disk. Set up by whoever runs the server: [part 2](#2-sharepoint-the-files-of-a-group-server).

> **Not tried against Microsoft yet.** Both were built from Microsoft's public documentation, read on 2026-12-19, and tested with a stand-in made from it. ResearchBase brings no registration of its own, and only the owner of an installation can make one. Names of pages and buttons at Microsoft may differ from those below. What to check at the first use stands [at the end](#3-what-to-check-at-the-first-use).

## 1. OneDrive: copies of a person's backups

### Register an application (once, by the owner of the installation)

**If ResearchBase brings its own registration,** *Settings › Zotero and Microsoft* says so, and you skip this part: sign in. Whoever makes the package builds it in with the identifier of the registration made below: `RB_MICROSOFT_APP_ID` (and `RB_MICROSOFT_APP_TENANT`, default `common`) when running `npm run package`. The identifier is not a secret. An institution's registration, entered under *A registration of your own or of your institution*, comes first.

1. Sign in to the Microsoft Entra admin center and open **App registrations › New registration**.
2. Give it a name that people will recognise when Microsoft asks them.
3. Choose who may sign in: only your organisation, any organisation, or also personal Microsoft accounts.
4. Under **Redirect URI** choose the platform **Mobile and desktop applications** and enter `http://localhost/callback`. No port: ResearchBase picks one at each sign-in, and by Microsoft's documentation the port is ignored for `localhost`.
5. Make no client secret. A desktop application cannot keep one, and ResearchBase does not ask for it.
6. Under **API permissions** add the delegated permissions of Microsoft Graph: `openid`, `profile`, `offline_access` and `Files.ReadWrite.AppFolder`. The last one reaches the application's own folder in the person's OneDrive and nothing else there.
7. Copy the **Application (client) ID**. It is not a secret.

An organisation may require that an administrator permits the application first. ResearchBase says so when Microsoft answers that.

### On each computer

1. Open **Settings › Zotero and Microsoft** and enter the application identifier. For an application of one organisation, also enter the organisation's identifier (**Directory (tenant) ID**).
2. Sign in. The page opens in your own browser.
3. **Save the backup key.** Keep the file where the copies are not: not in the same OneDrive. Without it nobody can open the copies, not Microsoft, not ResearchBase and not you on another computer.
4. Copy a backup now, or let each backup be copied.

On another computer, sign in with the same account, choose the key file, and bring a copy back. It becomes an ordinary backup there and is restored like any other.

What Microsoft can see: that there are files of ResearchBase, how large they are and when they came. Removed copies may stay in OneDrive's recycle bin for a time and still use space there.

## 2. SharePoint: the files of a group server

The server stays the authority: it decides who may read a file, and members need no Microsoft account. The library is a disk of the server that lies elsewhere.

**Every file is encrypted on the server before it leaves, and so is its name.** Whoever administers the site sees how many objects there are, how large they are and when they came, but not what they are. This also holds for SharePoint's recycle bin, its versions and its search. The parts of one file lie together in a folder with a random name, so its size can be told. When a file is removed, its empty folder stays.

### Prepare the library

1. Make a SharePoint site for this, or a library of its own in an existing one. It must hold nothing else. People need no access to it. Give the site at least two owners who will stay.
2. Register an application as above, but without a redirect address, for **only your organisation**.
3. Give it a way to prove itself. A **certificate** is better than a secret. With OpenSSL, which comes with Git for Windows:

   ```powershell
   openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=ResearchBase files" -keyout key.pem -out certificate.pem
   Get-Content key.pem, certificate.pem | Set-Content -Encoding ascii both.pem
   ```

   Upload `certificate.pem` under **Certificates & secrets**. Keep `both.pem` where only the server can read it, and delete `key.pem`. A **client secret** also works: put its value in a file. Both end on a date. Replace the file before that day; the server reads it again without a restart.
4. Under **API permissions** add an **application** permission of Microsoft Graph, and let an administrator consent. The narrowest is `Sites.Selected`, which by itself gives access to nothing. Somebody who may then gives the application the role `write` for this one site. By Microsoft's documentation that is an application with `Sites.FullControl.All`, or a SharePoint administrator signed in to Graph Explorer with that permission. A site's owner alone is not enough.

   First find the identifier of the site. Its address `https://example.sharepoint.com/sites/library` becomes:

   ```http
   GET https://graph.microsoft.com/v1.0/sites/example.sharepoint.com:/sites/library
   ```

   The `id` in the answer is the `{site-id}` here:

   ```http
   POST https://graph.microsoft.com/v1.0/sites/{site-id}/permissions
   {"roles": ["write"], "grantedToIdentities": [{"application": {"id": "{application-id}", "displayName": "ResearchBase"}}]}
   ```

   Microsoft's page about uploads names only wider permissions (`Files.ReadWrite.All`, `Sites.ReadWrite.All`). Whether `Sites.Selected` is enough for uploads is therefore one of the things to check.
5. Find the identifier of the library: `GET https://graph.microsoft.com/v1.0/sites/{site-id}/drives` lists the libraries of the site. Take the `id` of yours; it usually begins with `b!`. Microsoft's Graph Explorer can send both requests.

### Set up the server

The program is `packages/server/dist/server.mjs`. Build it once with `npm install` and `npm run build -w @researchbase/server`.

1. Make the key the files are encrypted with, and keep a copy of it in a safe place that is neither the server nor the library:

   ```powershell
   node packages/server/dist/server.mjs backup-key D:\keys\files.key
   ```

   **Without this key the files cannot be read again.** A backup of the server holds the files under the backup's own key, so it does not need this one.
2. Set these for the server, and for its commands:

   | Variable | What it is |
   |---|---|
   | `RB_SHAREPOINT_DRIVE` | The identifier of the library |
   | `RB_SHAREPOINT_TENANT` | Directory (tenant) ID |
   | `RB_SHAREPOINT_CLIENT_ID` | Application (client) ID |
   | `RB_SHAREPOINT_CERTIFICATE_FILE` | The PEM file, or |
   | `RB_SHAREPOINT_SECRET_FILE` | the file with the secret; only one of the two |
   | `RB_SHAREPOINT_KEY_FILE` | The key made in step 1 |

3. **A new server** can be started now. It marks the empty library as its own.
4. **A server that has files already** is stopped first. Then copy its files and start it again:

   ```powershell
   node packages/server/dist/server.mjs move-files to-sharepoint
   ```

   Each file is read back before the server relies on it. The folder `files` keeps its copies. Remove them when you are sure.

The way back is `move-files to-folder`, with the server stopped and the settings still there. Take the settings away afterwards.

The command cannot see whether the server still runs. If a file was shared meanwhile, stop the server and run `move-files to-sharepoint` again: it copies what the library lacks.

A note in the data folder (`file-store.json`) says where the files are. The server refuses to start when the settings do not fit it, when the key is another one, or when the library holds somebody else's files. Otherwise it would take every file for lost. If the server's mark in the library was deleted, it recognises its own files by the key and writes the mark again.

### When SharePoint does not answer

Papers, notes and everything else of the group go on, also when the server is started in that time. Only a server that has never reached its library does not start. Sharing a file or fetching one fails after at most three minutes, usually much sooner, and members read that the server is busy. When Microsoft asks for a longer pause, the server asks nothing until it is over. No file is marked as lost for this reason, also not when the whole library or site was deleted: bring it back from SharePoint's recycle bin. The server's log names the cause and the host, such as `graph.microsoft.com`, but no full address, name or token. A backup of the server fails rather than leave the files out.

A **withdrawn** file can no longer be fetched by anyone. Its encrypted bytes stay in the library for now, as they stay on a server's own disk. What the server does delete, such as the parts of an upload that was given up, goes to the site's recycle bin, encrypted, until SharePoint empties it.

## 3. What to check at the first use

Microsoft's documentation left these open. Please report what you see as an issue.

1. Whether `Files.ReadWrite.AppFolder` works for work and school accounts. Two of Microsoft's pages disagree.
2. Whether uploading, making a folder and deleting work with `Sites.Selected` and the role `write`.
3. Whether the sign-in comes back to `http://localhost` with a changing port, in the browsers you use.
4. A large backup: whether an upload that was interrupted goes on.
5. Bring a copy back from OneDrive on another computer, and open a shared file as another member.
6. A library with very many files: it gets a folder for each file, and how SharePoint behaves with tens of thousands of them was not tried.

Only Microsoft's worldwide service is supported, not its national clouds.
