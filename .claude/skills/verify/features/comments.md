# Comments

A person writes short comments with their time while a task runs or about the day, and a longer one with ratings when a task is done. They read them back on today's list and in the log.

## Sub-features

- Comments on a running task, in a popover under its row or from a command.
- The completion dialog of a finished task: `Focus:`, `Energy:`, `Comments while working` and a text of its own.
- Comments on the day, in a window at the bottom right of the list.
- Rewrite and delete, on today's list and in the completion dialog.

## How to get to it (user POV)

- Running task: press 💬 (`Comments`) on its row. An AI task takes no comments while it runs.
- Finished task: press 💬 on its row. Stopping a task on today's list does not open the dialog. On the [project screen](./project-screen.md) it opens by itself.
- The day: turn on `Comments for the day` in the plugin's settings, `Advanced settings`. Then press the round button (`Today's comments`) on today's list, or `Today` in the project screen's comments.
- Commands, without hotkeys: `Leave a comment` (the running task, else the day) and `Leave a comment on the running task` (a dialog over any screen).
- Read back: turn on `Show comments in the task list` in `Advanced settings` to see them under each row, or open ☰ and choose `Log`.
- Change: point at a comment, then press the pencil (`Edit this comment`) or the trash can (`Delete this comment`). The ✓ comment under a row has only the pencil, which opens the completion dialog.

## Driving it with Playwright

Preconditions: each spec makes its own tasks for today and writes the two settings itself. "The state file" is `TaskChute/Logs/<month>-state.json`.

- **Turn on the day's comments.** Partly by code: the spec writes the setting instead of using its switch. Run `npm run test:e2e -- specs/today/write-comments.spec.ts -g "off by default and appears"`. The round button is hidden at first, and visible when the list is opened again.
- **Comment on the day.** Press the round button, type, press Enter, then Esc. Run `npm run test:e2e -- specs/today/write-comments.spec.ts -g "kept in the day state"`. The comment is in the window and in the state file. The button shows no count. The comment is there after the list is closed and opened.
- **Read the list beside the day's window.** Click the list, then close the window with × and with the round button. Run `npm run test:e2e -- specs/today/write-comments.spec.ts -g "floats over the bottom right"`. The window lies inside the list, above the button. The click on the list leaves it open.
- **Comment on a running task.** Press 💬, type, press Enter, stop the task, press 💬 again. Run `npm run test:e2e -- specs/today/write-comments.spec.ts -g "the completion modal lists them"`. The state file has the comment with an `instanceId`. Stopping closes the popover, and the completion dialog lists the comment.
- **Write several in the popover.** Run `npm run test:e2e -- specs/today/write-comments.spec.ts -g "moves no row"`, then `npm run test:e2e -- specs/today/write-comments.spec.ts -g "keeps its size"`. It opens under the 💬 with the input focused, and no row moves. The oldest is on top. Three fit, the fourth makes the list scroll to the newest. Esc closes it.
- **The completion comment changed elsewhere meanwhile.** Partly by code: the spec rewrites the month's log while the dialog is open. Run `npm run test:e2e -- specs/app/keep-what-changed-elsewhere.spec.ts -g "the comment of a finished task"`. Edited in both, nothing is saved, a notice says so and the text stays. Not edited here, the other text stays and the rating is saved.
- **A finished task changed on another device, with the list left open.** Partly by code: the spec writes the other device's record and the month's log. Run `npm run test:e2e -- specs/app/keep-comment-changed-elsewhere.spec.ts`. The dialog opens with the other device's text. The times it corrected are still in the log and on the row after a comment is saved here.
- **Start the task again.** Comment, choose `Reset to not started` in the row's ⋯ menu, reopen the list, start. Run `npm run test:e2e -- specs/today/write-comments.spec.ts -g "come back after it is reset"`. The 💬 is marked as having comments. The spec does not open them.
- **See which tasks have comments.** Move the pointer on and off the rows. Run `npm run test:e2e -- specs/today/write-comments.spec.ts -g "shows on hover until its first comment"` (running), then `npm run test:e2e -- specs/today/write-comments.spec.ts -g "only while its row is hovered"` (finished). An empty 💬 shows only under the pointer. One with a comment stays. A task not started never shows it.
- **Finished task on a phone.** Tap where the empty 💬 is. Run `npm run test:e2e -- specs/today/write-comments.spec.ts -g "on a phone a done"`. The 💬 is not visible, and the completion dialog opens with an empty text.
- **Comment by command over a note.** Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "opens its comment over a note"`, then `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "says so when nothing is running"`. A dialog names the task, Enter saves to the state file, and the note stays on screen. With nothing running a notice says `No task is running.`
- **Comment by command with several running.** Type part of a name, press Enter, write. Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "lists them to pick from"`. The list has all three tasks, then only the match. The comment in the state file has that row's id.
- **Rewrite a comment on the day.** Press the pencil, change the text, press Enter. Edit again and press Esc. Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "rewritten in place and kept"`. The text changes, its time and id stay. Esc drops only the edit, and the window stays open.
- **Rewrite and delete under a row.** Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "are rewritten and deleted there"`. Both buttons appear on hover. `Delete this comment?` shows the text. The row and the state file follow.
- **Delete from the day's window and the popover.** Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "cancel or Esc keeps the comment"`. In the day's window `Cancel` has the focus. Esc there and `Cancel` in the popover keep the comment. `Delete` takes it off the screen and out of the day.
- **Change them in the completion dialog.** Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "completion dialog rewrites"`. Esc drops the edit and leaves the dialog open. Enter saves, and deleting asks first. The state file follows.
- **Read them under the rows.** Partly by code: the specs write the setting instead of using its switch. Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "sit under its row"`, then `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "shows post-execution comments"`. Comments from the run have times. The one saved in the completion dialog comes last with ✓, is there after reopening the list, and changes through its pencil. With the setting off there are none.
- **Read them in the log.** Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "the execution log shows them"`. The [log](./log.md) has the task's comment in its row, without a time, and the day's under the table with one. The spec's test of the log table's widths belongs to the log.
- **Not covered yet: the switches in the settings, the `Energy:` rating, the completion text on the `Log` screen, and running `Leave a comment`.** The specs here write the settings. Only `specs/projects/project-comments.spec.ts` presses `Comments for the day`, and it looks at the [project screen](./project-screen.md), not at today's list. The specs set only `Focus:`, on today's list and on the project screen. No spec looks for the completion text on the `Log` screen. For `Leave a comment` a spec checks only that it is registered, and no spec runs either command with the list closed.
- **Not covered yet: a comment written on another device before the one saved here got there.** The dialog should then show the other device's text, or stop with the notice if it arrives while the dialog is open. The text, `Focus:` and `Energy:` are compared one by one, so a rating given elsewhere stays beside a text saved here. Only `tests/ui/task/task-completion-controller.test.ts` checks this. No test uses two real devices.
- **Not covered yet: two tabs with the same day.** Post in one and then in the other, or on today's list and under `Today` of the project screen. Both comments should stay, and so should text being written in the other tab. Only `tests/views/taskchute-view/two-tab-comments.test.ts` and `tests/project-screen/two-tab-comment-save.test.ts` check this.
- **Not covered yet: a comment before the log folder is chosen.** With files in both `Log` and `Logs`, the first `Add` should ask for the folder and keep the text in the box, and only the next one saves it. Only `tests/features/comments/comments-undecided-log.test.ts` checks this. Choosing is in [Settings](./settings.md).
- **Not covered yet: writing on a phone or in a narrow pane, and other days.** No spec opens the day's drawer, the panel under a row, or another day, where comments can be read, changed and deleted but not added. Only unit tests cover these, a comment sent after midnight, unsent text and an edit left empty.

## Gotchas

- With the list 600 px wide or less, 💬 opens a panel under the row (newest first) and not the popover. Widen the window first.
- Poll the state file. A deleted comment stays in it with `deletedAt`. The text and ratings of the completion dialog are in `<month>-tasks.json` instead.
- Hover the comment before you press its buttons. Test titles call the trash can ×. For a phone, size the window before `emulateMobile`, wait for the plugin to load again, then turn on touch.
