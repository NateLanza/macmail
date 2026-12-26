# Status

Update this file in the pull request that changes what it says.

## What works

Version 1.1.0 opens with two demo accounts, one like Gmail and one like Zoho, on fake servers inside the app. In the main window their mail can be read, searched and filed, with undo:

- the folders of both accounts, with the state of each account;
- a button in the toolbar that gets the new mail of all accounts at once, and tries to connect those that are offline;
- "All Inboxes", "Flagged", "All Drafts" and "All Sent" above the accounts, with the mail of all of them. The window begins with the first, and Command-1 leads there;
- one row for each conversation, with all its messages and the answers from Sent beside it. "Organize by Conversation" in the View menu turns that off;
- a list that stays quick with 100,000 messages, and where new mail does not move what is being looked at. The row under the mouse has a bar and a tint in the accent color, in the Outbox too;
- buttons above the list, and items in the View menu, that show only what is unread, flagged or has attachments;
- a message with its pictures, links, attachments, headers and source. In a conversation each message is as high as it is, and only the whole pane scrolls;
- messages in dark colors while the system is dark: light grounds become dark and dark text light, and colors keep their hue. "Show on Light Background" in the View menu, and in the menu of a message in a conversation, shows one message in its own colors. Printing, answers and drafts keep those in any case;
- pictures from the internet, when the user allows it: for one message, always for a sender, or always. In this version they can only come from this computer, as those of the demo's message "New prints this month" do. A demo from before gets that message with "Reset Demo Mail";
- a small group of buttons on the line between the head of a message and its text, while the mouse is there: reply, reply all, forward, mark as unread, delete, and a menu with the rest;
- a larger or smaller text for messages, with Command-Plus, Command-Minus and Command-0, which is kept;
- "Print…" in the File menu for the open message, with its subject, people, date and the names of its files;
- a notification for new mail in an Inbox, which leads to the message, and the number of unread messages in the Dock. What came while the app was closed or offline is one notification;
- archive, delete, junk, flag, read and move, from the toolbar, the menus, by shortcut and by dragging. A change that the server refuses is taken back and says why;
- search in the mail that is downloaded, in every folder or in the open one, and then on the servers for what is not here;
- folders are made, renamed and deleted from the menu of the sidebar and the Mailbox menu. Deleting one keeps its messages: in All Mail on Gmail, and in Trash elsewhere;
- "Empty Trash" and "Empty Junk", where deleting forever is allowed.

Mail is written in windows of their own, as many as one likes:

- a new message, a reply, a reply to all, a forwarded message, and one that is sent again, from the toolbar, the menus and by shortcut. A draft opens from the Drafts folder, also one that no server has yet;
- the usual formatting, lists, links and pictures in the text, with buttons, a Format menu and shortcuts;
- in dark mode the text is dark while it is written, for signatures and the sample for pasting too. What is sent, saved and copied is the same as in light mode;
- pasting that keeps what the settings say, and two items in the Edit menu that paste as plain text or with formatting;
- attachments by a button, by dropping and by pasting, with a word when they are too much;
- the original of a reply below the text, cleaned and with nothing loaded from elsewhere, to be edited and cut;
- each change is saved within two seconds. After a crash the windows are back. A draft that was changed stays in Drafts when its window closes;
- "Send Later" beside Send: this evening, tomorrow morning, or any day and time. The Outbox shows such a message with its time, which can be changed. What was missed while the app was closed goes at the next start, and one notification says so;
- signatures with formatting, links and pictures, for each address one for new messages and one for answers. A menu in the window chooses another. One that the user has edited stays as it is;
- up to 8 people are offered while a recipient is typed, from the mail of these accounts and what was sent. Any of them can be removed from the suggestions;
- a `mailto:` link in a message, or in another app when MacMail is the app for mail links, opens such a window with its recipients, subject and text filled in. Nothing else of the link counts;
- a window closes after Send only once the message is in the outbox. Before, it asks about an empty subject and a forgotten attachment.

When the network returns, all accounts connect and send at once, also when no window is open.

When the engine process stops, it is started again and the window goes on where it was. When it stops again and again, there are pauses of a second to a minute, and the window says that mail is not available.

The settings are a window of their own, "Settings…" in the app's menu on a Mac and in the File menu elsewhere:

- accounts: add one (Gmail, Zoho or another), change it, remove it, and choose between the demo and the own accounts. An account is saved only when the sign-in to both of its servers works, and this version can only reach servers on the same computer;
- "Check This Account…" sends one test message from an account to itself, does everything with it that the app can do, saves and changes a draft, deletes both, and gives a report without anything private in it;
- signatures, the account that new messages come from when none is shown, whether spelling is checked while typing, and whether MacMail opens mail links;
- how often to check for mail, the time to undo sending, and what pasted text keeps, with a sample;
- for reading: conversations, when a message counts as read, pictures from the internet and the senders whose pictures are always loaded, and whether messages of own accounts can be deleted forever;
- which accounts have notifications of new mail, and whether the Dock shows the number of unread messages.

