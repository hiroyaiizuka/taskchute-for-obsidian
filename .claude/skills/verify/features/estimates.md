# Estimates and the day's end

A person gives tasks an estimate. A bar on top of today's list then says when the day ends, and by how much it runs past the time they wanted to stop.

## Sub-features

- Turn estimates on, and set a wanted end time for each weekday.
- Give a task an estimate: type it, press a usual one, take the average of past runs, or clear it.
- Read the bar: the end time, the time left, how many tasks have no estimate, and the time over.
- Compare the estimate with the measured time on a finished row. Both are kept in the log.

## How to get to it (user POV)

- Open the plugin's [settings](./settings.md), then `Advanced settings`, and under `Task creation` turn on `Enable estimates`. It is off in a new vault.
- The fields `Day end: Monday` to `Day end: Sunday` show below it once it is on. Write a time past midnight on from 24, like `25:00`.
- On the list, press the estimate on a task's row (`Estimate`). It shows `—` while there is none. With the keyboard, focus it and press Enter or Space.
- In the box, type `45`, `1h30` or `1:30` and press Enter or click outside. Or press `5 min` to `30 min`, `From past runs` or `Clear`. Escape closes it without saving.
- The bar needs no action. There is no command and no item in the ⋯ menu for any of this.

## Driving it with Playwright

Preconditions: the spec turns estimates on, sets every weekday's end to one minute from now, and makes two tasks for today, one with 30 minutes in its note.

- **Type an estimate and see the day's end.** Press the estimate of the second task, type `1h30` and press Enter. Run `npm run test:e2e -- specs/today/estimate-task-and-see-day-end.spec.ts -g "shows the overflow"`. The bar first says `1 without estimate`. Then the rows show `01:30` and `00:30`, the note has `estimatedMinutes: 90`, the bar's end time is 120 minutes from now (one minute either way), and the time over is visible. Its amount is not checked.
- **Press a usual estimate.** Open the box again and press `15 min`. Run `npm run test:e2e -- specs/today/estimate-task-and-see-day-end.spec.ts -g "shows the overflow"`. The row shows `00:15`. The note is not read again.
- **Turn estimates off and on.** Partly by code: the spec opens the settings but sets `Enable estimates` by a call, not by its switch. Run `npm run test:e2e -- specs/today/estimate-task-and-see-day-end.spec.ts -g "shows the overflow"`. Off, the bar and every estimate are gone. On again, both are back and the row still shows `00:15`.
- **See estimates on running and finished rows.** Partly by code: the spec sets the list's width. It runs in Japanese and finishes a task with an estimate. Run `npm run test:e2e -- specs/today/align-task-rows.spec.ts -g "with a mouse every row"`. In a list of 575px the finished row hides its measured time, and the label of its estimate says both, as `見積もり 01:30 → 所要時間 …`. Its other checks are in [Today's list](./today-list.md).
- **Not covered yet: the `Day end` fields.** The spec writes the times into the settings itself. No spec types one, leaves one empty, or tries `25:00` or a wrong time.
- **Not covered yet: `From past runs`.** No spec makes past runs. In the code it is the average of the task's last 10 finished runs, and the button stays disabled when there are none.
- **Not covered yet: the rest of the box.** `Clear`, Escape, a click outside, text it cannot read, and the phone's box, which asks for minutes only.
- **Not covered yet: what a finished or running task counts.** In the code a finished row shows estimate → measured time, except in a list 521 to 640 px wide, the estimate in red when it took longer. The run in `TaskChute/Logs/<month>-tasks.json` keeps `estimatedMinutes`, and the bar counts only what is left of a running task. [Time a task](./timer.md) covers the timer without estimates.
- **Not covered yet: how the bar treats other cases.** A task with a start time, a day that ends after midnight, another day, and AI tasks. The unit tests in `tests/estimate/` check most of this without Obsidian.

## Gotchas

- Do not run the spec after about 22:00 local time. The end then falls on the next day, the bar adds `(next day)`, and the check for a bare time fails.
- The bar hides when no unfinished task has an estimate, on other days, and on the `AI` board. Only a day set to end past midnight keeps it until that time. A missing bar does not mean the setting is off.
- AI tasks never show an estimate and do not move the end. A finished row shows one only if it had one when it was stopped, and it cannot be edited.
- The estimate belongs to the note, so every copy and every day of a routine shows the same one.
- The [log screen](./log.md) does not show estimates. Read the month's file.
- A task with a start time is not pulled forward. If the tasks before it end sooner, the count goes on from its start time.
