# MacMail

A mail app for Apple Silicon Macs, for Gmail, Zoho and other IMAP accounts. Two things set it apart from most mail apps:

- **A message you send is never lost.** The compose window closes only once the message is safely on the drive. MacMail then keeps trying until it finds the message in your Sent folder, and tells you when it cannot.
- **Pasting is clean.** By default, pasted text keeps its links and bulleted lists and loses every other kind of formatting. A settings page changes what is kept.

> [!WARNING]
> MacMail is not ready for real mail. It opens with two demo accounts, whose invented mail is on fake servers inside the app, and connects to nothing else. [docs/status.md](docs/status.md) says what works today.

## License

[MIT with the Commons Clause](LICENSE). You may use, copy and change MacMail for free, at work too. You may not sell it, or sell a product or service whose value comes mostly from it. Because of that limit this is source-available software, not open source.

This is a personal project. There is no support, and issues and pull requests may go unanswered. There is no download of the built app yet.

## How it is put together

MacMail is an Electron app written in TypeScript. It runs as three kinds of process:

| Part | Folder | Does |
|---|---|---|
| Main process | `src/main/` | windows, menus, notifications, the Keychain, saving attachments, opening links, and what a window is allowed to reach |
| Engine | `src/engine/` | the databases, every mail connection, the pictures of messages from the internet, and the demo with its fake servers. A crash in a window cannot take a message with it |
| Windows | `src/renderer/`, `src/preload/` | what you see. Windows are sandboxed: they have no Node, no network and no disk, and ask the main process through the short list of calls in `src/shared/bridge.ts` |

`src/shared/` holds the types and names that more than one part uses. `src/fakes/` holds the fake Gmail and Zoho servers, for the demo and the tests: `server.ts` is what both share for reading mail, `smtp.ts` takes the mail that is sent, and `bounceReports.ts` writes what comes back when somebody does not exist, which is anybody at `bounce.example`. `pictures.ts` is the web server with the pictures of one message. `gmailThreads.ts` and `searchText.ts` add thread ids and the search in encoded text.

The engine has two databases. `src/engine/cache/` is for `cache.db`, which can be downloaded again, and `src/engine/sync/` keeps it like the server. `src/engine/sending/` is for `outbox.db`, which holds the drafts, the messages to send and the history of those that were sent, and which the app never deletes:

| File | Does |
|---|---|
| `outbox.ts`, `drafts.ts` | what the rest of the app calls, and the events |
| `compose.ts` | makes the finished message once, so that every attempt sends the same, and the server's copies of drafts |
| `answer.ts` | what a reply, a forwarded message and one that is sent again begin with |
| `store.ts`, `schema.ts` | the states of a message, and every change of them |
| `sender.ts` | decides for one account what is sent when, and looks for the copies |
| `smtp.ts` | the only place that connects to a server for sending: one attempt |
| `draftStore.ts` | the drafts on the disk, and what is known of their copies |
| `draftCopier.ts` | keeps one copy of each draft of an account on the server |
| `correspondents.ts` | whom the user has written to, and who is not to be suggested |
| `bounceReport.ts` | reads a report about a message that did not arrive |

`src/engine/sync/sentFolder.ts` finds copies in Sent and files our own, and `draftsFolder.ts` beside it does what drafts need in Drafts and Trash. `src/engine/draftStarter.ts` makes drafts from messages of the mail folders, and `src/engine/errands.ts` marks those that were answered. `src/engine/people.ts` finds the people who are offered while a recipient is typed.

A message is shown in a frame of its own, from `app://message`, where no script runs and nothing is loaded. `src/renderer/messageFrame.ts` cleans it and makes the frame, and `src/main/messagePages.ts` serves what is in it with the frame's policy, once. More about reading a message:

