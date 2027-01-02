# Issues

A person writes down what they want to find out (an issue), what they will try for it (a hypothesis under it), and what came of it. Each is one note, and the issue screen lists them nested and edits the chosen one.

## Sub-features

- Create an issue, and add issues and hypotheses under it one after another.
- Edit one in its card: the title, the state, the aim, the date, the result and the texts.
- Move one by dragging or from its menu, also to the top.
- Filter the list, with the number of hidden ones always shown.
- Delete one with what is under it, or every lost hypothesis, and take that back.
- Put notes whose parent was written by hand under it, many at once.
- Use the screen in a narrow pane, the list and the card in turns.

## How to get to it (user POV)

- First turn on `Enable issues` in [the settings](./settings.md). It fills in `Issue files location` when that is empty.
- Open the screen: ☰ on today's list or beside another screen's heading, then `❓ Issues`. Or run the command `Open issues`.
- Create: the button `Create issue`, or the command of that name. `+` on an issue adds under it.
- Open a card: press a row. The ⋯ of a row or of the card, or a right-click on the row, has the rest.

## Driving it with Playwright

Preconditions: issues are on and the folder is `Issues`. Each spec sets both in memory and makes its own notes.

- **Issues off.** Open ☰ in a new vault. Run `npm run test:e2e -- specs/issues/ask-try-and-learn.spec.ts -g "turned off"`. Projects is in the menu and Issues is not.
- **From an issue to a learning.** Create an issue, add two hypotheses with Enter, set one to Running, write its result and learning, close the screen and open it again. Run `npm run test:e2e -- specs/issues/ask-try-and-learn.spec.ts -g "a state and a learning"`. Both notes name the issue by its mark, the note has `status`, `result` and the learning, and the card shows them again.
- **Drag, delete and undo.** Drag a hypothesis onto another issue, then delete it from the right-click menu and press `Undo`. Run `npm run test:e2e -- specs/issues/ask-try-and-learn.spec.ts -g "comes back with Undo"`. The note names the other issue, goes away, and comes back with the same text.
- **On a phone.** Open an issue far down the list and press `List`. Run `npm run test:e2e -- specs/issues/ask-try-and-learn.spec.ts -g "on a phone"`. The list hides while the card shows, and comes back where it was.
- **As narrow as it gets.** In a window 300px wide, open the filter and turn on aims and results. Run `npm run test:e2e -- specs/issues/ask-try-and-learn.spec.ts -g "nothing sticks out"`. Every button is inside the panel, the list does not scroll sideways, and each line under a title starts where the title does.
- **Renamed elsewhere while typed in.** Type into a card, then rename its note on the disk. Run `npm run test:e2e -- specs/issues/keep-text-of-a-note-gone-elsewhere.spec.ts -g "renamed on the disk"`. The cursor and the text stay, and leaving the field writes the text into the note under its new name and into no other. With `-g "in two steps"` the note goes, another card is opened, and the note comes back under a new name: the text goes into it without its card being opened.
- **Deleted elsewhere while typed in.** Type into a card, then delete its note on the disk. Run `npm run test:e2e -- specs/issues/keep-text-of-a-note-gone-elsewhere.spec.ts -g "deleted on the disk"`, and `-g "of a deleted note fits"` for panes 300px and 400px wide, where the list has a line that leads back to the text. The card says `The note is not there` with the text and a copy button, also above another card, until `Discard this text`. No note gets the text.
- **A note that cannot be read.** The spec makes the read fail by code. Run `npm run test:e2e -- specs/issues/keep-text-of-a-note-gone-elsewhere.spec.ts -g "cannot be read"`. The card says so in place of the one before, and `List` goes back.
- **Written in elsewhere while typed in.** Type into a card, let another app write the same section, and leave the field. Run `npm run test:e2e -- specs/issues/keep-text-of-a-note-gone-elsewhere.spec.ts -g "written in elsewhere"`. The note keeps what the other app wrote. A row pressed to leave the field opens at once. A learning of a hypothesis that is set to `Idea`, and the text of a note moved out of the folder, are there with a copy button until `Discard this text`.
- **How Obsidian reads a note.** No screen: the spec writes, renames and moves notes by direct calls. Run `npm run test:e2e -- specs/app/keep-issue-parent-and-fields.spec.ts`. The fields stay when sections are added below them, and a parent written as a link follows a rename and a move.
- **Not covered yet: the filter, `Move` in the menu, `Put them there`, deleting every lost hypothesis, and adding under an issue that is renamed elsewhere.** Unit tests in `tests/features/issue/` check them without Obsidian.
- **Not covered yet: typing Japanese, a finger, and the settings themselves.** The specs type English with a keyboard and set the settings directly.

## Gotchas

- New notes get the file name prefix `Issue - ` or `Hypothesis - `. The screen shows the title without it.
- Text, dates and numbers are saved when the field is left, the state at once. Leave the field, then poll the note.
- A text that could not be saved because the note changed elsewhere stays in its field, with `Show the latest` under it. It is in no file, and gone when Obsidian closes.
- A note that another app renames is a new file to Obsidian. The screen knows it again by `note_id`, and only when one note has that mark and no two had it for longer than a moment. Else the card says `The note is not there`.
- While no card is open, or a text was refused or failed in another card, a line at the top of the list says `Text for "…" is not saved`, with `Open`.
- The result and the learning show only once the state is not `Idea`.
- When the pane, not the window, is 720px wide or less, the list and the card take turns, and both stay in the page. Check what is visible. A new window with the file list open is that narrow: a spec that needs both sets a wider viewport first.
