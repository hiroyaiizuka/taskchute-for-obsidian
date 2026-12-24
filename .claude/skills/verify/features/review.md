# Review

A person opens one note per day to look back on it. TaskChute makes the note the first time, from a template if one is set, and opens the same note after that.

## Sub-features

- Make the review note of the day the list shows.
- Open it again without changing it.
- Fill it from a template, and choose the start of its file name.

## How to get to it (user POV)

- Run the command `Open TaskChute`, press ☰ (`Open navigation`) and choose `Review`. There is no command, ribbon icon or button on a row for it.
- The ☰ of the goal, tree, project and bot screens has `Review` too. It brings up today's list first.
- In the plugin's settings, which open in a window of their own, the heading `Review` has `File name prefix` (at first `Review - `) and `Template file` (at first empty). Neither has to be set.
- The folder follows `Default storage location` in the [settings](./settings.md). A new vault has `TaskChute/Reviews`, an older one keeps `TaskChute/Review`.

## Driving it with Playwright

Preconditions: today's list is open. Click `.drawer-toggle`, then `.navigation-nav-item[data-section="review"]`. No spec does the second click, so only the first bullet has a command.

- **Find it in the menu.** Open today's list. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "the menu and the way to the tree follow"`. `Review` is the third item, after `Today` and `Routine`, with goals off and on. The spec never presses it.
- **Not covered yet: make the note of the day.** Press `Review`. `TaskChute/Reviews/Review - <YYYY-MM-DD>.md` should be in the vault, empty when no template is set. It should open in a new pane beside the list and be the active one, and the menu should close.
- **Not covered yet: the review of another day.** [Go to another day](./dates.md), then press `Review`. The date in the file name should be the day the list shows, not today.
- **Not covered yet: open an existing one.** Write a line in the note, go back to the list and press `Review` again. The same file should open with the line still in it, and no second file should appear. A template set in between should change nothing.
- **Not covered yet: fill it from a template.** Choose a note as `Template file`, then press `Review` on a day without a review. The new note should be the template's text with `{{date}}`, `{{year}}`, `{{month}}`, `{{day}}` and `{{logDataPath}}` replaced. The last one is the log folder, such as `TaskChute/Logs`. Any other `{{...}}` should stay as written.
- **Not covered yet: a template that is not there.** In the settings, a path without a note should show `File was not found: <path>` below the field and not be saved. If the chosen note is deleted later, `Review` should show the notice `Review template file was not found: <path>` and still make and open an empty review.
- **Not covered yet: the file name.** Set `File name prefix` to `Diary `, then press `Review`. The file should be `Diary <YYYY-MM-DD>.md`. A blank prefix should give `Review - ` again.
- **Not covered yet: from another screen, and on a phone.** The [goals spec](./goals.md) uses the ☰ of other screens but not `Review`. No spec opens a review in the [phone layout](./phone.md).

## Gotchas

- Use a day without a review to check the template or the prefix. A note that exists is never filled again, and after a prefix change the old file stays and a new one is made.
- Each press opens one more pane, even when the review is already open. Close the old one before you count panes. The new pane takes the focus, so click the list before you use a command that acts on it.
- If the note cannot be made, no notice shows and ☰ stays open. Read the console. The notice `Failed to display review: <reason>` is only for a note that was made but did not open.
