# Version 1.1: decisions

Choices made without asking the owner, oldest first.

- 2026-12-26: the version is one slice and one pull request.
- 2026-12-26: a new window stands in the middle over the window it belongs to, moved until it is whole on that display. One that is opened from a window for writing stands a step beside it, as before.
- 2026-12-26: a message that is read has its colors rewritten, and a text that is written is only shown differently. The plan says why.
- 2026-12-26: "Show on Light Background" is for one message while it is open. There is no setting for all messages until somebody wants one.
- 2026-12-26: the buttons between head and text show while the mouse is on the head, as in Apple Mail, and not while it is on the text. The page cannot see the mouse there, and a strip to catch it would lie over links and text.
- 2026-12-26: they are not in the tab order, because every one of them is in the menus, the toolbar and has a shortcut.
- 2026-12-26: the plan's reviewer (Fable) found seven errors in the first version of the plan, and all are worked in. Its other remarks are too, except the colors in copied text, which are a known gap: no script runs in the frame, so nothing there can change what is copied.
- 2026-12-26: the smoke test was not run again on the code of version 1 before the first change, because it is the same tree that passed all checks on GitHub the day before.
- 2026-12-26: one writer built the dark for reading, and another the dark for writing, the buttons and the list, because these share few files.
- 2026-12-26: the plan's numbers for turning colors around were changed, because with them more than a quarter of the pairs of colors that can be read in light mode could not be read in the dark. `docs/facts.md` has what was measured.
- 2026-12-26: a bright background with a strong color stays a little lighter than the rule for grays gives, so that a yellow highlight can be seen.
- 2026-12-26: a style with more than 100 brackets inside each other is left out everywhere, in light mode and when pasting too. Before, it stopped the window.
- 2026-12-26: the settings are placed with their title bar, so their page is as high as before to a few points.
- 2026-12-26: a color with a CSS variable in it is turned around too, because dark text on the dark page could not be read. The plan had left it out. A background whose variable is no color is left out, so that the text on it can be read.
- 2026-12-26: the version review asked for a fix of the text color of a body in light mode in a later version, because this one promised the same light output. It is in this one, because "Show on Light Background" is the way out for mail that looks wrong in the dark.
- 2026-12-26: a style that nobody can read to its end is left out, when reading and when pasting. When the cleaning of a message fails for another reason, only its words are shown and quoted.
- 2026-12-26: a quote takes the text color of a page along only together with its ground, and drops a color when a picture was behind it, unless there is a color behind that. Of a ground that only a style sheet gives to the page it knows nothing. A page whose own style names a picture of another computer is sent with that style.
- 2026-12-27: where a step to the right and down has no room at one side, it begins again at that side alone. On a small display the third new message had come to lie over the first.
