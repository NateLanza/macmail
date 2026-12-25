# MacMail version 1: plan

What version 1 does, how it is built, and the checks each stage has to pass. The app is for one person at first. Two goals outrank everything else: a sent message is never lost, and pasted text keeps only its links and bulleted lists unless a setting says otherwise.

**The parts it is built from.** In the app: `electron`, `imapflow` (reading mail), `nodemailer` (sending), `postal-mime` (parsing), `squire-rte` (the editor), `dompurify` (cleaning HTML), `react`, `react-dom`, `@tanstack/react-virtual`, `zustand` and `zod`. For building and testing: `typescript`, `vite`, `@vitejs/plugin-react`, `vitest`, `playwright`, `@biomejs/biome`, `@electron/packager`, and the fake mail servers `imapkit` and `smtp-server`, which demo mode also ships. Each joins the repository in the stage that first uses it.

**Irreversible actions** (deleting forever, emptying Trash, deleting a folder) stay off on real accounts until they are turned on in Settings.

**Passwords.** Each account signs in with an app password, typed into the app on the Mac and stored encrypted with a key from the macOS Keychain. It never enters a log or this repository.

## 1. Scope

**In v1**

| Area | Features |
|---|---|
| Accounts | Gmail, Zoho and any other IMAP account; several of each; per-account name, signature and extra From addresses |
| Mailboxes | combined Inbox, Flagged, Drafts and Sent; each account's own folders and Gmail labels; an Outbox; unread counts; create, rename and delete folders |
| List | newest first; conversation grouping that can be turned off; unread, flag, attachment and replied marks; filter to unread, flagged or with attachments; multiple selection |
| Reading | HTML and plain text; remote images off until allowed, for one message or always for a sender; attachments with Quick Look and save; show headers and source; print; zoom |
| Actions | reply, reply all, forward; read and unread; flag; archive; move by menu, drag or shortcut; delete to Trash; delete forever and empty Trash, with a confirmation; junk and not junk; undo for all but the permanent ones |
| Writing | a separate window for each message; font, size, bold, italic, underline, strikethrough, text color, highlight, alignment, bulleted and numbered lists, indent, quote, link, inline images, clear formatting, undo and redo; To, Cc, Bcc and From, with address completion from past mail; attachments by button or drag; drafts saved as you type and copied to the server; edit a draft; edit a sent message as a new one; spelling check. The server's copy of a draft is updated 30 seconds after typing stops, at most every 2 minutes, and on closing; a draft with more than 5 MB attached is copied only on closing |
| Sending | the outbox in section 3; undo send (0 to 60 seconds, default 10); send later; a warning for a missing attachment or an empty subject |
| Pasting | section 4, with its settings page |
| Checking mail | new mail pushed to the app within seconds; a full check every 30 seconds by default (15 seconds to 10 minutes); at once after sleep or a network change; a manual button |
| Search | instant over everything downloaded, and the server's own search for the rest |
| Mac | notifications, unread count on the Dock icon, default mail app for `mailto:` links, menus and Apple Mail's shortcuts, light and dark |
| Settings | accounts, checking, composing, pasting, reading, notifications, signatures |

"Edit" is read as editing drafts and reusing sent messages. A received message cannot be changed on a mail server.

