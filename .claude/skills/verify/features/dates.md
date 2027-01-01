# Go to another day

Today's list can show any day, past or future. A person looks back at what was done, plans ahead, and moves a task to the day it fits.

## Sub-features

- Go a day back or forward, or pick a day in a calendar.
- Come back to today.
- Read and correct a past day, or fill a future one. A future task cannot be started.
- Move a task to another day.
- What becomes of the list and its tasks when a new day begins.

## How to get to it (user POV)

- Run the command `Open TaskChute`. At the top, press ‹ (`Previous day`) or › (`Next day`).
- Press 🗓️ or the date itself (both `Open calendar`), then a day. ‹ and › in it are `Previous month` and `Next month`.
- To come back, press `Today` at the foot of that calendar, or run the command `Show today's tasks`.
- In the [log](./log.md), pick a day of the year and press `Open ↗`.
- To move a task, press ⋯ (`Task settings`) on its row, then `Move task`, then a day or `Today`. The right-click menu has no such item.
- With calendar registration on in the settings, `🗓️ Register calendar` moves a one-time task too when another date is set there.

## Driving it with Playwright

Preconditions: each spec makes its own task for today. The two with an AI use the synthetic Claude CLI. The arrows are the first and last `.date-nav-arrow` in `.taskchute-view-root`.

- **Move a task to tomorrow and back.** Partly by code: the spec calls the move itself, without `Move task` or its calendar. It presses › and ‹ on the screen. Run `npm run test:e2e -- specs/today/move-reset-and-rerun-task.spec.ts -g "moved to tomorrow and back"`. The row leaves today, is there once on tomorrow, then once on today again, where ▶️ starts it.
- **Look at tomorrow while a task runs.** Start a chat about a goal, press ›, close the chat, press ‹. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "while TaskChute shows another day"`. Tomorrow has no row of the task. Back on today the row is done, and the log has it as completed.
- **Stop a timer left from yesterday.** Partly by code: the spec writes yesterday's timer into `TaskChute/Logs/running-task.json`. Press ‹, stop the row, press ›. Run `npm run test:e2e -- specs/ai-pane/stop-one-row-of-note.spec.ts`. Yesterday's row is running, then done, and its timer leaves the file. Today's row of the same note still runs until it is stopped too.
- **Not covered yet: `Move task` on the screen.** No spec chooses it or presses a day in its calendar. The notice `Moved task to <date>` and `target_date` in the task note are not checked either.
- **Not covered yet: moving a routine, a copy, a running task or a linked pair.** The one move in a spec is of a single task that has not started. In the code a routine moved to a later day hides until then, a copy moves in the month's state file, and a running task takes its timer along.
- **Not covered yet: the calendar at the top and the date.** No spec opens it, changes the month, or reads the date. The date should read like `Today (12/24 Thu)` on today and `12/25 Fri` on another day.
- **Not covered yet: coming back to today in one step.** `specs/app/load-plugin.spec.ts` only checks that `Show today's tasks` exists. No spec presses `Today` in the calendar, or `Open ↗` in the log.
- **Not covered yet: what a future day allows.** No spec checks that the row's button is a dash and cannot be pressed, that a start time is refused with `Cannot start a future task.`, or that a task added there gets that day.
- **Not covered yet: starting a task on a past day.** In the code the task gets today's date and the list jumps to today. The closest spec only stops a row there.
- **Not covered yet: updating while a task without a `taskId` is running.** Start the timer in the older version, quit Obsidian and reopen the same vault after updating. Keep the original note at the same path with the same name and routine setting. The note and `running-task.json` must share a top-level folder such as `TaskChute`. If every folder from the note's parent through that shared folder still has a modification time at or before the start, the note and timer get the same new ID at startup. Check for one running row with its project and original start time. Editing the text of this note or another note is fine. Adding, deleting or moving an item in any of those folders after the timer starts leaves two rows. So does keeping the note at the vault root or under a different top-level folder from the timer file. Stop the running row and restart Obsidian to return to one row. Check that the log counts the time from the original start to the stop, including time with Obsidian closed.
- **Not covered yet: midnight.** No spec looks at what an open list shows once midnight has passed. The closest one moves the clock on a day and presses › ([a daily AI task](./ai-tasks.md)). Others date a timer back a day, as above and in [a chat cut off by a restart](./goal-sessions.md).

## Gotchas

- A list left open past midnight stays on the old day, and its date still says `Today` until the day is changed. A list opened anew starts on today.
- `Open TaskChute` brings an open list to the front on the day it was showing. Run `Show today's tasks` before you look for today's rows.
- An unfinished one-time task is not carried over. It stays on its `target_date`, so look for it there, not on today.
- Work out dates in the page, in local time. A run that crosses midnight mixes up today and tomorrow.
- `Today` in ⋯ `Move task` moves the task. `Today` in the calendar at the top only changes the day shown.
