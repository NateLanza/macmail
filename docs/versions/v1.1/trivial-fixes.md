# Version 1.1: trivial fixes

One line for each change the lead wrote and merged without another reviewer: date, commit, files and size, what it fixed, and why it is trivial.

- 2026-12-26, "test: a click in a message is tried once again", `tests/e2e/message.spec.ts`, about 15 lines: the second try is gone, and what the test expects is what it expected before. Trivial: a check gets stricter.
- 2026-12-26, "test: wait for the clipboard, and tell why a click did nothing", `tests/e2e/settings.spec.ts` and `message.spec.ts`, about 15 lines: a test pasted before the page had copied, and what a failed test tells about itself could hide the failure. Trivial: only when the tests wait and what they print changes.
- 2026-12-26, "test: a killed engine has reported all but its last save", `src/engine/sending/draftCrashTestChild.ts`, about 10 lines: on a busy computer several saves had not been reported when the process was killed, and the test took that for a fault. Trivial: the next save waits for the report, and the test expects what it did.
- 2026-12-26, "fix: Save All has a place of its own in a narrow window", `src/renderer/index.css`, 5 lines. Trivial: the button wraps to the next line.
- 2026-12-26, "test: windows are placed on the one display that there is", `tests/e2e/mail.spec.ts`, about 90 lines: a Mac brings windows back that a test puts beyond the edge of its small display, so the tests keep to that display. Not so trivial: the last reviewer found that they no longer noticed a window on the wrong display. They do again, with a part of the display as one of its own.
- 2026-12-26, "fix: quotes with unusual grounds, and small gaps in the dark", `src/renderer/quotes.ts`, `darkColors.ts`, `cleanCss.ts` and `cleanHtml.ts`, about 25 lines: the findings of the fourth reading, each with a test that shows it. Trivial because each is one condition, none touches what is let through, and the tests compare whole values.
- 2026-12-27, "fix: on a small display new messages do not lie over each other", `src/main/placement.ts`, about 5 lines: the two sides of the display are looked at one by one. Trivial: a function of numbers, with tests for each side.
