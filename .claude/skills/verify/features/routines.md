# Routines

A person makes a task repeat, and it comes back by itself on the days its rule names. One screen lists all routines, to turn them off, change them or take them out.

## Sub-features

- Make a task a routine: daily, weekly by weekday, monthly by weekday, monthly by date.
- Give it an interval, a start time, and a start and end date.
- Edit a routine, turn it off, or remove it from the routines and keep the note.
- See all routines on the routine screen.
- Delete a routine for one day only.

## How to get to it (user POV)

- Run the command `Open TaskChute`, then press 🔄 on a row. Its tooltip is `Set as routine`, or `Routine task` once it is one. The dialog has `Routine type:` (`Daily`, `Weekly (by weekday)`, `Monthly (weekday)`, `Monthly (date)`), `Enabled:` and, for a routine, `Remove from routine`.
- Press ☰ and choose `Routine` for the `Routine manager`. The ☰ of the goal, tree, project and bot screens has it too, and brings up today's list first.
- In the `Routine manager`, press a title to open its note, ✓ or × to turn it on or off, the pencil (`Edit`), or the × at the end of the line (`Remove from routine`).
- To delete it for one day, use the row's ⋯ menu or a right-click on the row, then `Delete task`. The command `Delete selected task` does the same for the selected row.

## Driving it with Playwright

Preconditions: each spec writes the note of a daily routine that starts today. The one of changes elsewhere gives it no start date. No spec makes one through the dialog. Specs under `ai-pane/` and `bots/` also turn on AI tasks with the synthetic Claude CLI.

- **Delete a routine for today, then add it again.** Choose `Delete task` in ⋯ and confirm, open the list again, then add the task by name and pick the suggestion. Run `npm run test:e2e -- specs/today/move-reset-and-rerun-task.spec.ts -g "a routine deleted for today stays deleted"`. The routine shows as one row, is gone after the deletion and after the list opens again, and comes back as exactly one row.
- **Edit a routine that changed elsewhere meanwhile.** Press 🔄 on the row and type another start time. The spec then changes the start time in the note on the disk. Press `Save`. Run `npm run test:e2e -- specs/app/keep-what-changed-elsewhere.spec.ts -g "a routine, from the list and from the routine screen"`. The note keeps the other time, a notice says `This was changed elsewhere, so nothing was saved.`, and the dialog stays with the typed one. Put the old time back, change the interval and press `Save` again. The note has the new interval and the time from elsewhere. The spec then does the same from the pencil in the `Routine manager`.
- **Delete by right-click.** Right-click the row of an AI routine and choose `Delete task`. Run `npm run test:e2e -- specs/ai-pane/delete-ai-of-linked-task.spec.ts -g "not started yet by right click leaves"`. Its row is gone, also after the list opens again. Its note stays in the vault, and the row of the [linked task](./ai-tasks.md) stays.
- **Delete a finished routine.** Two linked daily routines have run today. Delete the AI one from ⋯ and leave the box for the other checked. Run `npm run test:e2e -- specs/ai-pane/delete-ai-of-linked-task.spec.ts -g "deleting the AI task finished takes"`. Both rows and their entries in the month's log are gone. Both notes stay.
- **Get it back from a backup.** Delete a routine for today, then restore a [backup](./backups.md) taken before that. Run `npm run test:e2e -- specs/settings/restore-backup.spec.ts -g "before a routine was deleted for today"`. The routine is one row on today's list again.
- **Keep it deleted after a restore.** Delete it, let a backup be taken, add it again, then restore that backup. Run `npm run test:e2e -- specs/settings/restore-backup.spec.ts -g "after a routine was deleted for today"`. The row is gone, also after the list opens again.
- **A Bot does not move a routine.** Partly by code: the spec writes the routine fields into the note while the Bot works on an answer. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "the day stays where a task was made a routine"`. The [Bot](./bots.md) reports the answer, and the day it named is not in the note.
- **Not covered yet: make a task a routine from its row.** No spec opens the 🔄 dialog on a task that is not a routine yet. `Save` should write `isRoutine`, `routine_type`, `routine_interval`, `routine_start`, `routine_enabled` and `scheduled_time` to the note and take `target_date` out.
- **Not covered yet: the days a routine shows on.** Specs only see a daily routine on today. Weekly and monthly rules, intervals over 1, the end date and other days are left to unit tests. So are the days handed to [the calendar](./tasks.md).
- **Not covered yet: change the other fields of a routine, turn it off, or remove it.** The specs change only the start time and the interval. A type, weekdays or an end date changed elsewhere are left to unit tests. No test looks at an interval, a start date, `Enabled:`, the linked task or the actions changed elsewhere. `Remove from routine` should set `isRoutine: false` and `routine_end` and keep the note.
- **Not covered yet: the routine screen.** One spec opens it and presses the pencil of its only line. A list of several, `Search (title / path)`, the switch and the title link are unproven.
- **Not covered yet: delete with the command, or delete only a copy of a routine.** The specs use ⋯ and right-click on the routine's own row.

## Gotchas

- `Delete task` takes a routine off the shown day only. On the only row of a task that is not a routine it also puts the note in the trash. Check `isRoutine` in the note first.
- After `Save` a task can leave the list at once: the chosen weekdays or dates may not include the shown day.
- Turning a routine off keeps it on the shown day if it was due then, as a one-time task with that `target_date`. It is gone from the other days.
- The dialog of a row needs a start time and offers 09:00. That field is locked for the first half second.
- There are two edit dialogs. The one from the `Routine manager` starts with `Type:`, has no `Remove from routine`, and also sets the [actions](./actions.md) of the task.
- [Moving a routine to a later day](./dates.md) hides it until that day. Its rule does not change.
