# Facts

What has been measured or read, and what is still a guess. Dates are when it was checked.

## Measured

- Electron 45.8.2 contains Chromium 156, Node 24.24 and SQLite 3.54 with full-text search. The app needs no compiled add-on modules, which is why a Mac app can be built on Linux. (2026-12-24)
- Electron 44.13.3 contains Chromium 152, Node 24.24 and SQLite 3.54. The app needed no change for it. (2026-12-26)
- Packing an Apple Silicon app on Linux takes about 10 seconds. The app is about 260 MB on disk and 121 MB packed. (2026-12-24)
- Away from a Mac, Electron requests a spelling dictionary from `redirector.gvt1.com` when a window opens. `session.setSpellCheckerLanguages([])` stops it. `setSpellCheckerEnabled(false)`, the `spellcheck: false` window setting and a `webRequest` filter do not. (2026-12-24)
- A page can reach the network past Electron's `webRequest` filter and past the page's own content policy in two ways: WebRTC, over UDP and TCP and also from a frame, and a `dns-prefetch` link, which looks up a name of the page's choice. `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` stops only WebRTC's UDP. The Chromium switch `host-resolver-rules` with `MAP * ~NOTFOUND` stops the rest, for numeric addresses too. The policy directive `webrtc 'block'` and the switch `force-webrtc-ip-handling-policy` do nothing here. (Linux, 2026-12-24)
- Without the page's content policy, WebTransport and a sign-in request (FedCM) would also get past the filter. The two settings above stop their connections as well. WebSocket, `sendBeacon`, `preconnect` and `prefetch` never got past the filter. (Linux, 2026-12-24)
- In a frame with `sandbox allow-popups` and no scripts, a click on a link without a target of its own stays in the frame. When the policy of the page around it does not allow the address, Chromium replaces the frame's page with an empty error page, before Electron's `will-frame-navigate`. A `<base target="_blank">` at the beginning makes such a click ask for a new window. (Linux, 2026-12-25)
- Electron sends `before-mouse-event` for clicks inside a frame from another origin, and `input-event` only for the page around it. Its `x` and `y` count from the corner of that frame, and `globalX` and `globalY` from the corner of the screen. (Linux, 2026-12-25)
- A page gets `mouseover` without a move when something else is drawn where it has last seen the mouse, and none when the mouse returns from a frame of another origin to the element where it was before. `mousemove` comes only with a move. `update-target-url` does not come again when the mouse returns from there to the same link. (Linux, 2026-12-25)
- `prefers-color-scheme` in a frame from another origin follows the system and not the `color-scheme` of the frame element. (Linux, 2026-12-25)
- A plain object that a preload function rejects with reaches the page with all its properties. An `Error` keeps only its message. (2026-12-25)
- Electron's `windowStatePersistence` writes a window's place down about 0.3 seconds after it changed. (Linux, 2026-12-25)
- In the main window with 50,000 messages in the Inbox, no row in sight was ever empty with the wheel. In ten runs the longest time that one was empty was 153 ms while the scroll bar was dragged to the middle, 119 ms while it was dragged to the end, and 47 ms while Page Down was held. Most runs stayed below 65 ms, and no time between two frames was longer than 45 ms. `tests/e2e/window.spec.ts` measures it again at every run. (Linux without a graphics card, 2026-12-25)
- "All Inboxes" with 100,000 messages of two accounts, by conversation, was on the screen 108 to 230 ms after the click, and after 122 to 172 ms in the middle of five clicks. No row in sight was empty for longer than 51 ms after a jump, and none with the wheel. `tests/e2e/lists.spec.ts` measures it again at every run. (Linux without a graphics card, 2026-12-25)
- With 100,000 messages the engine makes that list in 56 to 140 ms, with a filter in 110 to 175 ms, and counts the flagged messages in about 20 ms. (Linux, 2026-12-25)
- Reading the ids of 50,000 messages from the cache takes 60 to 130 ms. (Linux, 2026-12-25)
- An archived message was gone from the list after 27 to 29 ms while its server was off. (Linux, 2026-12-25)
- An engine that is killed each time it has started ran again after 0.03 seconds three times, and then after 1, 2, 4 and 8 seconds. (Linux, 2026-12-25)
- A menu shortcut that has only the Command key cannot be set in Electron away from a Mac. `Ctrl+Meta+A` can, on every system. (2026-12-25)
- `nodemailer` 11.1 writes the line that ends a message only when the stream that it reads the message from has ended. A record made in that stream before its end is on the disk before the line can leave, and when the record fails the line is never written. `smtp.test.ts` and `store.test.ts` in `src/engine/sending/` check this. (2026-12-25)
- `nodemailer` tells the server the name of the computer in `EHLO` unless it is given a name. Its own limits of time use Node's timers and not a clock that tests can move. (2026-12-25)
- The engine was killed 20 times at each of six points of sending, on a fake account that files sent copies. Every message that was saved arrived once, and none twice. The test, with 24 more kills on an account that files no copies, takes 30 to 45 seconds. (Linux, 2026-12-25)
- When a message is taken back in the moment in which its time to undo ends, either the undo or the sending wins, and never both. Of 40 tries in the running app 19 were undone, and 17 were sent and the window said that it was too late. In the other 4 the button was gone already. `tests/e2e/outbox.spec.ts` tries it again at every run. (Linux, 2026-12-25)
- When a frame is too low for its page for a moment, Chromium gives it a scroll bar. Where bars take room the page then has more lines, and when those need the bar, it stays also after the frame is high enough without it. While a window was made narrower in 268 steps of 3 points, it happened to a message in a conversation at 37 of them. The bar goes when the frame is much higher for a moment, which `src/renderer/measuring.ts` does. (Linux, 2026-12-25)
- On a Mac, Playwright's `bringToFront` does not give a window the keyboard. The tests call `focus()` of the window. (2026-12-25, on GitHub's Mac)
- On a Mac, keys that a program makes with `webContents.sendInputEvent` reach the page and not the menu bar. The whole-app tests choose the menu item themselves there, so on a Mac no test presses a menu shortcut as a keyboard does. (2026-12-25, on GitHub's Mac)
- For a moment after a window was told to close, Electron still has it. The `name` of a window can be used again only a little after its `closed` event. (Linux, 2026-12-25)
- gitleaks 8.30.1 always keeps its built-in list of skipped paths when a configuration extends the built-in one. It reads a stream in pieces: of 8,000 invented tokens in a text without empty lines it missed 9, and with an empty line after every 50 lines none. (2026-12-24)
- Away from a Mac, `safeStorage.isAsyncEncryptionAvailable()` says yes also when there is no keyring. Only `getSelectedStorageBackend()` tells: `basic_text` is a key that everybody knows. The async calls work with it without `setUsePlainTextEncryption`. (Linux, 2026-12-25)
- `imapflow` 2.15 signs in without encryption when a server offers no STARTTLS, unless `doSTARTTLS` is true. Then it ends the connection before the password. (2026-12-25)
- `imapflow` leaves what is empty in `clientInfo` out of the `ID` command, and otherwise fills in its own name and version and the system's. (2026-12-25)
- A page can edit a text in a frame with `sandbox="allow-same-origin"` in which no script runs. Typing, shortcuts, the clipboard, undo, `MutationObserver` and `blob:` pictures work there. Squire 2.4 takes its `document` and its classes from the page that it runs in, so its module has to be given those of the frame. (Linux, 2026-12-25)
- A document without a window, from `DOMParser` or `createHTMLDocument`, has the content policy of the page that made it. Without `style-src-attr 'unsafe-inline'` its `style` attributes do nothing, also after they were moved into a document that allows them. (Linux, 2026-12-25)
- In that document each `style` attribute that is read or set makes Chromium write a report, which takes about 0.1 ms. Setting `element.style.cssText` makes none, and the attribute then has the same text. For a table of 2,400 cells that was 0.3 seconds. (Linux, with Playwright, 2026-12-26)
- A page can read a style with `new CSSStyleSheet()` whatever its policy says. The text of its rules has escapes written out, such as `</style>` for `\3c/style>`. In place of a `background` with a variable before a `background-color` it has empty values. (Linux, 2026-12-26)
- Chromium reads brackets in a style that are inside each other with a step for each. A style with 10,000 rules inside each other, or 50,000 `@media`, stops the process of the page. 3,000 do not. `cleanCss` leaves out a style with more than 100. (Linux, 2026-12-26)
- When the lightness of a color changes in `oklch` and its strength does not, the screen cuts it off, and its hue moves by up to 31 degrees for grounds and 44 for texts. With the strength in `src/renderer/darkColors.ts` it is 3 at most. (Calculated, 2026-12-26)
- Of the 216 colors with the parts 0, 51, 102, 153, 204 and 255, 8,062 pairs have a contrast of at least 4.5 as text and ground. Turned around for the dark, the least of them has 4.50. With the first numbers of the plan for version 1.1, more than a quarter of random pairs fell below 4.5. `tests/e2e/darkMail.spec.ts` measures the pairs again at every run. (Linux, 2026-12-26)
- A message with a table of 2,400 cells was on the screen 687 ms after the click in the dark, and 599 ms in light mode, the median of five clicks each. While the computer had other work, it was 960 ms and 783 ms. `tests/e2e/darkMail.spec.ts` measures it again at every run. (Linux without a graphics card, 2026-12-26)
- Turning around a style sheet of 8,000 rules with three colors each, 450 KB, took 2 seconds. (Linux, 2026-12-26)
- A page can open the dialog for choosing files only just after the user did something in it. A menu item does not count, and `executeJavaScript` with its second argument set to true does. (Linux, 2026-12-25)
- Typing in a message with 600 lines of its own and 176 KB of a quote with 2,400 cells took 10 ms from the key to the painted picture in the middle of 60 keys, and 15 to 33 ms at most in several runs, while the draft was being saved too. `tests/e2e/writing.spec.ts` measures it again at every run. (Linux without a graphics card, 2026-12-25)
- With 100,000 messages, each from somebody else, finding the 8 people for a letter took 3 to 25 ms in memory, and 37 to 115 ms when SQLite searched its table. `people.test.ts` in `src/engine/` measures the first again at every run. (Linux, 2026-12-25)
- The engine was killed 8 times between 40 ms before and 44 ms after the time that was chosen for a message, in two runs. Each message arrived once at most, and one that did not arrive was left as a question to the user. `tests/e2e/sendLater.spec.ts` does it again at every run. (Linux, 2026-12-25)
- `webFrameMain.executeJavaScript` runs nothing in a frame whose sandbox allows no scripts: it fails with "Script not run". A page can measure what is in a frame of its own address with `sandbox="allow-same-origin"`, in which no script runs, and a `ResizeObserver` of the page works there. (Linux, 2026-12-25)
- The CSS property `zoom` on a frame element enlarges the page inside, also one from another origin. The page sees a smaller window, and keeps its place when it is scrolled. (Linux, 2026-12-25)
- A window with `javascript: false` can be printed and made into a PDF, and a `<template shadowrootmode>` in its page works. (Linux, 2026-12-25)
- On Linux an item of the menu that is not visible still takes its shortcut. (2026-12-25)
- Playwright's `page.close()` closes an Electron window without its `close` event. (2026-12-25)
- After the start the engine counts the people of new mail in parts of 300 messages. When each part was one flushed write, for 100,000 messages that took 3.4 seconds in 340 parts of about 10 ms, and one part up to 180 ms. While four other programs wrote to the same disk it took 45 seconds, with parts of up to 400 ms. Nothing else gets an answer from the engine during a part. The parts do not wait for the drive any more, and the same work beside four such programs took 5.5 to 6.1 seconds in place of 17.6 to 20.1, and 10 to 12 parts took more than 100 ms in place of 38 to 49. (Linux, 2026-12-25)
- A test can replace what the main process reads with `os.networkInterfaces()` through `process.getBuiltinModule('node:os')`, as long as the code takes the function from the module at each call. (2026-12-25)

## Read, not measured

- On a Mac a plain flush leaves data in the drive's cache. SQLite's `fullfsync` setting asks the drive to empty it. ([SQLite](https://sqlite.org/pragma.html#pragma_fullfsync))
- Apple Silicon runs only signed code. A local signature is enough when the file is not marked as downloaded. ([test on macOS 26](https://eclecticlight.co/2026/08/11/how-can-you-run-code-that-hasnt-been-notarised/))
- Since Electron 42, macOS shows an app's notifications only when the app is signed. ([release notes](https://electronjs.org/blog/electron-42-0))
- `app.setBadgeCount` and `app.dock.setBadge` show a number on a Mac only when the app may show notifications. ([Electron](https://www.electronjs.org/docs/latest/api/app))
- Zoho's own help names the mail servers `imap.zoho.com`, `smtp.zoho.com`, `imappro.zoho.com` and `smtppro.zoho.com`. The endings of other regions are from other pages, and for Canada and Saudi Arabia nothing was found. (2026-12-25)

## Not known yet

- Whether a Mac takes the second shortcut of "Make Text Bigger", Command and the key with the equals sign, from an item of the menu that is not visible. Electron says so.
- Whether macOS asks for Keychain access again after each update.
- How long a fully flushed write takes on a Mac. The setup version reports it.
- Whether `app.setAsDefaultProtocolClient('mailto')` makes current macOS ask the user, and when `isDefaultProtocolClient` knows the answer.
- Whether macOS waits when the app holds back its quitting at a log-out or shutdown to finish a message, and for how long. The app takes about 15 seconds at most.
- How Gmail and Zoho differ from the fake servers. The account check in stage 2 answers that on real accounts. These are guesses in the fakes:
  - Gmail: a message in Trash keeps its flag but is not in Starred; removing a message from All Mail deletes it everywhere. Label commands (`X-GM-LABELS`) are left out. The thread ids (`X-GM-THRID`) follow the references of a message, and Gmail's own rules also look at the subject.
  - Sending, for both: how long after its yes a server files the copy in Sent, and that a message whose connection is cut before the last line is thrown away.
  - Drafts, for both: that the server keeps the Message-ID and the app's own header of a draft as they were written. The line "Save, change and delete a draft" of the account check tells.
  - Folders, for both: that a server refuses to delete a folder that has others inside or renames these with it, and that deleting a label on Gmail leaves its messages in All Mail.
  - Zoho: that it files sent copies by itself, the names of the `XLIST` flags, and that `CONDSTORE` works although `ENABLE` is not offered.
