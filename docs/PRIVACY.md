# Privacy

**ResearchBase sends nothing by itself.** It has no account of its own, no statistics and no crash reports. It looks for updates only when you ask, or once a day if you turn automatic checks on in *Settings › Updates*. Your library is in a folder on your computer ([INSTALL.md](INSTALL.md#where-your-library-is)).

## What leaves your computer, and when

| You do this | Goes to | What goes |
|---|---|---|
| Add a paper by DOI or arXiv ID | Crossref or arXiv | That identifier |
| Search in Discover | The services you left switched on: OpenAlex, Crossref, arXiv, and Semantic Scholar if you switched it on | Your words, or identifiers of published papers. Never the title of a paper marked as unpublished |
| Open Google Scholar, Google, Bing or DuckDuckGo | Your browser | Your words |
| Search the internet | Brave Search with your key, or your SearXNG server | Your words |
| Get a PDF | The host that OpenAlex names. You see it first | The request for that file |
| Ask a model, or *Ask an agent* in Discover | The address you set up | The text you see before it goes, unless you turned that preview off. An agent that searches the internet passes your words on to services ResearchBase does not see |
| Share papers with AI applications | The application on this computer, and from it its provider (Anthropic, OpenAI) | The parts you shared, when the application asks, under your plan's terms. Any program on this computer that holds the connection's token can read them |
| Join a group and share | The group's server, and its sign-in provider through your browser | What you share, and your changes to it |
| Work in a group in a shared folder | The shared folder, and so your storage provider (Google, Microsoft or another) through its own application | Encrypted files: what you share and your changes to it, and who is in the group. ResearchBase itself never signs in to the provider |
| Keep backups in OneDrive | Microsoft | Encrypted copies |
| Keep copies of backups in a folder that a service synchronizes | That service | Encrypted copies |
| Look up details of papers | Crossref, arXiv, OpenAlex | The DOI or arXiv identifier, or the titles you ticked. You see the list first. Papers marked as unpublished or under review never go |
| After an import, if you agreed once | Crossref, arXiv | Only the identifiers printed on new PDFs |
| Import from Zotero | Zotero on the same computer | Nothing leaves the computer. Files are copied only from folders you have seen and allowed |
| Press a link | Your browser, after a question | The address |
| Check for updates, or turn automatic checks on | GitHub | A request for the list of ResearchBase's releases. When you download one, the request for its files. Nothing of your library |

Each service also learns your network address and the time, as with any website.

- **Nothing is taken for public by guessing.** The text of a paper goes to a model outside this computer only after you confirmed that the paper is public, or set a rule for it yourself. What a file, Zotero or a service says about it is not enough.
- **You can forbid it.** AI is off until you set it up. Every discovery service has a switch. A project can forbid AI for its papers, and that they are looked up outside. A paper can be kept from every model.
- **A search around a paper** tells the service which paper interests you. Think of that with sensitive work.
- **A model in the cloud** gets the text of the paper. What its provider does with it is in that provider's terms.

## What stays

- Your notes, highlights, reading status and history, nuggets and links are yours alone. A group never gets them, and is not told about them.
- Keys and sign-ins are encrypted with your operating system's protection, for your account on this computer. If the system offers none, they last until you close ResearchBase. They are in no backup and no export.
- **The library itself is not encrypted.** Whoever can use your account on this computer can read it. Use the encryption of your system's disk (BitLocker, FileVault, or LUKS on Linux).
- The log (`logs/researchbase.log`) is on your computer only. Look through it before you send it to anyone.

## In a group

- **Whoever runs the server can read what is shared there.** The files are not encrypted for them.
- Members see each other's names. Admins and owners also see addresses.
- Each computer is named at the server by its system only, such as “A Windows computer”, never by the name the computer has on its network, which often holds a person's name. You see these names under *Your computers*.
- The server records who gave or took away access.
- **Deleting a paper or withdrawing a file** takes it from the members. The server keeps its bytes, and its backups keep them too.
- What somebody copied, exported or printed cannot be taken back.
- **A PDF shared for Internal Research Group Reading** goes to the server like any shared file, and is read only by the project's members in ResearchBase. The server records who shared it, on what basis, and who turned the option on or off. *Remember my preference for this project* is kept on your computer only.

## In a group in a shared folder

- **The group's records and files in the folder are encrypted** with keys only the group's computers hold; beside them is a small marker file, `researchbase-group.json`, that names no one. Your provider, and anyone who can open the folder without being in the group, see file names of random letters, sizes rounded up, and when files change; and everyone the folder is shared with can see that a group is there.
- **Anyone who has the folder and a member's computer can read what that member reads.** There is no server between them.
- Members see each other's names, roles and numbers of computers.
- **Removing someone does not take back what their computers already received.** Also stop sharing the folder with them in your provider.
- Your private notes, reading status and own library never go to the folder.

Every promise and limit of this mode: [SHARED_FOLDER_GROUPS.md](SHARED_FOLDER_GROUPS.md).

More detail, with the threats that were considered: [SECURITY.md](SECURITY.md).