| File | Does |
|---|---|
| `src/shared/pictures.ts` | what counts as a picture and as the address of one |
| `src/engine/remotePictures.ts` | the only place that asks web servers for something: the pictures of a message, and what is refused |
| `src/engine/messagePictures.ts` | whether that is allowed without asking |
| `src/renderer/messagePictures.ts` | what the window knows about the pictures of an open message |
| `src/renderer/measuring.ts`, `measuring.html` | how high a message is, and how wide for the paper |
| `src/renderer/printing.ts`, `src/main/printing.ts` | which message is printed with which head, and the hidden window for it |
| `src/shared/messageStyle.ts` | what every message begins with, wherever it is laid out |
| `src/renderer/darkColors.ts` | turns the colors of a message around for a dark window, only where it is read |

New mail is found by `src/engine/sync/downloader.ts` and told by `src/engine/newMail.ts`. In `src/main/`, `newMailText.ts` says what a notification says, `newMailNotices.ts` shows it, and `unreadCount.ts` keeps the number in the Dock. The menu commands are listed in `src/shared/commands.ts`.

Lists, conversations and folders have these parts:

| File | Does |
|---|---|
| `src/shared/lists.ts` | what a window asks for a list, and what it gets: rows of one or more messages |
| `src/shared/folderRules.ts` | which names a folder can have, and which folders stay as they are |
| `src/engine/cache/conversations.ts` | which messages belong together |
| `src/engine/cache/lists.ts` | the mailboxes of all accounts, the filters, the rows, and where a message in such a list is filed from |
| `src/engine/serverSearches.ts`, `sync/serverSearch.ts` | the search on the servers, for all accounts and for one |
| `src/engine/folders.ts`, `sync/folderWork.ts` | making, renaming and deleting folders: what has to be true first, and the steps on the server |
| in `src/renderer/`: `listRows.ts` | which messages a row has, and which rows stay selected |
| `reading.ts`, `Conversation.tsx` | what is open in the pane, and how a conversation looks there |
| `MessageButtons.tsx` | the buttons between the head of a message and its text |
| `folderActions.ts`, `FolderDialogs.tsx` | the questions about folders |
| `ListEnds.tsx` | the filters above the list and the search on the server below it |

What the main window knows and does is in `src/renderer/mailWindow.ts`, apart from drawing it, so that tests can use it without a page. The files beside it are its parts: `Sidebar.tsx`, `MessageList.tsx`, `MessagePane.tsx` and so on.

What becomes of a message after the user has pressed Send:

| File | Does |
|---|---|
| `src/shared/outbox.ts` | the states of a message, and what windows and engine tell each other about it |
| `src/main/sending.ts` | answers the main window about the Outbox, asks what has to be asked before quitting, and joins the parts below |
| `src/main/quitting.ts` | the order of quitting: which windows save when, what is waited for and how long, and what the user is asked |
| `src/main/outboxNotices.ts` | the system's notifications |
| `src/main/networkWatch.ts` | notices that the network has returned, also while no window is open, so that the engine connects and sends at once |
| `src/renderer/outboxWindow.ts` | what the main window knows and does about the Outbox, without drawing it |
| `src/renderer/outboxWords.ts` | what is said about each state, and which buttons it has |
| `OutboxList.tsx`, `OutboxPane.tsx`, `SendingNotices.tsx` beside it | the list, the message with its history, and the notices with "Undo" |

The settings window has the same parts: `settingsWindow.ts` is what it knows and does, and `SettingsWindow.tsx`, `Accounts.tsx`, `AccountForm.tsx`, `OtherAddresses.tsx`, `AccountCheck.tsx`, `Reading.tsx`, `Composing.tsx`, `Signatures.tsx`, `SignatureEditor.tsx`, `Pasting.tsx` and `Notifications.tsx` draw it. `base.css`, `page.ts` and `Question.tsx` are shared with the main window.

Mail is written in windows of their own, one for each draft at most. `src/main/writingWindows.ts` keeps which window has which draft, and a window can only read, save and send its own. It also saves, holds and closes them all before the app quits or shows other accounts. A page that breaks down while it is saving counts as not saved. The text is edited with Squire, in a frame where no script runs, by the page around it:

