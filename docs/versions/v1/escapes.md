# Version 1: escapes

One line for each defect found after the code that caused it was merged: date, what was wrong, who found it, the stage that delivered it, and the pull request that fixed it.

- 2026-12-25: when the network returned, only an open main window told the engine, so without one the accounts could wait up to five minutes for their next try (`src/renderer/MainWindow.tsx`). Found by the version review, delivered by stage 1, fixed in f585297 (pull request 3).
- 2026-12-25: the address shown for a link under the mouse could be missing, or stay after the mouse had left (`src/preload/preload.ts`). Found by the lead, delivered by stage 1, fixed in 4e0ded3 and 83d6013 (pull request 3).
- 2026-12-26: a new message, the settings and the self-test opened on the primary display, wherever the app was. Found by the owner, delivered by the setup and stages 1 and 2, fixed in version 1.1 (pull request 4).
- 2026-12-26: with two displays, the choices of From opened on the other one, because of a fault in Electron 45. Found by the owner, delivered by the setup, version 1.1 goes back to Electron 44 (pull request 4).
- 2026-12-26: a hostile message could put an element with a script of its own into a reply to it. Its style had an escaped `</style>`, which the editor wrote out when it bound the style to the quote (`src/renderer/quotes.ts`). The policy of the window ran no such script, but it would have been sent with the reply. Found by a writer, delivered by stage 2, fixed in version 1.1 (pull request 4).
- 2026-12-26: a message with a style of many thousand open brackets stopped the window that showed or answered it (`src/renderer/cleanCss.ts`). Found by a writer, delivered by stage 1, fixed in version 1.1 (pull request 4).
- 2026-12-26: in a narrow window "Save All" covered "Save" of the last file (`src/renderer/index.css`). Found by a writer, delivered by stage 1, fixed in version 1.1 (pull request 4).
- 2026-12-26: a message that gives its colors in attributes of its body (`bgcolor` and `text`) kept the first and lost the second, so that white text on navy was black on navy (`src/renderer/cleanHtml.ts`). Found by the version review, delivered by stage 1, fixed in version 1.1 (pull request 4).
- 2026-12-26: when the style of a message's body named a picture of another computer, a reply lost the colors that the body gave in attributes, so that white text on navy was sent without both (`src/renderer/quotes.ts`). Found by a reviewer, delivered by stage 2, fixed in version 1.1 (pull request 4).
