# Log

A person looks back on a year of work as a heatmap. They pick a day to see its counts, its finished runs, and the comments they left.

## Sub-features

- The year's heatmap: one cell per day, colored by the share of that day's tasks that were finished, with a tooltip.
- The day under it: `Total tasks`, `Completed`, and a table with `Task name`, `Execution time`, `Focus`, `Energy` and `Comment`.
- The comments left while a task ran, in its row. The day's own comments, under the table.
- Other days, other years, and a jump to the day's task list.

## How to get to it (user POV)

- Run the command `Open TaskChute`, press ☰ (`Open navigation`) and choose `Log`. The window `Task execution log` opens on this year, with today selected. This is the only way in: no command opens it.
- Another day: click its cell, or press Enter or Space on it. `Open ↗` beside the date closes the log and shows that day's [task list](./dates.md).
- Another year: the year list at the top right, from next year back to 2020.
- The day's comments: turn on `Comments for the day` in the plugin's settings, `Advanced settings`.
- `🔄 Restore data` belongs to [backups](./backups.md).

## Driving it with Playwright

Preconditions: each spec makes its own task for today and runs it from today's list.

- **Get a finished run into the month's log.** Start and stop a task, choose `Reset to not started`, then run it again. Run `npm run test:e2e -- specs/today/move-reset-and-rerun-task.spec.ts -g "leaves one entry in the log"`. `TaskChute/Logs/<month>-tasks.json` has one entry for the task under today, then none, then one. The spec reads the file and does not open the log. More on runs in [Time a task](./timer.md).
- **Read a day's comments.** Comment on a running task, stop it, comment on the day, then open the log. Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "the execution log shows them"`. Today's table is there without a click on a day. The task's row shows its comment without a time. `Today's comments` shows the day's comment with a time. The spec writes the setting itself, and no comment from the completion dialog is in it. More in [Comments](./comments.md).
- **Keep the table readable when it is narrow.** Partly by code: the spec finishes one task with a long name and opens the log, then sets the panel to 560 px and writes five ⭐️ and five ⚡️ into the cells itself. Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "the log table keeps headings"`. The table has one row. The five headings and the time stay on one line, and the name wraps. Both rating columns keep their width, and the icons fit. It does not prove that a saved rating is shown.
- **Not covered yet: the heatmap.** No spec looks at a cell, its color, its tooltip or the `Less` to `More` legend. Unit tests in `tests/heatmap/` cover the color steps.
- **Not covered yet: other days and years.** No spec clicks a cell, uses the keys, picks a year or presses `Open ↗`. The same goes for a day without runs (`No execution logs recorded for this day.`), a day to come (`This is a future date. No records yet.`) and another year before a day is picked (`Select a date`). A unit test covers picking another day.
- **Not covered yet: the numbers and the rest of a row.** No spec checks `Total tasks`, `Completed`, the count in `Task name`, ✅, the times shown, the order of the runs, a saved rating, or the text of the completion dialog. The specs find the row by its name or count it.
- **Not covered yet: the log on a phone.** The spec above narrows only the panel with the table, not the window.

## Gotchas

- The open log does not follow changes. A run is first added to `TaskChute/Logs/inbox/<device>/<month>.jsonl` and merged into the month's file a moment later. Poll the month's file, then open the log. If it is already open, close and open it again.
- A run belongs to the day it started. `Total tasks` is the number of rows the task list had when that day was last shown, so it can be higher than the number of runs.
- Opening the log writes to the vault. It rebuilds `TaskChute/Logs/heatmap/<year>/yearly-heatmap.json` for this year and may correct the day totals in the month files.
- A past year is read from that heatmap file when there is one. Seed the month files before the year is first shown, or delete the heatmap file. The panel below reads the month file, so the two can disagree.
- Each cell has the same accessible name as the `Open ↗` button of its day (`Open task list for <date>`), but a click on it only selects the day. Use `.heatmap-cell[data-date="<date>"]` and `.heatmap-detail-open-button`.
- Colors arrive a few frames after the grid. Wait for `data-level` on the cell. A day with nothing finished has none.
