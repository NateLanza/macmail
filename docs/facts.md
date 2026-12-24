# Facts

What has been measured or read, and what is still a guess. Dates are when it was checked.

## Measured

- Electron 45.8.2 contains Chromium 156, Node 24.24 and SQLite 3.54 with full-text search. The app needs no compiled add-on modules, which is why a Mac app can be built on Linux. (2026-12-24)
- Packing an Apple Silicon app on Linux takes about 10 seconds. The app is about 260 MB on disk and 121 MB packed. (2026-12-24)
- Away from a Mac, Electron requests a spelling dictionary from `redirector.gvt1.com` when a window opens. `session.setSpellCheckerLanguages([])` stops it. `setSpellCheckerEnabled(false)`, the `spellcheck: false` window setting and a `webRequest` filter do not. (2026-12-24)
- A page can reach the network past Electron's `webRequest` filter and past the page's own content policy in two ways: WebRTC, over UDP and TCP and also from a frame, and a `dns-prefetch` link, which looks up a name of the page's choice. `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` stops only WebRTC's UDP. The Chromium switch `host-resolver-rules` with `MAP * ~NOTFOUND` stops the rest, for numeric addresses too. The policy directive `webrtc 'block'` and the switch `force-webrtc-ip-handling-policy` do nothing here. (Linux, 2026-12-24)
- Without the page's content policy, WebTransport and a sign-in request (FedCM) would also get past the filter. The two settings above stop their connections as well. WebSocket, `sendBeacon`, `preconnect` and `prefetch` never got past the filter. (Linux, 2026-12-24)
- gitleaks 8.30.1 always keeps its built-in list of skipped paths when a configuration extends the built-in one. It reads a stream in pieces: of 8,000 invented tokens in a text without empty lines it missed 9, and with an empty line after every 50 lines none. (2026-12-24)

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
