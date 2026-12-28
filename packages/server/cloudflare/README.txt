ResearchBase group server for Cloudflare
=========================================

ResearchBase prepared this folder. Nothing has been sent to Cloudflare yet.

What you need
  - A Cloudflare account. Cloudflare may ask for a payment method before it switches R2, its file storage, on.
  - Node.js 22.13 or later from nodejs.org, installed with its default choices.

What to do
  1. Open a terminal in this folder. In Windows' File Explorer: right-click the folder, "Open in Terminal".
  2. Type:   node deploy.mjs
  3. Your browser opens Cloudflare's own sign-in page. Sign in there.
  4. When it says "Done", copy the address it shows and paste it in ResearchBase.

The script installs Cloudflare's program, wrangler, at the exact version named in package-lock.json, in this folder
only. It creates the database and the file storage, stores the three secrets, and deploys the server. If a step fails,
read what it said, correct it, and run node deploy.mjs again: what was done is kept, and nothing is made twice.

The files
  server-key.json      The server's signing key. Keep a copy apart from this computer, such as on a USB stick in a
                       drawer. With another key, every member would have to join the group again: never prepare a new
                       folder for a server that is already at Cloudflare.
  operator.token       Reads everything on the server, for backups and moves. Keep it like the key, never send it.
  creator-code.sha256  Only a hash; the code itself is kept by ResearchBase on this computer until you created your group.
  settings.json        The server's name and limits. Never change it. Before the first run, prepare the folder again
                       instead; after it, put back your copy.
  deploy-state.json    What already exists at Cloudflare. Written by the script; keep it with the folder.
  wrangler.jsonc       Written by the script. It holds no secret.
  server/              The server itself, from your ResearchBase installation.

After the group is created
  - Keep a copy of this whole folder, with server-key.json and operator.token, in a safe place apart from this
    computer. Later runs of the script do not need the key files; the guide's backups need operator.token.
  - You may then delete this folder's node_modules. Keep the rest to upgrade the server later
    (ResearchBase: Create a group > No, I want to run one > At Cloudflare > Upgrade a server I prepared).
  - If this folder or its key is lost, read "The folder or its key is lost" in the guide, CLOUDFLARE_SETUP.md,
    before you do anything else.
