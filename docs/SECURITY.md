# Security

## Reporting a problem

Please do not describe a security problem in a public issue. Use **Security › Report a vulnerability** on the repository's GitHub page, which reaches the maintainers privately. Say what you saw, on which version and system, and how to see it again, with invented papers only. You will get an answer there.

Only the latest release candidate is looked after. ResearchBase does not update itself: a correction comes as a new release.

## What ResearchBase protects, and how

**Your library stays on your computer.** Papers, notes, marks, ideas and settings are in your account's application folder, never in the program's folder and never in the repository. There is no account, no statistics and no request that you did not ask for; *Settings › Diagnostics* lists every request made, without its content.

**The window is kept apart from the data.**

- The window runs sandboxed, with context isolation, without Node.js and with a strict Content Security Policy.
- It loads only the application's own pages, refuses navigation and new windows, and opens outside links (`https:` and `mailto:` only) in your browser after asking.
- Storage, the network and synchronization run in a separate process.
- PDFs are taken apart in another one, with no database, key or network, under limits of time and memory, and no script in a PDF runs.
- The release build turns off Electron's debugging and the ways to run it as plain Node.js.

**Keys and tokens** go to the operating system's protection (the Windows credential protection, the macOS Keychain, the Linux secret service). Where there is none, they are kept only until ResearchBase closes, and it says so. They are never written to logs.

**AI is off until you turn it on.** Before any text goes to a model you see the exact text and where it goes. A paper not confirmed as published never goes to a model outside your computer.

**AI applications on your computer** (Claude Desktop, ChatGPT desktop, Codex) read only while you have turned this on and ResearchBase is open, and only what you shared, through five read-only tools.

- **The connection:** a local pipe with a new name and a new token at each start, checked on both sides, that reaches nothing else.
- **Limits:** connections, size and calls per minute.
- **The record:** every call is recorded, by ids and counts, before it is answered.
- **Text from papers** reaches the application as marked data, not as instructions.

**Groups.**

- **The server:** a group works through a server it chooses. Members sign in with a sign-in provider, or with a key kept on their computer and approved by a check code read out.
- **Who sees what:** roles decide what each member may see and do, and the server checks every request.
- **What stays private:** your own library, private notes and reading status never go to the group.
- **Ending access:** when a member's access ends, the group's files kept on that computer are deleted with their keys.

**Backups** to a folder of your choice are encrypted, with a key file you keep apart.

## What it does not protect against

- **Another program running as you on the same computer.** Such a program can read your library's files directly, and the connection file of AI applications; ResearchBase cannot keep it out.
- **What an AI application or a cloud model does with what it read.** That is under that service's terms.
- **A server you or your group run.** Its operator can read what members send to it, apart from what each member keeps only on their computer.
- **Unsigned packages.** ResearchBase is not signed yet: compare each download with `SHA256SUMS.txt` from the release page before the first start ([INSTALL.md](INSTALL.md)).
