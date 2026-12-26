# Version 1.1: trivial fixes

One line for each change the lead wrote and merged without another reviewer: date, commit, files and size, what it fixed, and why it is trivial.

- 2026-12-26, "test: a click in a message is tried once again", `tests/e2e/message.spec.ts`, about 15 lines: the second try is gone, and what the test expects is what it expected before. Trivial: a check gets stricter.
- 2026-12-26, "test: wait for the clipboard, and tell why a click did nothing", `tests/e2e/settings.spec.ts` and `message.spec.ts`, about 15 lines: a test pasted before the page had copied, and what a failed test tells about itself could hide the failure. Trivial: only when the tests wait and what they print changes.
- 2026-12-26, "test: a killed engine has reported all but its last save", `src/engine/sending/draftCrashTestChild.ts`, about 10 lines: on a busy computer several saves had not been reported when the process was killed, and the test took that for a fault. Trivial: the next save waits for the report, and the test expects what it did.
- 2026-12-26, "fix: Save All has a place of its own in a narrow window", `src/renderer/index.css`, 5 lines. Trivial: the button wraps to the next line.
