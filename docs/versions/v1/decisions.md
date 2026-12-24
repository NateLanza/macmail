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
- 2026-12-24, setup: Chromium's own network is closed for the whole app and not only for each window, because a page can get past the request filter (see `docs/facts.md`). A picture from a mail that the user allows will therefore have to be fetched by the engine, or this choice has to be looked at again.
- 2026-12-24, setup: the secret scan reads each change twice, with and without file names, instead of keeping an edited copy of the scanner's rules, which would have to be redone for each new version of the scanner.
- 2026-12-24, stage 1: each account has two connections. One waits on the Inbox and only says that something happened; the other does all the work, one step at a time, so that two steps never disagree about what is in the cache.
- 2026-12-24, stage 1: downloads are counted in the cache and limited to 1,000 MB a day for Gmail and 100 MB in 15 minutes for Zoho. New mail and a message someone opens are not held back by the limit.
- 2026-12-24, stage 1: a server that owes an answer and says nothing for 90 seconds counts as gone. The library's own 5 minutes would hide a lost network for that long.
- 2026-12-24, stage 1: a message that the server cannot read is left out by halving the request, because Gmail refuses the whole request for one such message.
- 2026-12-24, stage 1: the engine shows its own words for every failure and never the server's, which can repeat an address or a password.