**Not in v1, offered as v2:** redirect (Zoho refuses a From address that is not the account's own), rules, snooze and follow-up reminders, smart mailboxes, templates, import and export, encryption (S/MIME, PGP), OAuth sign-in, automatic updates, the macOS Contacts app. Gmail's and Zoho's own filters keep running on their servers, so existing rules there still apply.

Send later works only while the Mac is awake and the app is open. The window says so when it is used.

## 2. Design

**Processes.**
- *Main:* windows, menus, Keychain, notifications.
- *Engine:* a separate background process that owns the databases and all IMAP and SMTP connections. A crash in a window cannot take a message with it. It is plain Node code, so its tests run without Electron.
- *Windows:* the main window, one for each message being written, settings. Sandboxed, no Node access; they reach the engine through a short list of typed calls, each checked with a schema.

**Two databases** (SQLite, built into Electron) for each set of accounts, the demo's and the user's own.
- `outbox.db`: drafts, the outbox, the send log, attachments being sent. Flushed to the drive on every write (`synchronous=FULL`, `fullfsync=ON`). Never deleted by the app, and copied to a dated file before any change to its structure.
- `cache.db`: folders, headers, bodies, the search index, and changes waiting to reach the server. It can be deleted and downloaded again, except for the waiting changes, so "rebuild mailbox" sends those first.

**Settings** are in a file of their own, `settings.json`, which only the main process reads and writes: the settings, and the user's accounts with their passwords encrypted by a key in the Keychain. It is written whole or not at all.

**Sync, for each account.**
- One connection waits on the Inbox for new mail (IDLE). A second does everything else.
- Every check asks for the state of all folders in one command and opens only those that changed. Flag changes come from CONDSTORE; deletions from comparing message numbers, because neither provider offers QRESYNC.
- A changed `UIDVALIDITY` discards that folder's cache and downloads it again.
- First download: headers of the newest 2,000 messages of each folder, then the rest in the background; bodies of the last 30 days, others when opened.
- Downloads stay under a limit for each account, because a blocked account is blocked for every client, Apple Mail included. Gmail: 1,000 MB a day of its 2,500 MB, which Apple Mail shares while both run. Zoho: 100 MB in any 15 minutes, of 250 MB (personal) or 1 GB (organization).
- Changes the user makes show at once, go into a waiting list on disk, and are repeated until the server confirms. If the server refuses one, the message returns to where it was and the app says why.
- **A waiting change names its message, not only its number.** It carries the folder's `UIDVALIDITY`, the UID, and the Message-ID or `X-GM-MSGID`. If `UIDVALIDITY` has changed, the app finds the message again by its ID. If it finds none, or more than one, it drops the change and says so. It never acts on a number alone.
- Deleting forever names the exact UIDs (`UID EXPUNGE`). A plain `EXPUNGE`, which would also remove what another client had marked, is never sent.

**Provider differences.**
- Gmail: labels appear as folders. Archive is a move from Inbox to All Mail; delete is a move to Trash. The same message in several labels is one message, matched by `X-GM-MSGID`.
- Zoho: special folders are found by `SPECIAL-USE`, then `XLIST`, then name. Archive uses the Archive folder and offers to create it when it is missing.

**Showing mail.** In this order: clean the HTML with DOMPurify as the last step before display; show it in a frame with scripts, forms and same-origin access off and a policy that blocks all loading; block every network request from every window in the main process, except images the user allowed; open links in the default browser, only `http`, `https` and `mailto`, with the true address shown on hover; save attachments to a random folder, mark them as downloaded so that macOS checks them, and never open programs or scripts directly.

**Time.** Every timer reads one clock that tests can move forward, so the retry steps and waits below are tested without waiting for them.

**Safety gate.** Until the owner approves real accounts, one function through which every connection passes refuses any host other than this computer. Opening it is a one-line change in its own pull request.

**Demo mode.** The app can start with two made-up accounts on fake servers inside it: one set up like Gmail, one like Zoho (section 6). Each stage can be tried this way, without signing in to anything. All demo mail is invented. Demo data has its own folder, apart from real accounts. The fake servers' state is saved there on quitting, so a restart finds the same mail, and a menu item resets it.

**Installing.** `npm run package` makes one compressed file with the app and an install script. The script signs the app on the Mac with a local signature, puts it in Applications and opens it. The same script updates it. Mail and settings are in another folder and are not touched.

## 3. Sending: how a message cannot get lost

States: `draft`, `waiting` (undo delay, send later), `sending`, `accepted`, `confirmed`. Problem states: `retrying`, `unclear`, `needs attention`. A message that the user gives up is `given up`, and only its history stays.

Each recipient has a state too: `open`, `accepted`, or `refused` with the server's words. An attempt goes only to those that are open, so nobody gets a message twice because of somebody else.

Only one message of an account is on its way at a time. A failure of the server or the network holds back all messages of that account, a failure of one message only that one.

1. Send writes the message, its attachments' contents and its fixed Message-ID to `outbox.db`. **The window closes only after that write succeeds.** If it fails, the window stays open and says so.
2. The undo delay and send-later time are stored with the message. Quitting or crashing during the delay changes nothing: the message is sent at the next start. For a wait of up to a minute the main window says "Sending to …" with the seconds that are left and "Undo". Undo makes the message a draft again and opens it. In the last moment either undo or sending wins, and the window says which.
3. Before each attempt the app records that it is starting. It records again just before it hands over the **end** of the message body, because a server takes a message only after its last line. That line cannot leave before the record is on the drive.
4. The server's yes makes it `accepted`, with the server's reply kept in the log.
5. The app then looks for the message in the account's Sent folder and makes it `confirmed`. It matches on our Message-ID, Google's copy of the original ID, or a random marker header. If the message is accepted but no copy appears within 2 minutes, the app puts its own copy in Sent.
6. A temporary failure **before the end of the body is handed over** (no network, a timeout, a connection lost in the middle of the body), or a "try later" reply at any step, is `retrying`: after 10 seconds, then 30, 60, 2 minutes, then every 5 minutes, and at once when the network returns. After 15 minutes without success the user gets a notification, and retrying goes on.
7. A refusal (wrong password, refused address, too large) is `needs attention`: a notification, a red Outbox in the sidebar, and the server's own words. The message stays until the user sends it again, edits or deletes it.
8. After the end of the body is handed over, the app waits up to 10 minutes for the server's reply. No reply in that time, a lost connection or a crash is `unclear`, never `retrying`. The app looks in Sent at once and again every 15 seconds. Found: `confirmed`. "Not found" counts only from a look that succeeded at least 5 minutes after the app knew that the message was unclear, so time without a network does not count. Then it is sent again with the same ID only when this account has filed sent copies by itself before, since then a missing copy shows it was not accepted. Otherwise the user is asked: send again, or mark as sent. Until then the Outbox offers no button for the message, because the app can still find out.
9. If the server says "later" for some recipients, only they are tried again. If it refuses some for good, the message becomes `needs attention` as soon as nobody is left to try, naming who did not get it, with one button to send to those people only.
10. Bounce reports are matched to the original: the sent message is marked "Not delivered to ..." and the user is notified. The Outbox stays red until the user has looked at the message.
11. Quitting first saves what the windows for writing hold, then waits up to 30 seconds for a send in progress, which the user can skip. Then a dialog names what is still waiting, at most five and a number, with "Quit" and "Keep MacMail Open". After that the windows save again and close. One that cannot save is a question of its own: its last changes would be lost. When the Mac logs out or shuts down, the app waits 5 seconds and asks nothing. Changing between the demo and own accounts waits in the same way, but closes the windows first, and a draft that cannot be saved stops it. However it ends, every message that is not sent is on the drive and goes out later.
12. Every message has a history that can be opened: each attempt, its time and the server's reply. Bcc recipients are kept there and never appear in the message's headers. It opens from the Outbox and from the message in Sent.

## 4. Pasting

- The pasted HTML is rebuilt from an allowed list; nothing is passed through by default. Paragraph and line breaks always survive. The text takes on the formatting at the cursor.
- **Defaults:** links on, bulleted lists on (nested ones too), everything else off.
- **Settings, Pasting:** one switch each for links, bulleted lists, numbered lists, bold, italic, underline, strikethrough, headings, quotes, tables, images inside copied text, text color, highlight, font, font size, line height and spacing, alignment. A box beside them shows a sample pasted with the current choices.
- With numbered lists off, items become lines that start with "1.", "2.", so the numbers are not lost. With tables off, each row becomes a line with tabs between cells.
- Word's list-like paragraphs become real lists.
- A copied picture or file on its own is content and not formatting: a picture is placed in the message, a file is attached.
- "Paste as Plain Text" and "Paste with Formatting" are in the Edit menu for one-off exceptions.
- The cleaner applies to text pasted or dropped into a message, from other apps and from the app's own windows.

## 5. Stages

Each stage is one pull request and ends in something that can be run.

**Setup:** the license and the checks a public repository needs; CI with `tests`, `secret-scan` and `mac`; the documents; an app with one window that runs a self-test and shows the results; the build script and the install script. Everything later depends on the app opening and notifying on a real Mac.
- S.1 `tests`, `secret-scan` and `mac` are green on the pull request.
- S.2 The build script produces an `arm64` app from Linux, and unpacking the compressed file gives back the same files and permissions.
- S.3 On one of GitHub's Macs (job `mac`), the app is unpacked, signed and opened by its own install script, and its self-test passes there. A result that GitHub's Mac cannot give, such as a notification a person must allow, is reported as not run, never as passed.
- S.4 On the owner's Mac the window shows five results: the macOS version, that the signature is valid, that a test notification was shown, that a value was stored in and read back from the Keychain, and that `fullfsync` is on.

**Stage 1: read and file mail.** In demo mode: read, flag, move, archive, delete, undo, and search downloaded mail in both accounts.
- 1.1 New mail on the fake server is in the open window within 5 seconds by push, and within one check interval with push turned off.
- 1.2 Read, flag, move, archive, delete, junk and undo each leave the message in the expected folder with the expected flags, read back from the server, on both fakes.
- 1.3 The same actions made with the server stopped show at once, are still shown after an app restart, and are on the server within one check of its return.
- 1.4 A message deleted, moved or flagged on the server by another client is updated here within one check.
- 1.5 After `UIDVALIDITY` changes, the folder shows exactly the server's messages, with none doubled.
- 1.6 With a delete, a move and a flag waiting, the server resets `UIDVALIDITY` and shuffles its numbers. Only the three intended messages change.
- 1.7 Deleting forever removes exactly the selected messages. One that another client had marked deleted is still there.
- 1.8 In a 50,000-message folder, no scroll step leaves the visible rows empty for more than 200 ms.
- 1.9 Hostile emails (script, form, `file://` link, hidden tracker, a style that covers the window, a `.command` attachment). For each: no script marker is set, network requests are zero, no new window opens, nothing is passed to the system to open, and the app's buttons are still what a click reaches.
- 1.10 The safety gate refuses `imap.gmail.com`.
- 1.11 An attachment saved from a message is byte for byte the one that was sent.

**Stage 2: write and send.** In demo mode: write in separate windows, paste from other apps, send, undo, and watch the Outbox deal with a failing server (demo mode has switches for "offline", "refuse", "no reply" and "drop the connection"). It includes the Pasting settings page, notifications for failed sends, the add-account window, password storage in the Keychain, and the account check.
- 2.1 **The crash test.** The background process, and in a second run the whole app, is killed at each of five points (before the write, during the delay, before the body, after the body, after the server's yes), 20 times each, then restarted. Every message whose window had closed is delivered exactly once. None is missing and none is doubled. On an account that is known to file sent copies, none ends `unclear`; on one that is not, only the "after the body" kills may.
- 2.2 The connection is cut after the body and before the reply, once with the message accepted and once not. Both end `confirmed` with one copy delivered. The same holds when the server goes silent for 10 minutes instead (on the test clock).
- 2.3 The fake server replaces the Message-ID. The message is still `confirmed`.
- 2.4 Temporary, permanent and partial refusals each end in the state section 3 names, with the server's words in the window.
- 2.5 After 15 minutes of failed attempts one notification is raised, and the attempts go on.
- 2.6 A bounce marks the message it belongs to and no other.
- 2.7 Quitting with one message being sent and one waiting finishes the first and names the second. After a restart the second is sent.
- 2.8 The history lists every attempt with its time and the server's reply.
- 2.9 Pasting samples (web page, Gmail, Google Docs, Word, Apple Notes, Excel, plain text) with the defaults leaves only text, line breaks, links and bulleted lists: no `style`, `class`, `font` or color attribute in the result. With each switch on, only that kind of formatting is added.
- 2.10 For each formatting button, the HTML received by the fake server contains the expected tag or style around the selected text and nowhere else.
- 2.11 A reply contains the original's HTML unchanged inside one quote block, except for what cleaning removes, and has the right `In-Reply-To` and `References`.
- 2.12 A draft survives killing the app, losing at most the last 2 seconds of typing. The server's copy matches within 3 minutes of the last change, and there is only one.
- 2.13 No Bcc address is in the message the fake server receives.
- 2.14 An attachment arrives byte for byte, also when the original file is deleted after pressing Send.
- 2.15 After adding an account, its password is in no database, log or settings file in readable form.
- 2.16 The account check's report, run on fakes whose folder names, addresses and subjects are known, contains none of them.

*Then the first real sign-in, once the owner approves it.* A one-line pull request opens the safety gate. The account check works only on a test message that it sends from the account to itself. It reports what the server supports, which folder roles it recognized (roles, not names), whether the message arrives with its ID intact and is copied to Sent, and then the result of flagging, moving, archiving, trashing, restoring and finally deleting that message forever. Daily use starts only when every line has passed. **Stage 3 depends on the answers.**

**Stage 3: everyday use.** MacMail can be used as the only mail app.
- 3.1 Each failed line of the account check has a test on the fakes that fails without its fix, and the line passes when the check runs again.
- 3.2 Search finds a message that exists only on the server.
- 3.3 New mail raises a notification, and the Dock count equals the unread count.
- 3.4 Opening a `mailto:` link with an address, subject and body opens a message window with those three filled in.
- 3.5 Creating, renaming and deleting a folder works on both fakes; deleting one that holds mail asks first.
- 3.6 A send-later message goes out at its time, and one whose time passed while the app was closed goes out at the next start and says so.
- 3.7 Typing three letters of a past recipient offers that address. A signature is added once, and changes with the From account. A message sent from an extra From address carries it. The print preview holds the whole message.
- 3.8 Every setting in section 1 changes the behaviour it names, and is still set after a restart. The test goes through a list of all settings and fails if one has no case.

## 6. Testing

- The engine runs against `imapkit` (a strict fake IMAP server with scripted faults, a `UIDVALIDITY` reset and saved state) and its SMTP side, built on `smtp-server`, whose replies can be scripted.
- **What we add to the fakes,** from the providers' documentation, because the package has no Gmail or Zoho setting:
  - *Gmail:* every message is also in All Mail; one message can be in several labels with one `X-GM-MSGID`; moving out of Inbox leaves it in All Mail; moving to Trash removes every label; a sent message is filed in Sent; an option replaces the Message-ID and keeps `X-Google-Original-Message-ID`.
  - *Zoho:* the capabilities a real Zoho account has been seen to announce, with no `SPECIAL-USE`; `XLIST`; an Archive folder that may be missing; filing sent copies as an option that can be off.
- The account check on real accounts is what tells us where these guesses are wrong. Each difference becomes a change to the fakes.
- The whole app runs under Playwright on Linux, with screenshots that are looked at. In CI it also runs on a Mac, so that Mac-only behaviour (menus, Keychain storage, signing, `fullfsync`) is tested too.
- Pasting samples start as hand-made files. Stage 2 has a menu item, "Save clipboard as a sample", to record what Word, Notes or Excel really put on the clipboard. Samples come from invented documents, and lose their file metadata before they are committed.
- Checked by hand on a real Mac, because they need a person: notifications, the Keychain prompt after an update, Quick Look, the default-mail-app setting.
- All tests run on every push to a pull request.

## 7. Likely trouble

| Risk | What the plan does |
|---|---|
| Fake servers are kinder than Gmail and Zoho | the account check tries every action on one test message on real accounts, before daily use and before stage 3 |
| A wrong move or delete on real mail | changes name the message and not only its number; delete means Trash (kept 30 days by Gmail); irreversible actions start switched off; undo |
| Two copies sent | a fixed ID, and a look in Sent before any retry after a handover |
| macOS asks for Keychain access after each update | expected with a local signature; measured at the first update |
| Electron falls behind on security fixes | scripts are off in mail, and the network filter limits what a flaw can reach; an update every month |
| App passwords are unavailable for an account, or withdrawn by Google | OAuth sign-in is added; the sign-in code is separate either way |
