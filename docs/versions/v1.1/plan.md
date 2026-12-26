# MacMail version 1.1: plan

The owner used version 1 on a Mac with two displays, in dark mode, and reported five things. This version answers them and adds nothing else. The app still talks only to its fake servers.

## 1. The request

1. **Displays.** A new message opens on the primary display although the app is on the secondary one. In that window, the choices of From open on the wrong display.
2. **Dark mode while writing.** The text of a message that is being written is light. Apple Mail can show it dark. Find out how others do it.
3. **Dark mode while reading.** The text of a message that is being read is light too.
4. **The list.** A row gets an effect while the mouse is on it. The owner chose from four mockups: a bar in the accent color at the left edge, and a tint of it that fades to the right.
5. **Buttons between head and text.** While the mouse is there, a small group of buttons stands on the line between the head of a message and its text, as in Apple Mail: reply, reply all, forward, mark as unread, delete, and one that opens the menu with the rest.

**Not in this version:** real accounts and the safety gate, other themes, buttons in the rows of the list, a choice of which buttons there are, and dark paper.

## 2. What was found

- **From on the wrong display is a fault of Electron 45 on macOS.** After a window was dragged to another display, the app goes on with its old place, and everything that the system draws for it (dropdowns, menus) opens there ([electron/electron#55518](https://github.com/electron/electron/issues/55518)). Electron 44 does not have it. The [source of the Chromium in 45.8.2](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.159/components/remote_cocoa/app_shim/native_widget_mac_nswindow.mm) still has the code that the report names. The owner approved going back to 44.13.3 until it is mended. 44 has security updates [until 2027-03-02](https://endoflife.date/electron).
- **The new window on the wrong display is the app's own fault.** `#show` in `src/main/writingWindows.ts` gives a place only when the window in front is also one for writing. Without one, Electron centers a window on the primary display. The settings and the self-test have the same fault.
- **Apple Mail** has "Use dark backgrounds for messages". It turns plain and simply formatted text around, for reading and for writing, and leaves mail with a design of its own light. **Thunderbird** does the same with a dark background and light text, and can be told not to.
- `prefers-color-scheme` reaches the frame of a message as the system has it (`docs/facts.md`).

## 3. Design

### Displays

A pure function in the main process gets the size of the new window, the place of the window it belongs to, and the usable areas of the displays. It answers with a place: in the middle over that window, on the display that has most of it, moved so that it is whole inside the usable area, and no larger than that. A window for writing that is opened from another one still stands a step to the right and below it, and starts again at the top left of the area when it would leave it. The window it belongs to is the one in front, and without one the main window. Without a main window Electron chooses, as now. It is used for writing, the settings and the self-test. The main window keeps its own place.

### Reading in the dark

In light mode nothing changes: the cleaned message is the same, byte for byte.

In dark mode each color of a message is turned around while the message is cleaned, in the hooks that `cleanHtml` has, so that cleaning is still the last thing that writes HTML. Only its lightness changes, and its hue stays:

- backgrounds, and gradients, become dark. White becomes the color of the window. What is dark already stays;
- text becomes light. What is light already stays, so white on a dark blue button still is;
- borders are turned around.

The browser does the arithmetic: a color `X` becomes `oklch(from X calc(...) c h)`. The style texts are read with the browser's own parser (`CSSStyleSheet`), which knows every way of writing a color. `cleanCss` runs before, as now. Attributes (`bgcolor`, `text`, `link`, `color`) become rules without weight (`:where([bgcolor="..."])`) at the beginning, and are removed when they are no color. A message says nothing about its own dark mode, as now: `prefers-color-scheme` never matches, and `color-scheme` in it is dropped.

The frame gets a third kind beside `html` and `text`: `dark`, with a dark page and light text. The frame that measures uses the same style. The frame's sandbox and policy do not change. Pictures stay as they are, and those that can be transparent get a faint light edge, so that a dark logo can be seen. When the system's setting changes, open messages are shown again.

**A way out.** Some mail will look wrong, above all text on a background picture. "Show on Light Background" in the View menu and in the menus of an open message shows that message as in light mode, and back. It holds while the message is open. It is there only in dark mode and only for HTML.

Printing is always light.

### Writing in the dark

The text is turned around only for the eye: in dark mode the frame of the editor has a CSS filter (`invert(0.88) hue-rotate(180deg)`), and the pictures in it have the opposite one. So nothing in the text knows of it, and what is sent, saved and copied is the same as in light mode. White becomes the color of the window. The editor for signatures and the sample for pasting use the same frame or the same colors, and get the same filter.

Two ways, because they have different needs. A message that is read is shown once and has to look right, with its photos and dark headers untouched. A text that is written changes with every key and must not be changed by being shown.

### Buttons between head and text

A group of buttons in the middle of the line below the head, half over the head and half over the empty edge of the text. It shows while the mouse is on the head or within 16 pixels of the line, and at once goes when the mouse leaves. A strip without content lies over the first 16 pixels of the text, because the page cannot see where the mouse is inside the frame. In a conversation each open message has its own group, for that message. When a line about pictures or a draft follows the head, the group stands above the line and not over it.

The buttons send the commands that the toolbar and the menus have: `reply`, `reply-all`, `forward`, `read`, `delete`. The one for reading says "Mark as Read" when the message is unread. The last opens the menu that a message has now, with the headers, the source and the light background too. What cannot be done with a message (answering a draft) has no button. Hidden buttons are not in the tab order: every command has its place in the menus already. Pressing one does not take the keyboard from where it is.

**No outside-world code is added.** Delete and mark as unread go through the calls that exist, and nothing in the engine changes.

### The list

`:hover` on a row that is not selected, in both lists (mail and Outbox).

## 4. Work and checks

One slice and one pull request, because the parts are small and share files. The parts in order:

| Part | Checks |
|---|---|
| A. Electron 44.13.3 | The smoke test and all whole-app tests pass on it. `npm run package` builds the Mac app. |
| B. Displays | Unit tests of the function: main window on the right, left and upper display (negative coordinates), across two displays, in a corner, a window larger than the display, a step that would leave the area. Whole-app: with the main window moved away from the middle, a new message, a reply, the settings and the self-test open over it; a second message is a step away from the first. |
| C. Reading | Whole-app, by computed colors: white page and black text; no colors at all; light gray boxes; a dark header with white text stays; a colored button keeps its hue; a link; `bgcolor` with and without `#`, by name, and nonsense; `<font color>`; a style in `<style>`, in `@media` and with `!important`; a gradient. For each text in a set of six invented messages, the contrast with the background behind it is at least 4.5 to 1 where it was in light mode. In light mode the HTML given to the frame is the same as from the code of version 1. Switching the system's setting with a message open changes it. "Show on Light Background" and back, alone and in a conversation. The printed page is light in dark mode. The hostile messages of `hostile.ts` pass in dark mode too. A conversation's message is as high as in light mode. |
| D. Writing | In dark mode the pixels behind the text are dark and those of the letters light, and a picture in the text keeps its colors to within the filter's 12%. The message that is sent is the same in dark and in light mode. Typing stays below the limit that `writing.spec.ts` has now, in dark mode. |
| E. Buttons | They show with the mouse on the head, on the line and on the buttons, and not elsewhere. Each does its command for its message, alone and in the middle of a conversation. A draft has no answer buttons. The rest opens the menu. They never cover "Load Pictures". A long head that scrolls keeps them at the line. |
| F. The list | The row under the mouse has the bar and the tint, a selected one has not, and the text on it has a contrast of at least 4.5 to 1 in both modes. |
| G. Left from the audit of version 1 | Two lines in `docs/versions/v1/escapes.md`. The click in `message.spec.ts` that was tried twice is tried once again, as it was before. |

Existing tests that change because the behavior does: "pictures of the message show…" in `message.spec.ts` looks at the light colors while the system is dark. It does so in light mode from now on, and part C checks the dark ones. A test that places the first writing window follows part B.

Screenshots of everything in light and dark are looked at before the merge.

## 5. On the stop list

- The version of `electron` changes from 45.8.2 to 44.13.3. **Approved by the owner.**
- Nothing else: no new package, service or host, no outside-world code, no check loosened, and one made stricter.

## 6. For the owner to try

No test here has two displays or a Mac's own dropdowns. On the Mac with two displays: drag the app to the second one, open a new message, and look where it and the choices of From open. Then a right click on a row, and changing the size of a window there.

## 7. What can go wrong

- **Electron 44 lacks something the app uses.** The type check passed. The whole-app tests decide.
- **A message looks bad in the dark.** Known: text on background pictures, colors in CSS variables, dark shadows. The way out is the command.
- **The filter slows typing.** The test measures it.
- **Going to 45 or later is forgotten.** `docs/status.md` names the date.
