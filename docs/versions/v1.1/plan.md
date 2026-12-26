# MacMail version 1.1: plan

The owner used version 1 on a Mac with two displays, in dark mode, and reported five things. This version answers them. The app still talks only to its fake servers.

This is the second version of the plan. A reviewer read the first, and what it found is worked in.

## 1. The request

1. **Displays.** A new message opens on the primary display although the app is on the secondary one. In that window, the choices of From open on the wrong display.
2. **Dark mode while writing.** The text of a message that is being written is light. Apple Mail can show it dark. Find out how others do it.
3. **Dark mode while reading.** The text of a message that is being read is light too.
4. **The list.** A row gets an effect while the mouse is on it. The owner chose from four mockups: a bar in the accent color at the left edge, and a tint of it that fades to the right.
5. **Buttons between head and text.** While the mouse is there, a small group of buttons stands on the line between the head of a message and its text, as in Apple Mail: reply, reply all, forward, mark as unread, delete, and one that opens the menu with the rest.

**What comes with it, though nobody asked for it in words:** a way to see one message in its own colors, because some mail will look wrong in the dark; the right display for the settings and the self-test, and the effect in the list of the Outbox, because the same code does both; the dark for signatures and the sample for pasting, which show the same kind of text; and two things that were left from the audit of version 1 (part G).

**Not in this version:** real accounts and the safety gate, other themes, buttons in the rows of the list, a choice of which buttons there are, and dark paper.

## 2. What was found

