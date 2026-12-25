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
- 2026-12-24, stage 1: the cache keeps what the server has and what the user changed apart, and lays the changes over the rest. A change stays in the list until the end of the first check that began after the server made it, so an answer from before it can never show the old state again.
- 2026-12-24, stage 1: a change made in the middle of a long check ends that check, and a new one starts at once, because the folder counts from its beginning no longer fit.
- 2026-12-24, stage 1: when the server refuses a change to many messages, the request is halved until the one it refuses is found. Only when it refuses the folder itself are all of them given up at once.
- 2026-12-24, stage 1: on a server without MOVE, the target's next number is written down before a copy is asked for. After a lost connection it tells whether the copy was made, so none is made twice. The original goes only when its copy has been seen.
- 2026-12-24, stage 1: a deletion forever that waits is given up when the move to Trash before it fails. It was allowed for Trash and for no other folder.
- 2026-12-24, stage 1: when the server says goodbye, the library goes on for a moment and finds nothing. An empty answer counts only while the connection is known to be there.
- 2026-12-24, stage 1: when a server is too busy for a change, the change and those after it wait for the next check that the timer or the user starts. The connection stays, and new mail still comes in, because a server can refuse one kind of command for a long time and answer all others.
- 2026-12-24, stage 1: a server that has no room for a message has refused the move, and the app says that the mailbox is full, because that does not pass by itself. For signing in and reading, the same code counts as a busy server, because Gmail and others use it for limits that pass.
- 2026-12-25, stage 1: the search index holds words and their places but no copy of the text. For 50,000 messages with 107 MB of text it takes 93 MB. Deleting works without the text, but a changed row has to be written whole.
- 2026-12-25, stage 1: database triggers put a message's headers into the index and take its entry out, so that no code that adds or deletes messages can forget it, and both happen in the same transaction.
- 2026-12-25, stage 1: bodies are read for the index one at a time between other work, from a list in the cache that survives a restart. A message of 25 MB holds up the engine for about 0.4 seconds.
- 2026-12-25, stage 1: the index has an extra part for first letters. It makes the index a third larger, and the first letter someone types takes 0.1 seconds instead of 0.3 in 50,000 messages.
- 2026-12-25, stage 1: the index tidies up after 40 percent of replaced entries instead of 10. Every body replaces the entry of its headers, and at 10 percent one message in a thousand took up to 0.4 seconds.
- 2026-12-25, stage 1: in quotes, and in an address, only the last word may be the beginning of a longer one. SQLite's search offers no more, and it still fits someone who is typing.
- 2026-12-25, stage 1: a search uses the first 1,000 characters and 32 different words of what was typed, so that a pasted page cannot hold up the engine. A text that is cut can find more than it should.
- 2026-12-25, stage 1: the engine takes the text out of HTML with its own code. The parser's version adds the addresses of links. For search only letters matter, so of the named entities it knows those of letters, and every other one ends a word.
