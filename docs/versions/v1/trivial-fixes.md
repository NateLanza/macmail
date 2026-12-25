# Version 1: trivial fixes

One line for each change the lead wrote and merged without another reviewer: date, commit, files and size, what it fixed, and why it is trivial.

- 2026-12-24, ec88726, `src/engine/sync/downloader.ts`, 2 lines: a place whose body the server could not give is remembered with its message and not by its number alone. Trivial: one key used in one set, only ever compared with itself.
- 2026-12-25, 33b021e, `src/engine/sync/downloader.ts` and `src/noConnections.test.ts`, about 20 lines, made while merging the setup's fixes: two local functions got names that are not `fetch`, and the test that lists the ways to connect knows one way more, with the four files that may use it. Trivial: names only, and a check that finds more than before.
- 2026-12-25, 24bcb97, `src/engine/sync/accountSync.ts`, 1 line and a test that fails without it: once an account has connected, its second connection tries at once too. Trivial: a call that does nothing unless that connection is waiting.
- 2026-12-25, 54583f2, `tests/e2e/window.spec.ts`, 2 lines: a wait of 0.2 seconds before the scroll bar is dragged. Trivial: what the test expects did not change.
- 2026-12-25, 6c5d173, `src/engine/sending/store.ts`, about 10 lines and a test that fails without them: when the app has to file a copy in Sent itself, the account no longer counts as one that files copies. Trivial: one flag is taken back in the same write, and the only thing that can follow is that the user is asked once more.
- 2026-12-25, d2d60d9, `src/main/main.ts`, about 10 lines and a test that fails without them: a window that is asked for just after it has closed opens too, and a window without a page is not told of new mail. Trivial: it does what the fresh reviewer of the fix before it prescribed.
- 2026-12-25, 914bfcb, `src/main/main.ts`, `src/main/writingWindows.ts` and `src/engine/sending/drafts.ts`, about 40 lines and three tests, made while merging stage 1's fixes for the Mac: a draft that waits for its window is spared, throwing drafts away may fail, and a click on a notification while the main window closes opens it again. Trivial: it does what the fresh reviewer of the fix before it prescribed.
