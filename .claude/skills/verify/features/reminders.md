# Reminders

A person gives a task a clock time. At that time a dialog and, on the desktop, a system notification say the task is about to start.

## Sub-features

- Set, change and clear the reminder of a task, also while adding it.
- See the bell on the row, and get the dialog and the system notification.

## How to get to it (user POV)

- Run the command `Open TaskChute` and press ⋯ (`Task settings`) on a row: `⏰ Set reminder`, or `⏰ Reminder (HH:MM)` once one is set.
- Press the bell next to the task's name. It is there only when a reminder is set.
- In the add-task dialog (+), open `Advanced settings`, fill `Start time:` and tick `Set reminder:`, which appears after the time. This needs the setting `Show advanced settings in the task creation modal`. A new AI task has no such box.
- Settings: `Default reminder time (minutes)`, 5 at first, is how long before the start time a new reminder is.
- Write `reminder_time: "HH:MM"` into the task note. The open list redraws with the bell.

## Driving it with Playwright

Preconditions: seed a task for today and open the list on today. The bullets marked `Not covered yet` say what a new spec should see, read from the code.

- **The reminder at its time, for tasks still waiting.** Give four tasks the same `reminder_time` a minute or two ahead: one with a start time, one without, one finished before that, and a routine deleted from the list before that. Open the list again after finishing. Run `npm run test:e2e -- specs/today/reminders.spec.ts -g "only the tasks still waiting"`. Within about 5 seconds a dialog `Reminder` shows the task's name and `Starting soon (HH:MM)`, with the start time, not the reminder's, or `Starting soon` alone for a task with no start time. `Close` brings the dialog of the other waiting task. The finished and the deleted task get none, and no dialog comes again when the list opens again within that minute. The system notifications say the same.
- **A reminder that comes due while typing.** Start one of two tasks due together, then type in a note until 75 seconds after their time. Run `npm run test:e2e -- specs/today/reminders.spec.ts -g "came due while typing"`. No dialog shows while typing. Within about 15 seconds after the last key one dialog comes, for the task not started.
- **Finishing yesterday's row.** Leave a daily routine running since yesterday. Open today's list, go to the day before with the left arrow and finish the routine there. Run `npm run test:e2e -- specs/today/reminders.spec.ts -g "left running yesterday"`. With yesterday's list still open, today's dialog comes at its time, once. Today's row is still to do.
- **A copy made in the open list.** Choose `Duplicate task` on a row with a reminder, and leave the list open. Run `npm run test:e2e -- specs/today/reminders.spec.ts -g "a copy made in the open list"`. At the time two dialogs with the same text come one after the other, one for each row, and none comes again when the list opens again.
- **Not covered yet: set and change a reminder.** Choose `⏰ Set reminder`, fill `Reminder time:` and press `Save` (Enter does not save). The box starts at the start time minus the default minutes, or at the present time for a task with no start time. Then the notice `Reminder set for HH:MM` shows, the row has a bell with the tooltip `Reminder at HH:MM`, and the task note has `reminder_time`. Pressing the bell opens the same dialog with that time. When the note cannot be written, the dialog should stay with the typed time and say `Could not confirm the save.` Only `tests/views/taskchute-view/calendar-and-reminder.test.ts` checks this.
- **Not covered yet: set it while adding a task.** Give 10:00 as the start and tick `Set reminder:`. The new note has `scheduled_time: "10:00"` and `reminder_time: "09:55"`, and the row has a bell.
- **Not covered yet: clear it.** Press the bell, then `Clear`, which is there only for a set reminder. The notice `Reminder cleared` shows, and the bell and `reminder_time` are gone.
- **Not covered yet: the other ways out of the dialog.** `Open file` closes it and opens the task note. A click on the system notification `TaskChute Plus` opens the dialog again. A phone gets the dialog alone.
- **Not covered yet: a time already past.** Save a time more than a minute ago. The bell and the note change as usual, and no dialog comes that day.
- **Not covered yet: a task already started, without typing.** A running task still gets its dialog at the time. Only a reminder held back by typing looks whether the task was started.
- **Not covered yet: a copy with its own reminder.** Change the reminder of a duplicated row. The time goes to that copy in `TaskChute/Logs/<month>-state.json`, and the task note and the first row keep theirs. What stays after a change on two devices is in [Add and edit tasks](./tasks.md).

## Gotchas

- To see the dialog without a long wait, save the present minute early in that minute. A reminder more than 60 seconds late is dropped, for example after the computer slept. Typing in a note holds reminders back until 10 seconds after the last key, and one that came due meanwhile is kept, however long the typing goes on. Do not type in the editor while you wait.
- Reminders are read when the list loads on today, and a row copied in that list gets its own at once. A copy made after the time gets none, unless the list loads again within 60 seconds of the time. After a restart none comes until the list has been opened, and one set on another day's list waits for that day.
- `reminder_time` holds no date, so a routine reminds on every day it is due. A later change of the start time does not move it.
- Playwright cannot see the system notification. Put a recording stand-in for `Notification`, with the permission `granted`, in the page first. Without that permission the code opens the dialog twice.