| File | Does |
|---|---|
| `src/shared/writing.ts` | the calls of such a window, its commands, and the fonts, sizes and colors to choose from |
| `src/main/writingMenu.ts` | what the menu bar has while such a window is in front |
| in `src/renderer/`: `writingWindow.ts` | what the window knows and does: saving, files, questions, sending |
| `WritingWindow.tsx`, `Recipients.tsx`, `SendMenu.tsx`, `LaterDialog.tsx`, `FormatBar.tsx` | draw it |
| `sendLater.ts` | the times to choose from, and how a time is said |
| `suggestions.ts` | the people below a field for recipients, and the keys for them |
| `signatureText.ts` | puts the signature into the text, finds it again, and notices when the user has changed it. `src/shared/signatures.ts` says which address has which |
| `mailLink.ts` | reads a `mailto:` link. `src/main/mailLinks.ts` takes links from macOS, from a second start of the app and from messages, and lets them wait until the app is ready |
| `messageText.ts` | joins the editor, the quotes and the pictures |
| `textEditor.ts`, `editorHtml.ts` | everything that has to do with Squire, whose code `scripts/build.ts` makes work in a frame |
| `writtenHtml.ts`, `writtenText.ts` | make the message of what is in the editor, as HTML and as plain text |
| `quotes.ts`, `quoting.ts` | the quote in the editor and in the message, and what stands above it |
| `storedText.ts` | reads the text of a draft for the editor |

What someone pastes into a message is made anew by `src/renderer/cleanPaste.ts`: `readPasted.ts` reads the copied HTML into lines, lists, quotes and tables, `pastedStyles.ts` finds what the text looks like, and only what the choices in `src/shared/pasting.ts` allow is written again. The windows for writing and the sample in the settings use it.

`src/main/settingsFile.ts` keeps the settings and the user's accounts in `settings.json`, with passwords encrypted by `vault.ts`, and `settingsCalls.ts` answers the settings window. The engine is told accounts and settings when it starts and when they change:

| File in `src/engine/` | Does |
|---|---|
| `ownAccounts.ts` | the user's own accounts, in the place of `demo.ts` |
| `signInCheck.ts` | signs in to both servers of an account and says what went wrong |
| `accountCheck.ts`, `draftCheck.ts`, `checkStep.ts` | the check of a whole account, its part about drafts, and what a step of it can fail with |
| `testMessage.ts` | how the message and the draft of the check are recognized |

The demo keeps everything in the folder `demo` of the app's data, and the user's own accounts in `mail`. "Reset Demo Mail" in the File menu brings back the invented mail, "Demo Servers" beside it makes its servers fail, and "Check This Mac…" in the Help menu opens the self-test.

Other folders: `scripts/` builds, packs, installs and checks the app. `tests/e2e/` starts the whole app and uses it, and `crash.spec.ts` there kills it 100 times while it sends. Unit tests sit next to the code they test.

## Work on it

You need Node 24.24 or later in the 24 line. A Mac is not needed: the app builds, packs and runs its tests on Linux, and shows Mac-only results as "Not run" there.

```sh
npm ci
npm run setup:electron
git config core.hooksPath .githooks
npm run smoke
```

| Command | Does |
|---|---|
| `npm run smoke` | lint, type check, private-text and license checks, unit tests |
| `npm start` | builds and opens the app |
| `npm run e2e` | builds the app and tests it as a whole. On Linux without a screen, put `xvfb-run -a` in front |
| `npm run package` | makes `out/MacMail-<version>-arm64.tgz`: the app and its install script |

To install a packed app, unpack the file on the Mac and run `bash install.sh` in the unpacked folder. The script signs the app with a local signature, which is enough for the Mac it was installed on. The same steps update it. Mail and settings are kept elsewhere and are not touched.

## Read next

1. [docs/status.md](docs/status.md): what works, what is next, known gaps.
2. [docs/versions/v1/plan.md](docs/versions/v1/plan.md): what version 1 will do and how, with the checks each stage has to pass.
3. [docs/facts.md](docs/facts.md): what has been measured, and what is still a guess.
4. [docs/versions/v1/decisions.md](docs/versions/v1/decisions.md): smaller choices and their reasons.
5. [CLAUDE.md](CLAUDE.md): the rules for the AI agents that write most of this code.
