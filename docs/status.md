# Status

Update this file in the pull request that changes what it says.

## What works

The setup version, 0.1.0. It has one window, which checks that the app can run on this Mac: the macOS version, the app's signature, notifications, encrypted storage with a Keychain key, and writes that reach the drive. It has no mail in it.

## Next

| Stage | What it brings | State |
|---|---|---|
| Setup | the repository, its checks, and an app that tests itself | in review |
| 1 | read and file mail, with two demo accounts on fake servers | the engine downloads mail, keeps it current and files it, with undo; search and the window come next |
| 2 | write and send, clean pasting, adding an account, a check of real accounts | not started |
| 3 | everyday features: search on the server, folders, send later, signatures and more | not started |

[versions/v1/plan.md](versions/v1/plan.md) has the details and the checks for each stage.

## Waiting on the owner

- Running the setup version on a real Mac and reporting what its window says.

## Known gaps

- The app has Electron's icon.
- Electron's own information file asks for camera, microphone and Bluetooth access texts. MacMail never uses them, and refuses every such request from a window.
- macOS may ask for Keychain access again after an update, because a local signature changes with each build. To be measured at the first update.
- Electron's notices name parts under the LGPL and other licenses. This has to be worked out before the built app is ever offered for download.
- A full mailbox counts as a busy server. If a server refuses a move for that reason, the move goes on waiting, and that account is not checked for new mail meanwhile.

Before the safety gate opens for real accounts:

- A server without encryption would get the password in readable form. Encryption has to be required for every host that is not this computer.
- The mail library tells each server its own name, its version and the Mac's system version (the `ID` command). Decide what it should say.
