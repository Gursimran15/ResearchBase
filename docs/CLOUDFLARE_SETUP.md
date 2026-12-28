# A group server at Cloudflare

This puts the group server on Cloudflare Workers, with its records in D1 and its files in R2. A group's own computer can do the same: [SELF_HOSTING.md](SELF_HOSTING.md). A group can move between the two.

> **Not tried on Cloudflare yet.** The server was run in Cloudflare's own runtime on one computer, with emulated D1 and R2. Nobody has deployed it, because only the owner of an account can. Commands and figures come from Cloudflare's documentation, read on 2026-12-19, and may have changed. [What to check first](#check-at-the-first-use) is at the end.

## What it costs

| Service | Free | Beyond it |
|---|---|---|
| Workers | 100,000 requests a day, 10 ms of processor time each | Requests fail until the next day. No charge |
| D1 | 5 million rows read and 100,000 rows written a day, 500 MB | Queries fail until the next day. No charge |
| R2 | 10 GB, 1 million writes and 10 million reads a month | **Charged:** $0.015 per GB a month ($0.0185 for new accounts from 2027), $4.50 per million writes, $0.36 per million reads |

- **Only R2 can cost money.** The server stops taking files at `RB_STORAGE_QUOTA_BYTES`, 9 GB unless you set another limit, and warns from 70 %. It does not count reads and writes of R2. The free plan's limit on requests bounds them: an ordinary group stays far below the free amount, but a member who sent requests all day for a month could cause a charge of some $20. Set a budget alert at Cloudflare too. It tells you; it does not stop anything.
- **Files.** 10 GB hold about 5,000 PDFs of 2 MB. 50 GB cost about $0.60 a month.
- **Records.** A new paper writes about 20 rows, so some 5,000 papers can be added in a day. A computer that asks whether there is anything new reads about 20 rows. Sharing a file reads about 200 rows, and about three more for every paper that was ever deleted; with 500 deleted papers that is some 1,800.
- **Going back in time and moving a group write every record anew.** In a trial with 2,500 records and 5,000 shared files the repair after going back wrote 7,200 rows, about three for each record. Filling a new server wrote 71,000, about four for each row that was copied: three rows for each file, and the records with their earlier states. The free plan allows 100,000 a day. If it is not enough, the server answers `not-ready`, or `fill-hosted` breaks off. Wait for the next day (UTC) and do the same again, or take Workers Paid for that month.
- **Workers Paid** ($5 a month) is needed only if the server runs into the limits above. It allows much more processor time.
- Free allowances can change. Local work goes on without the server in any case.

## Two ways to set it up

- **With ResearchBase's wizard** (recommended, [below](#set-it-up-with-researchbase)). No sign-in provider and no repository are needed. Members join with an invitation link, without an account anywhere. ResearchBase prepares a folder; you run one script in it once.
- **By hand, with a sign-in provider** your members already have, such as your institution's ([below](#set-it-up-by-hand-with-a-sign-in-provider)). This needs the repository.

## Set it up with ResearchBase

### What you need

- **A Cloudflare account**, which you make yourself at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up). ResearchBase never makes one, never signs in there and never sees your password.
- **R2 switched on** in that account (*R2 Object Storage* in the dashboard). Cloudflare may ask for a payment method first, also for the free amount.
- **A `workers.dev` name** for the account, the middle part of the server's address. If the account has none yet, the script's first deployment stops with Cloudflare's link for choosing one ([below](#when-the-script-stops)); choose it there and run the script again.
- **Node.js 22.13 or later** from [nodejs.org](https://nodejs.org), installed with its default choices.
- **ResearchBase** on the computer you use. Its installation brings the server (`resources\server` in its folder).

### Prepare the folder

1. In ResearchBase: *Sync and storage › Create a group on a server › No, I want to run one*. *At Cloudflare, prepared by ResearchBase* is chosen.
2. Give the server a name: 3 to 41 lower-case letters, digits or dashes, starting with a letter, such as `reading-group`. It becomes part of the address, `https://reading-group.<your workers.dev name>.workers.dev`. The database is called the same, and the bucket that name with `-files`.
3. Leave the storage at 9 GB, under the 10 GB that R2 keeps without charge, unless you mean to pay for more.
4. Choose *Choose a folder and prepare…*, and a folder that no cloud service synchronises, outside your library and outside any Git project, such as `D:\Servers`. A folder `reading-group` is made inside it. It holds:

   | File | What it is |
   |---|---|
   | `server-key.json` | The server's signing key. **Keep a copy apart from this computer.** With another key every member must join again, so never prepare a new folder for a server that is already at Cloudflare |
   | `operator.token` | Reads everything on the server, for backups and moves. Keep it like the key; never send it |
   | `creator-code.sha256` | Only the hash of the creator's code. The code itself stays in ResearchBase on this computer until your group exists |
   | `settings.json` | The name and the limit. Never change it: the script refuses what it did not expect. Before the first run, prepare the folder again instead; after it, put back your copy |
   | `deploy.mjs`, `package.json`, `package-lock.json` | The script, and the one exact version of Cloudflare's program `wrangler` it installs |
   | `server\` | The server from your installation, with its version and its licences |
   | `README.txt` | These steps, short |
   | `.gitignore` | Keeps the folder out of Git |

### Run the script

5. Open a terminal in the folder:
   - **Windows:** in File Explorer, right-click `reading-group` › *Open in Terminal*.
   - **macOS:** in Finder, right-click the folder, then *New Terminal at Folder* under *Services*.
   - **Linux:** in your file manager, right-click the folder › *Open in Terminal*.

   Or paste the two lines ResearchBase shows into PowerShell or your terminal. They are made for the system ResearchBase runs on (ADR 0056 §7).
6. Type:

   ```powershell
   node deploy.mjs
   ```

   It says each step as it goes:

   1. It installs wrangler at the version in `package-lock.json`, into the folder's `node_modules` only.
   2. Your browser opens Cloudflare's own page. Sign in there and allow wrangler. The terminal goes on by itself.
   3. It creates the database and the bucket, or finds them if a run before created them.
   4. It deploys once to learn the address.
   5. It stores the server's key, the operator's token and the creator's code's hash as secrets of the server, through standard input.
   6. It deploys again with the address, and asks the server whether it is ready.
7. At its end it shows the address, such as `https://reading-group.example.workers.dev`. Copy it.

Running the script again is safe: what exists is kept in `deploy-state.json`, nothing is made twice, and no key changes. Before it makes anything, it asks Cloudflare whether a server of that name already runs in the account with its own key. If one does, it stops and changes nothing: another folder's key would shut that group's members out. ResearchBase also refuses to prepare a second folder for a name it already prepared on this computer.

### Create the group

8. Back in ResearchBase, paste the address, give the group a name and your own name as the group will see it, and choose *Create the group*. ResearchBase signs in with this computer's key and the creator's code it kept, creates the group with you as its owner, and forgets the code.
9. Invite the first member: the group's *Members › Make an invitation*. Send the link. When they join, they read you the check code their screen shows, by phone or in person, and you type it to approve them.
10. **Make a second owner** as soon as one member is approved. Your key is on this computer only. If it is lost and nobody else is an owner, only you as the server's administrator can make a new owner ([below](#when-no-owner-can-sign-in-any-more)).
11. Put a copy of the whole folder, with `server-key.json` and `operator.token`, somewhere safe apart from this computer, such as a USB stick in a drawer. Keep the folder itself here for upgrades; you may delete its `node_modules`. Later runs of the script do not need the key files, but [backups](#back-it-up) need `operator.token` in the folder.

### When the script stops

It says what failed and that running it again goes on from there. The usual reasons:

| What it says | What to do |
|---|---|
| `npm, which comes with Node.js, was not found` | Install Node.js from nodejs.org with its default choices, open a new terminal, and run it again |
| `Installing wrangler did not work` | No internet, or a proxy that blocks `registry.npmjs.org`. Check the connection and run it again |
| `Signing in to Cloudflare did not work` | The browser page was closed or refused. Run it again and allow wrangler there |
| `The first deployment … did not work`, with a link to `…/workers/onboarding` | The account has no `workers.dev` name yet. Open the link, choose a name, run it again |
| `Listing your buckets did not work` or `Creating the bucket did not work`, with Cloudflare's words below | Most often R2 is not switched on. Switch it on in the dashboard (*R2 Object Storage*), then run it again |
| `Listing your databases did not work`, with Cloudflare's words below | Read Cloudflare's words; most often the sign-in has expired. Run it again |
| `A server named "…" already runs in this Cloudflare account, with its own key` | Nothing was changed. Run the script in the folder that put that server there, or put back your copy of it. If it is another server, prepare a folder with another name. If its folder is lost with every copy, see [below](#the-folder-or-its-key-is-lost) |
| `Asking Cloudflare whether a server named "…" already exists did not work` | Read Cloudflare's words below it; most often the connection or the sign-in. Run it again |
| `settings.json: …`, `… is missing` or `… is not the server’s key`, before the server is at Cloudflare | A file of the folder was changed. Forget the prepared server in ResearchBase and prepare a new folder |
| The same, with `This server is already at Cloudflare: put back the copy` | Put back the copy of the folder you kept. Do not prepare a new folder: see [below](#the-folder-or-its-key-is-lost) |
| `deploy-state.json is not as this script wrote it` | Put back your copy of the folder. Do not delete the file: the script would then take its own server for another one |
| `did not answer that it is ready (not-ready: This group server cannot start…)` | Wait a minute and run it again. If it stays, the reason is in the server's log: run `node ./node_modules/wrangler/bin/wrangler.js tail` in the folder, open `https://YOUR-ADDRESS/v1/health` in a browser meanwhile, and read the line `the server cannot start: …`. It names the setting; see [Settings](#settings). Stop the log with Ctrl+C |

### If the creator's code was used by another computer

Creating the group says the creator's code was *already used by another computer*. Somebody else's computer signed in with it first; only someone who had the folder or this computer could. Then:

1. In Cloudflare's dashboard, delete the worker `reading-group`, the D1 database `reading-group` and the R2 bucket `reading-group-files`. Nothing of value is in them yet.
2. In ResearchBase, forget the prepared server, prepare a new folder, and run its script.

A new secret alone would leave the other computer's account on the server.

### The folder or its key is lost

Cloudflare keeps the server's key, its operator's token and the hash of the creator's code as secrets of the server. Whatever happens to the folder, the group goes on working. The folder is needed for upgrades, and its `operator.token` for backups. Never prepare a new folder and run it as if the server were new: the script stops that, because a new key would shut every member out.

| What is lost | What to do |
|---|---|
| The folder, and you kept a copy | Put the copy back, whole, with its `deploy-state.json`, and go on as before |
| `server-key.json`, `operator.token` or `creator-code.sha256` only, after the first run | Nothing is needed for upgrades. Put back your copies: `operator.token` for backups, `server-key.json` for moving the group to another server one day |
| The folder and every copy | Adopt the server with a new folder, as below. The group keeps its key, so nobody joins again |
| The server was given another folder's secrets, and members' computers say it *did not prove that it is the one you joined* | In the folder that first put the server there, run `node deploy.mjs --store-secrets`. It stores that folder's three secrets again |

To adopt a server whose folder is lost with every copy:

1. Nothing needs to be forgotten in ResearchBase first: a prepared server whose folder is gone no longer stands in the way of its name.
2. Prepare a new folder with **the same name** and the same storage.
3. In the new folder, run `node deploy.mjs --adopt`, and sign in to **the same Cloudflare account**.
4. The script finds the server, its database and its storage by name, and changes neither its key nor its creator's code. It gives the server the new folder's operator's token, so that backups work again, and deletes the new folder's own `server-key.json` and `creator-code.sha256`, which were never the server's. From its first deployment until its last step, the server answers that it is not ready, usually for about a minute. If the script stops in between, correct what it says and run `node deploy.mjs --adopt` again soon: the group cannot work until it finishes.
5. You may then forget the new prepared server in ResearchBase, as the script says: its creator's code is of no use, since the group exists. Keep a copy of the new folder as in step 11. The adopted folder holds no server key and never can: `--store-secrets` is refused in it.

The old server key is still lost. Upgrades and backups work again, but moving the group to another server one day will need every member to join again.

### Upgrade the server

With a newer ResearchBase: *Create a group on a server › No, I want to run one › At Cloudflare › Upgrade a server I prepared…*, and choose the folder. It gets the new server and script; its key, token and settings stay as they were. Then run `node deploy.mjs` in it again.

### When no owner can sign in any more

If every owner's computer was lost, you as the server's administrator can make one person an owner again, once, of one group. Run these in the prepared folder, in PowerShell:

```powershell
function wrangler { node .\node_modules\wrangler\bin\wrangler.js @args }
$S = Join-Path $env:LOCALAPPDATA 'Programs\ResearchBase\resources\server\server.mjs'
```

On macOS or Linux, in a terminal, define the same two and use `"$S"` where the steps below say `$S`:

```sh
wrangler() { node ./node_modules/wrangler/bin/wrangler.js "$@"; }
S=/Applications/ResearchBase.app/Contents/Resources/server/server.mjs   # macOS
S=/opt/ResearchBase/resources/server/server.mjs                         # Linux, installed from the .deb
```

With the AppImage, unpack it first with `./ResearchBase-*.AppImage --appimage-extract`; the file is then `squashfs-root/resources/server/server.mjs`. These macOS and Linux lines follow where each package puts the server's files (ADR 0056); nobody has run them yet.

1. Find the group's identifier:

   ```powershell
   wrangler d1 execute reading-group --remote --command "SELECT id, name FROM workspace"
   ```

2. Make a recovery code of at least 16 characters, such as a long password from a password manager, and get its hash. `hash-code` reads the code from what you type: type it, press Enter, then Ctrl+Z and Enter on Windows, or Ctrl+D on macOS and Linux.

   ```powershell
   node $S hash-code
   ```

3. Store the hash, a colon and the identifier as the secret `RB_OWNER_RECOVERY`. wrangler asks for the value; paste it:

   ```powershell
   wrangler secret put RB_OWNER_RECOVERY
   ```

4. Give the code to the person by a way only they read, not in the same message as anything else about the group.
5. On their computer, in ResearchBase: *Add a group you belong to*, the server's address, *Continue*, *I have a recovery code from the server's administrator*, the code and their name, then *Become its owner*. They are an owner of that group at once.
6. Delete the secret afterwards. A code applies once, but a secret left set is one more thing to keep.

   ```powershell
   wrangler secret delete RB_OWNER_RECOVERY
   ```

## Set it up by hand, with a sign-in provider

### What you need

- An account at Cloudflare with R2 switched on. Cloudflare may ask for a payment method for R2.
- A provider that people sign in with (OpenID Connect), where you register a desktop application. Its redirect address is `http://127.0.0.1/callback`, with any port. You get an issuer and a client ID.
- A computer with Node 22.13 or later and this repository.

### Steps

Run these in `packages/server`. `npx wrangler@4` is Cloudflare's own program in its version 4; it asks you to sign in to your account.

1. Build the server:

   ```powershell
   npm install
   npm run build
   ```

2. Make the place for records and files:

   ```powershell
   npx wrangler@4 login
   npx wrangler@4 d1 create researchbase
   npx wrangler@4 r2 bucket create researchbase-files
   ```

3. Copy `wrangler.example.jsonc` to `wrangler.jsonc` and fill in what is in capitals. `RB_SERVER_PUBLIC_ORIGIN` is the address desktops use, such as `https://researchbase.your-name.workers.dev`. Sign-ins are bound to it. `RB_WORKSPACE_CREATORS` names who may create groups. Keep the bucket private: do not give it a public address.
4. Make the signing key and the operator's token, and store both as secrets. **Keep both files in a safe place.** With another signing key every member would have to add the group again. The token reads everything on the server.

   ```powershell
   node dist/server.mjs server-key D:\keys\server-key.json
   node dist/server.mjs backup-key D:\keys\operator.token
   Get-Content D:\keys\server-key.json | npx wrangler@4 secret put RB_SERVER_KEY
   Get-Content D:\keys\operator.token | npx wrangler@4 secret put RB_OPERATOR_TOKEN
   ```

5. Deploy it, and open `https://…/v1/health`. It answers `"ok": true`. If it answers `not-ready`, `npx wrangler@4 tail` shows the reason when you ask again.

   ```powershell
   npx wrangler@4 deploy
   ```

6. In ResearchBase, create the group with this address and invite the others.

## Settings

The wizard's script sets those it needs; set the others with wrangler (`--var` or `secret put`) only if the guide says so.

| Name | What it is |
|---|---|
| `RB_SERVER_PUBLIC_ORIGIN` | The address desktops use |
| `RB_SIGN_IN` | `key` (the wizard's), `provider` (the default where an issuer is set), or `provider,key` |
| `RB_CREATOR_CODE` (secret) | The SHA-256 of the creator's code, 64 hexadecimal characters. Only the computer that has the code may create groups |
| `RB_OWNER_RECOVERY` (secret) | Only for [recovery](#when-no-owner-can-sign-in-any-more): the SHA-256 of a recovery code, a colon, and a group's identifier |
| `RB_SERVER_OIDC_ISSUER`, `RB_SERVER_OIDC_CLIENT_ID` | The sign-in provider, by hand only |
| `RB_WORKSPACE_CREATORS` | By hand only: emails, separated by commas, of those who may create groups; `*` for anyone who can sign in |
| `RB_STORAGE_QUOTA_BYTES` | All files together, default 9 GB |
| `RB_LARGEST_FILE_BYTES` | One file, default 64 MiB, at most 95 MB (Cloudflare takes 100 MB in one request) |
| `RB_CLOSED` | `1` while the server is to answer nobody. `0` or nothing: open. With the wizard's folder: `node deploy.mjs --closed` |
| `RB_RESTORED_TO` | Only after [going back in time](#if-something-went-wrong). With the wizard's folder: `node deploy.mjs --restored-to <time>` |
| `RB_SERVER_KEY` (secret) | The signing key |
| `RB_OPERATOR_TOKEN` (secret) | For backups and for moving. Without it nobody can read the server as a whole |

A malformed `RB_CREATOR_CODE` or `RB_OWNER_RECOVERY` makes every group answer `not-ready`, until it is corrected. The answer does not say why: the reason is in the server's log (`wrangler tail`, as in [When the script stops](#when-the-script-stops)).

## Commands in the rest of this guide

They are written for the wizard's folder, in PowerShell, opened in that folder, after these two lines:

```powershell
function wrangler { node .\node_modules\wrangler\bin\wrangler.js @args }
$S = Join-Path $env:LOCALAPPDATA 'Programs\ResearchBase\resources\server\server.mjs'
```

`node deploy.mjs` installs `node_modules` again if you deleted it. Set up by hand, write `npx wrangler@4` for `wrangler`, `dist/server.mjs` for `$S`, and deploy with `npx wrangler@4 deploy` after changing `wrangler.jsonc`. The database is the server's name (`reading-group`), or `researchbase` if set up by hand.

## Back it up

Do this regularly, from a computer you trust. The backup is one encrypted file with all records and files.

```powershell
node $S backup-key D:\keys\backup.key
node $S backup E:\backups --key D:\keys\backup.key --hosted https://YOUR-ADDRESS --token .\operator.token
```

- The backup is read back before it gets its name. The server may be in use meanwhile.
- Beside the backups lies `access-ledger.json`, the newest list of who may do what. A restore needs it. **It is not encrypted** and names members and their emails.
- Keep the key in another place than the backups.
- While it runs, the command keeps an unencrypted copy of the records in the temporary folder of this computer. It removes the copy at the end. If the command was killed, the next backup removes what is older than a day.

## If something went wrong

**The database, not the files.** D1 can go back to any minute of the last 7 days (30 with Workers Paid):

1. Close the server: `node deploy.mjs --closed`.
2. `wrangler d1 time-travel restore reading-group --timestamp=2027-01-31T08:00:00Z`
3. Open it, telling it the same time: `node deploy.mjs --restored-to 2027-01-31T08:00:00Z`. Write the time in UTC, with the `Z`.
4. When the server answers, run `node deploy.mjs` with nothing after it, which takes `RB_RESTORED_TO` away. The next time you go back, name the new time.

**Never change the time once the server has answered,** also if it was wrong. Repairing twice would drop what members still have to send. The server refuses an earlier time for the same return. A later one it cannot tell from a new return, and would repair again. If the time was wrong, go back once more and name the right one.

Do not leave out steps 1 and 3:

- **Closing the server protects the group.** A server that is running goes on answering from the older database until somebody changes something.
- **Naming the time repairs the group.** The server takes who may do what from its access ledger in R2, so that nobody who was removed comes back. It also numbers everything anew. Without that, some members' computers would silently miss later changes. Everyone signs in again.
- **A server that was not told refuses to start only if it can see that the database is older.** It sees that members, roles, projects or shared files changed since, and changes of records once a day and after every 200. It cannot see that only the last few records are missing, that an invitation was withdrawn, or that a sign-in was ended. Invitations and sign-ins from before would then be valid again.

Papers and notes that members sent after that time are still on their own computers, and each is asked what to do with them. A PDF shared after that time has to be shared again; its bytes stay in R2 until a month after they were stored and are then removed, without counting towards the limit on files.

**Everything, or the account.** Restore a backup, as in the next section.

## Move a group

**To a computer of the group:** set `RB_CLOSED`, make a backup, and restore it there with the signing key you kept ([SELF_HOSTING.md](SELF_HOSTING.md#restore)).

**To Cloudflare, from a computer of the group or from another account:**

1. Stop the old server, make a backup, and restore it into a new folder. Do not start a server on that folder.
2. Set up a new server as above, with the signing key of that folder, with `RB_CLOSED` set to `1`, and with the operator's token. Create D1 and R2 for it anew: do not use those of an earlier server.
3. Fill it, then deploy without `RB_CLOSED`:

   ```powershell
   node $S fill-hosted https://YOUR-ADDRESS --token .\operator.token --from D:\restored
   ```

If it breaks off, run it again. Only a closed server that nobody has signed in to is filled. Computers that a member removed are told so by the new server too.

If the address changes, members add the group again under the new one. The same address can be kept only with a domain of your own.

## Check at the first use

Please report what you see as an issue.

1. The wizard's way from the start: `node deploy.mjs`, the address, creating the group, a member joining with a link and the check code. Its parts were tested against a stand-in for Cloudflare's program, not against Cloudflare.
2. Signing in, and sharing a file of about 60 MB.
3. The processor time of a request, in Cloudflare's dashboard. On the development computer the longest took 3 ms on average; the free plan allows 10 ms. Look at it again once the group has thousands of files and deleted papers.
4. That the daily run appears there once a day and succeeds.
5. A backup, and restoring it on your own computer.
6. That a request with eight changes is not refused for too many queries. The server counts on D1 taking a batch as one query, as it does on the emulator.
7. Whether R2 asks for a payment method, and the place where D1 and R2 keep the data. The script creates both where Cloudflare chooses. If your institution asks for a region, create them yourself in the dashboard before the first `node deploy.mjs`, in that region: the D1 database named like the server, such as `reading-group`, and the R2 bucket with `-files`, such as `reading-group-files`. The script finds them by name and uses them.
8. Two things the script takes from wrangler 4.173.1's source, not from a run: `wrangler secret list` for a server that does not exist ends with `Worker "<name>" not found.`, and `wrangler secret bulk` changes only the secrets it is given. If the first is worded otherwise, every new folder stops at "Asking Cloudflare whether a server … already exists did not work", which is safe. The second matters for adoption: after it, `wrangler secret list` must still show `RB_SERVER_KEY`.
9. Going back in time once, before the group relies on it: add a paper, go back to before it with the steps above, and see that the server answers, that everyone signs in again, and that the paper is offered to be sent again.