A password is encrypted with a key in the Keychain, and is refused where that is not possible.

The engine sends the mail. It keeps each message in a database of its own until the message is found in Sent, tries again when a server or the network fails, and asks when it cannot find out whether a message arrived. The two demo accounts can write to each other. What the user sees after pressing Send:

- the Outbox in the sidebar, while something is not sent or needs the user. It lists what is not sent and what was sent in the last 30 days, and says for each message what happened, whom it reached and what can be done;
- the history of each message, with every attempt and the server's words, also from the message in Sent;
- "Sending to … Undo" with the seconds that are left, and "Undo Send" in the Message menu, also while the next message is being written. "Undo", and "Edit" in the Outbox, open the message in its window again, with its files, pictures and quote;
- "Not delivered to …" at a sent message in every list when a report came back. In the demo that can be tried with any address at `bounce.example`;
- notifications of the system when a message is not sent after 15 minutes, needs attention or an answer, or was not delivered;
- what the app says of a message that goes once more after an answer was missing: that an earlier try may have arrived, and never that nobody has it;
- when the user quits, the windows for writing save, the app finishes what is being sent and names what is still waiting, and a draft that cannot be saved is a question of its own;
- "Demo Servers" in the File menu, which makes the servers of the demo fail in four ways.

Drafts are in the same database, with a copy in the account's folder for drafts. A message that was answered gets its mark. An account is not removed while a message of it is not sent or a draft of it is only on this computer. When one is removed while a window has a draft of it, the window keeps the text, says so, and goes on with another account.

An own account has two names: "Your name", which recipients see in From, and one for the sidebar, which is in no message. It can have more addresses, each with a name of its own. They are in From, answers come from the one that was written to, and the server decides whether it sends from them.

The self-test is a window of its own, "Check This Mac…" in the Help menu. It checks the macOS version, the app's signature, notifications, encrypted storage with a Keychain key, and writes that reach the drive.

## Next

| Stage | What it brings | State |
|---|---|---|
| Setup | the repository, its checks, and an app that tests itself | done |
| 1 | read and file mail, with two demo accounts on fake servers | built, with the checks of the plan that can be made on Linux; not yet looked at on a Mac |
| 2 | write and send, clean pasting, adding an account, a check of real accounts | built and tested on Linux; not yet looked at on a Mac |
| 3 | everyday features: conversations, the combined mailboxes, filters for the list, search on the server, folders, send later, signatures and more | built and tested on Linux; not yet looked at on a Mac |

[versions/v1/plan.md](versions/v1/plan.md) has the details and the checks for each stage.

## Waiting on the owner

- Running the setup version on a real Mac and reporting what its window says.

## Known gaps

