# Version 1: decisions

One line for each choice made while building, newest last: date, stage, the choice, and why.

- 2026-12-24, setup: windows are served from `app://macmail` and not from files, so that a page never has a `file://` address and the disk stays out of its reach.
- 2026-12-24, setup: the pull request run hands the packed app to the Mac job through the Actions cache. An artifact of a public repository can be downloaded by anyone with a GitHub account, and the built app is not published yet.
- 2026-12-24, setup: Electron's download is checked against the checksums inside the `electron` package, which the lockfile pins, and not against a list from the same download page.
- 2026-12-24, setup: Node's version matches the one inside Electron, so that the engine's tests run on the same SQLite interface.
- 2026-12-24, setup: the install script stops when MacMail is open. Quitting it for the user could interrupt a send in later versions.
- 2026-12-24, setup: a result that a computer cannot give is "Not run", with the reason. It never counts as a pass.
- 2026-12-24, setup: the level line in `CLAUDE.md` leaves out the message id other repositories have, because project ids stay out of a public repository.
- 2026-12-24, setup: the private-text check reads every file version in a pull request and not only the last, because a public commit cannot be taken back.
