# Status

Update this file in the pull request that changes what it says.

## What works

Version 0.1.0 opens with two demo accounts, one like Gmail and one like Zoho, on fake servers inside the app. Its window is a plain stand-in for the real one: it shows one message by its number, with its pictures, links and attachments. Everything the real window needs from the rest of the app is there: lists, search, filing with undo, events for new mail, and the menu bar.

The self-test is a window of its own, "Check This Mac…" in the Help menu. It checks the macOS version, the app's signature, notifications, encrypted storage with a Keychain key, and writes that reach the drive.

## Next

| Stage | What it brings | State |
|---|---|---|
| Setup | the repository, its checks, and an app that tests itself | in review |
| 1 | read and file mail, with two demo accounts on fake servers | the engine downloads mail, keeps it current, files it, with undo, and searches what is downloaded; the app runs it with the demo accounts and shows a message safely; the design of the main window comes next |
| 2 | write and send, clean pasting, adding an account, a check of real accounts | not started |
| 3 | everyday features: search on the server, folders, send later, signatures and more | not started |

[versions/v1/plan.md](versions/v1/plan.md) has the details and the checks for each stage.

## Waiting on the owner

- Running the setup version on a real Mac and reporting what its window says.

## Known gaps

- The app has Electron's icon.
- Remote pictures in mail are never loaded. They are counted and marked, and loading them when the user allows it comes with stage 3.
- Links inside a message to another place in the same message do nothing.
- If the engine process stopped again each time soon after its start, the windows would start it again without a pause.
- Quick Look, the mark on saved attachments and the Dock have been written on Linux. The `mac` job tests the mark and the Dock, and a person has to look at Quick Look.
- Electron's own information file asks for camera, microphone and Bluetooth access texts. MacMail never uses them, and refuses every such request from a window.
- macOS may ask for Keychain access again after an update, because a local signature changes with each build. To be measured at the first update.
- Electron's notices name parts under the LGPL and other licenses. This has to be worked out before the built app is ever offered for download.
- Search finds text in languages written without spaces between words (Chinese, Japanese, Thai) only from the beginning of a run of characters.

Before the safety gate opens for real accounts:

- A server without encryption would get the password in readable form. Encryption has to be required for every host that is not this computer.
- The mail library tells each server its own name, its version and the Mac's system version (the `ID` command). Decide what it should say.