- Mail from Gmail that was downloaded before there were conversations is joined by its headers, and not as Gmail does it, until it is downloaded again.
- A message that is higher than 100,000 pixels scrolls inside a conversation. So does one with parts that are placed by the height of the window.
- A message that arrives in the moment between the last look into a folder and its deletion, some thousandths of a second, is deleted with it by a server that is not Gmail.
- On a server without the command for moving, the messages of a deleted folder are copied to Trash and then removed. When the connection breaks between the two, they are in both places.
- The messages of a deleted folder are downloaded again in Trash.
- When a folder is renamed while the list of a folder inside it is open, the window goes to the Inbox of the account.
- The search on the server takes the messages with the highest numbers in each folder as the newest. In a folder that was filled in another order, older ones can be among the 200.
- The app uses Electron 44, because 45 opens lists on the wrong display on a Mac with two. Its last security updates come on 2027-03-02. Before that day it has to go to 45 or later, with that fault mended or with a list of the page's own.
- The app has Electron's icon.
- Pictures that a message names only in `srcset` or `image-set` are never loaded, nor are style sheets and fonts.
- When pictures arrive, a message that is open alone begins at its top again.
- Notifications of new mail and the number in the Dock have only been tried on Linux, and the system's window for printing not at all, because no test can answer it. A person has to try all three on a Mac, and Command-Plus.
- When a message was not delivered, there is a notification from the Outbox and one for the server's report, which is new mail too.
- When the server gives a folder new numbers, what came into it in the same moment has no notification.
- In the dark, text on a background picture can be hard to read, because the picture stays as it is and dark text becomes light. A border, an outline or an underline that is written in one with a CSS variable is not turned around, and neither are shadows of boxes. A background picture that comes out of a variable is left out. Text that a sender made white on white, to hide it, can be read. A gradient that is cut out in the shape of letters becomes dark. "Show on Light Background" helps with each.
- Text that is copied from a message in the dark takes the turned colors along. Pasting in this app drops them unless the settings keep colors.
- In the dark, a pale highlight is hardly lighter than the page around it.
- When the system changes between light and dark, or a message is shown on the other background, a message that is open alone begins at its top again.
- Links inside a message to another place in the same message do nothing.
- The settings have only been seen on Linux, and the main window on a Mac by its owner alone. On a Mac a person has to look at the place of the window buttons, the accent color, the system font and the scroll bars, and try the shortcuts (Command-Delete in the search field too), dragging and VoiceOver.
- The sidebar does not say when an account was last checked, because the engine does not keep that time.
- Undo of filing reaches back only to the last start of the engine process.
- When a server files its copy of a sent message in Sent more than 5 minutes after the connection was lost, the message can go out twice.
- When an account stops filing sent copies by itself, the app learns it from the first message that gets none. If the answer to that very message is lost, it can go out twice.
- The reports of the fake servers about mail that did not arrive are written from memory of the documented format. Real ones of Gmail and Zoho have to be compared.
- A recipient that is half typed is only in the draft on this computer, and not in the server's copy.
- Quick Look, the mark on saved attachments and the Dock have been written on Linux. The `mac` job tests the mark and the Dock, and a person has to look at Quick Look.
- Electron's own information file asks for camera, microphone and Bluetooth access texts. MacMail never uses them, and refuses every such request from a window.
- macOS may ask for Keychain access again after an update, because a local signature changes with each build. To be measured at the first update.
- Electron's notices name parts under the LGPL and other licenses. This has to be worked out before the built app is ever offered for download.
- Search finds text in languages written without spaces between words (Chinese, Japanese, Thai) only from the beginning of a run of characters.
- The windows for writing have been used on a Mac, but not tried in all they do. A person has to try the shortcuts, the suggestions for a misspelled word, the menus for fonts and colors, dropping files from the Finder, typing with an input method, and VoiceOver.
- When the page of a writing window breaks down while nothing is being saved, what was typed in the last second or two is gone, and nothing says so. When it breaks down while it is saving, the window stays open with what was saved, and quitting asks about it.
- When the engine stops after it has written a whole new draft and before its answer, that draft is there twice.
- On GitHub's computers, a click in a message that was just shown came to nothing once, and more than 350 tries here did not show why. The test in `tests/e2e/message.spec.ts` clicks once and fails when that happens again, and then prints what was seen (“Nothing came of the mouse”). A person would probably notice only that a link needs a second click.
- A message whose earlier try may have arrived is still called “not sent yet” in the question at quitting, and its copy in Trash after “Delete” looks like any other.
- The return of the network is noticed by a new address of the computer. When it comes back within 2 seconds with the same address, only a window that is open hears of it. Otherwise each account waits for its next try.
- A message for later goes only while the Mac is awake and MacMail is open. Otherwise it goes when both are so again.
- For completion, bulk mail that was downloaded before this version is known only by its address, such as `no-reply`, and not by its `List-Id`.
- A message that is moved to another folder counts once more in the order of the suggestions, except at Gmail.
- A reply leaves out a signature of ours that is there twice only where the quote is HTML. In a quote of plain text it stays.
- A person has to try on a Mac: making MacMail the app for mail links, a link while the app is closed, the spelling check, and a message for later while the Mac sleeps. Asking macOS and its answers are only imitated in the tests.
- A quote loses the ground that only a style sheet gives to the page of the message (`body { background: navy }`). When the text has its light color from elsewhere, it stands on white.
- In dark mode, a picture in a quote looks paler in the window for writing than it is: white is a light gray, black a dark one, and strong colors are off. A background picture in a quote is turned around with its colors. Both are sent as they were.
- A picture in the text cannot be made larger or smaller, and a table can only be pasted.
- In a quote that was edited, the line of the cursor can get a line break at its end that nobody sees.
- Notifications about sending, their permission, and quitting while the Mac logs out or shuts down have only been tried on Linux. A person has to try them on a Mac.
- The dialog when quitting names messages that go out by themselves. One that needs attention or an answer is not in it. The Outbox shows it at the next start.
- When an account is removed within about 2 minutes after a message was sent, and its server files no copies by itself, that message gets no copy in Sent. The history has it.
- Passwords have only been encrypted on Linux, with a key that everybody knows and that only test builds accept. The Keychain has to be tried on a Mac.
- The address of an account is also its name for the sign-in, and one password is for both servers.
- The mail servers of Zoho in Canada and Saudi Arabia are guesses, and those of its other regions apart from `.com` are only from pages of others.
- After an account is removed, words of its mail can stay in unused parts of the cache file until they are written over.