- **From on the wrong display is probably a fault of Electron 45 on macOS.** In [electron/electron#55518](https://github.com/electron/electron/issues/55518) a window that was dragged to another display goes on with its old place. The report is about changing its size and the zoom button. Other projects describe dropdowns and menus that open on the old display for the same reason, and went back to 44. The [source of the Chromium in 45.8.2](https://chromium.googlesource.com/chromium/src/+/refs/tags/156.0.8078.159/components/remote_cocoa/app_shim/native_widget_mac_nswindow.mm) still has the code that is named there. The owner approved going back to 44.13.3 until it is mended. That this mends From is not proven before the owner has tried it on two displays, so an early build with parts A and B went out for that. **If it does not,** From and the signature get a list that the page draws itself (`appearance: base-select`), and whether the app then goes back to 45 is asked again.
- **44 has security updates [until 2027-03-02](https://endoflife.date/electron).** The owner is asked before that date, whether the fault is mended by then or not. `docs/status.md` names it.
- **The new window on the wrong display is the app's own fault.** `#show` in `src/main/writingWindows.ts` gives a place only when the window in front is also one for writing. Without one, Electron centers a window on the primary display. The settings and the self-test have the same fault.
- **Apple Mail** has "Use dark backgrounds for messages". It turns plain and simply formatted text around, for reading and for writing, and leaves mail with a design of its own light. **Thunderbird** does the same with a dark background and light text, and can be told not to.
- `prefers-color-scheme` reaches the frame of a message as the system has it (`docs/facts.md`).

## 3. Design

### Displays

A pure function in the main process gets the size of the new window, the place of the window it belongs to, and the usable areas of the displays. It answers with a place: in the middle over that window, on the display that has most of it, moved so that it is whole inside the usable area, and no larger than that. A window for writing that is opened from another one still stands a step to the right and below it, and starts again at the top left of the area when it would leave it. The window it belongs to is the one in front, and without one the main window, and then any other that is open. When there is none, it opens on the display with the mouse. While another window for writing stands at that place already, it goes a step further. It is used for writing, the settings and the self-test. The main window keeps its own place.

### Reading in the dark

In light mode the dark changes nothing: without the new argument the cleaned message is as before. (Older faults of the cleaning that were found on the way are mended for light mode too. `decisions.md` names them.)

In dark mode each color of a message that is **read** is turned around while the message is cleaned. `cleanHtml` gets an argument for it that only the pane for reading gives. The same function cleans what is answered, forwarded, kept as a draft and printed, and there the colors must stay as they are. Each style text is turned around first and goes through `cleanCss` after that, inside the hooks that `cleanHtml` has, so that cleaning is still the last step. Only the lightness of a color changes, and its hue stays:

- backgrounds, and gradients, become dark. White becomes the color of the window. What is dark already stays;
- text becomes light. What is light already stays, so white on a dark blue button still is;
- borders are turned around.

The browser does the arithmetic: a color `X` becomes `oklch(from X calc(...) c h)`. The style texts are read with the browser's own parser (`CSSStyleSheet`), which knows every way of writing a color. It writes escaped signs out again, so each `<` in its result is escaped anew: otherwise a style could end early. Attributes (`bgcolor`, `text`, `link`, `color`) become rules without weight (`:where([bgcolor="..."])`) at the beginning. Such a rule is made only from a value that is a color, and an attribute with anything else is removed. A message says nothing about its own dark mode, as now: `prefers-color-scheme` never matches, and `color-scheme` in it is dropped.

The frame gets a third kind beside `html` and `text`: `dark`, with a dark page and light text. The frame that measures uses the same style. The frame's sandbox and policy do not change. Pictures stay as they are, and those that can be transparent get a faint light edge, so that a dark logo can be seen. When the system's setting changes, open messages are shown again.

**A way out.** Some mail will look wrong, above all text on a background picture. "Show on Light Background" in the View menu and in the menus of an open message shows that message as in light mode, and back. It holds while the message is open. It is there only in dark mode and only for HTML.

Plain text gets the same dark background as the rest, in place of Chromium's own. Printing is always light.

### Writing in the dark

The text is dark only for the eye. The page of the editor has a dark background and light text of its own in dark mode, and since text without a color has none in the message either, most of it needs no more. Its pictures are not touched. What has a color of its own is turned around by a CSS filter (`invert(0.88) hue-rotate(180deg)`): the text that the user has given a color or a highlight, and the quote of an answer, each as a whole, and never one inside another. So nothing in the text knows of it, and what is sent, saved and copied is the same as in light mode.

Pictures inside a quote, or inside text with a color, get the opposite filter. That is exact for grays and off for strong colors (a yellow turns pale), because the filter cuts off what is too bright. It is accepted for a quote in the window for writing. The message itself shows its pictures as they are.

The editor for signatures is the same page. The sample for pasting gets the same colors.

Two ways, because they have different needs. A message that is read is shown once and has to look right, with its dark headers untouched. A text that is written changes with every key and must not be changed by being shown.

### Buttons between head and text

A group of buttons in the middle of the line below the head, half over the head and half over the text. It shows while the mouse is on the head or on the group itself, as in Apple Mail, and goes when the mouse leaves both. The head and what may follow it (the lines about pictures and drafts) get enough room at the line that the group covers none of their text or buttons. Of the text it covers 14 pixels while it shows, which is less than the margin that a message has unless it says otherwise. In a conversation each open message has its own group, for that message, and keeps the "Actions for this message" button that it has.

The buttons send the commands that the toolbar and the menus have: `reply`, `reply-all`, `forward`, `read`, `delete`. The one for reading says "Mark as Read" when the message is unread. The last opens the menu that a message has now, with the headers, the source and the light background too. What cannot be done with a message (answering a draft) has no button. Hidden buttons are not in the tab order: every command has its place in the menus already. Pressing one does not take the keyboard from where it is.

**No outside-world code is added.** Delete and mark as unread are two more places to press for calls that exist, and nothing in the engine changes.

### The list

`:hover` on a row that is not selected, in both lists (mail and Outbox).

## 4. Work and checks

One slice and one pull request, because the parts are small and share files. The parts in order:

| Part | Checks |
|---|---|
| A. Electron 44.13.3 | The smoke test and all whole-app tests pass on it, on GitHub's Linux and Mac. `npm run package` builds the Mac app. The test that opens 100,000 messages in under 200 ms is close to its limit in the cloud container (132 to 260 ms on 44, 148 to 184 ms on 45). Its times on GitHub are read at every run of this pull request. If it fails there, the list is made faster or the owner is asked. The limit stays. |
| B. Displays | Unit tests of the function: main window on the right, left and upper display (negative coordinates), across two displays, in a corner, a window larger than the display, a step that would leave the area. Whole-app, on the one display of the machines that test: a new message, a reply, the settings and the self-test open over the main window in two corners, and whole on the display. New messages do not lie over each other, and without another window one opens on the display with the mouse. |
| C. Reading | Whole-app, by computed colors in dark mode: a white background becomes `#1e1e20` to within 2 in each channel, and black text is lighter than 85%; a message without colors has light text on dark; a light gray box is darker than 40% and lighter than the page; white text on a dark blue header is unchanged, and so is the header; a button keeps its hue to within 10 degrees; `bgcolor` with and without `#` and by name gives the same as the style, and nonsense gives the dark page; the same for `<font color>`; styles in `<style>`, in `@media`, with `!important` and in a gradient are turned around; a message's own `@media (prefers-color-scheme: dark)` and `color-scheme` change nothing. For each text in six invented messages, the contrast with the background behind it is at least 4.5 to 1 where it was in light mode. A picture's pixels are unchanged. |
| | In light mode the cleaned HTML of the messages in the tests is the same as `cleanHtml` without the new argument gives, and the dark adds nothing to that path (read in the diff). A reply, a forwarded message and a draft of a colored HTML message that are written in dark mode are the same, byte for byte, as in light mode. The printed page is light in dark mode. |
| | Switching the system's setting with a message open changes it. "Show on Light Background" and back, alone and in a conversation. A message in a conversation is as high as in light mode. The 2,400-cell message is on the screen in dark mode within 1.5 times its time in light mode plus 100 ms. |
| | The hostile messages of `hostile.ts` pass in dark mode too, with new ones: attributes that try to end their rule and load a picture, and a style with an escaped `</style>`. |
| D. Writing | In dark mode, by the pixels of a screenshot: the page is within 4 of `#1e1e20`, typed text is lighter than 85%, text in a color keeps its hue to within 25 degrees and has a contrast of at least 4.5 to 1, black text that was given its color by hand can be read, and a picture in the user's own text has exactly its colors. In a quote, a white background is dark and black text is light, and a gray picture is the same to within 5 in each channel. The message that is sent is the same in dark and in light mode. Typing stays below the limit that `writing.spec.ts` has now, in dark mode. The editor for signatures and the sample for pasting are dark. |
| E. Buttons | They show with the mouse on the head and on the buttons, and are gone when it is on the text or the list. Each does its command for its message, alone and in the middle of a conversation. A draft has no answer buttons. The last opens the menu. They cover no text and no button of the head or the line about pictures, at the smallest window and with attachments. A long head that scrolls keeps them at the line. Pressing one leaves the keyboard where it was, and Tab does not reach them. |
| F. The list | The row under the mouse has the bar and the tint, a selected one has not, and the text on it has a contrast of at least 4.5 to 1 in both modes. The same in the Outbox. |
| G. From the audit | `docs/versions/v1/escapes.md` names two defects that were in merged code: accounts did not hear at once that the network was back unless the main window was open, and the address shown for a link could be missing or left over. The click in `message.spec.ts` that was tried a second time is tried once, as before. If it fails on GitHub, what the test prints of it is looked into, and it does not get its second try back. |

An existing test that changes because the behavior does: "pictures of the message show…" in `message.spec.ts` looks at the colors of a message while the system is dark. It keeps all it checks, and gets there with "Show on Light Background". What the sample for pasting looks like was decided the other way in version 1 (white), and is decided anew.

Pictures of a set of samples in light and dark are looked at before the merge: nothing may be unreadable, and nothing may be cut off or covered.

## 5. On the stop list

- The version of `electron` changes from 45.8.2 to 44.13.3. **Approved by the owner.**
- Nothing else: no new package, service or host, no outside-world code, no check loosened, and one made stricter.

## 6. For the owner to try

No test here has two displays or a Mac's own dropdowns. On the Mac with two displays: drag the app to the second one, open a new message, and look where it and the choices of From open. Then a right click on a row, and changing the size of a window there. This is asked first, with an early build, because parts A and B rest on it.

In a quote in the window for writing, photos and logos with strong colors look paler in the dark than they are. They are sent as they were.

## 7. What can go wrong

- **Electron 44 lacks something the app uses, or is slower.** All 417 whole-app tests passed on it once, and once one of them was over its limit of time.
- **A message looks bad in the dark.** Known: text on background pictures, dark shadows. The way out is the command.
- **The filter slows typing.** The test measures it.
- **Text copied from a message in the dark takes its turned colors along.** Pasting in this app drops colors unless the settings keep them. It is a known gap.
