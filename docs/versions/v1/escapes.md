# Version 1: escapes

One line for each defect found after the code that caused it was merged: date, what was wrong, who found it, the stage that delivered it, and the pull request that fixed it.

- 2026-12-25: when the network returned, only an open main window told the engine, so without one the accounts could wait up to five minutes for their next try (`src/renderer/MainWindow.tsx`). Found by the version review, delivered by stage 1, fixed in f585297 (pull request 3).
- 2026-12-25: the address shown for a link under the mouse could be missing, or stay after the mouse had left (`src/preload/preload.ts`). Found by the lead, delivered by stage 1, fixed in 4e0ded3 and 83d6013 (pull request 3).
- 2026-12-26: a new message, the settings and the self-test opened on the primary display, wherever the app was. Found by the owner, delivered by the setup and stages 1 and 2, fixed in version 1.1 (pull request 4).
- 2026-12-26: with two displays, the choices of From opened on the other one, because of a fault in Electron 45. Found by the owner, delivered by the setup, version 1.1 goes back to Electron 44 (pull request 4).
