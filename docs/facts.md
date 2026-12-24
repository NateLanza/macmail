# Facts

What has been measured or read, and what is still a guess. Dates are when it was checked.

## Measured

- Electron 45.8.2 contains Chromium 156, Node 24.24 and SQLite 3.54 with full-text search. The app needs no compiled add-on modules, which is why a Mac app can be built on Linux. (2026-12-24)
- Packing an Apple Silicon app on Linux takes about 10 seconds. The app is about 260 MB on disk and 121 MB packed. (2026-12-24)
- Away from a Mac, Electron requests a spelling dictionary from `redirector.gvt1.com` when a window opens. `session.setSpellCheckerLanguages([])` stops it. `setSpellCheckerEnabled(false)`, the `spellcheck: false` window setting and a `webRequest` filter do not. (2026-12-24)

## Read, not measured

- On a Mac a plain flush leaves data in the drive's cache. SQLite's `fullfsync` setting asks the drive to empty it. ([SQLite](https://sqlite.org/pragma.html#pragma_fullfsync))
- Apple Silicon runs only signed code. A local signature is enough when the file is not marked as downloaded. ([test on macOS 26](https://eclecticlight.co/2026/08/11/how-can-you-run-code-that-hasnt-been-notarised/))
- Since Electron 42, macOS shows an app's notifications only when the app is signed. ([release notes](https://electronjs.org/blog/electron-42-0))

## Not known yet

- Whether macOS asks for Keychain access again after each update.
- How long a fully flushed write takes on a Mac. The setup version reports it.
- How Gmail and Zoho differ from the fake servers. The account check in stage 2 answers that on real accounts. These are guesses in the fakes:
  - Gmail: a message in Trash keeps its flag but is not in Starred; removing a message from All Mail deletes it everywhere. Thread ids and label commands (`X-GM-LABELS`) are left out.
  - Zoho: the names of the `XLIST` flags, and that `CONDSTORE` works although `ENABLE` is not offered.
