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

Preconditions: no spec drives reminders. The bullets say what a new spec should see, read from the code. Seed a task for today and open the list on today.

- **Not covered yet: set and change a reminder.** Choose `⏰ Set reminder`, fill `Reminder time:` and press `Save` (Enter does not save). The box starts at the start time minus the default minutes, or at the present time for a task with no start time. Then the notice `Reminder set for HH:MM` shows, the row has a bell with the tooltip `Reminder at HH:MM`, and the task note has `reminder_time`. Pressing the bell opens the same dialog with that time.
- **Not covered yet: set it while adding a task.** Give 10:00 as the start and tick `Set reminder:`. The new note has `scheduled_time: "10:00"` and `reminder_time: "09:55"`, and the row has a bell.
- **Not covered yet: clear it.** Press the bell, then `Clear`, which is there only for a set reminder. The notice `Reminder cleared` shows, and the bell and `reminder_time` are gone.
- **Not covered yet: the reminder at its time.** Within about 5 seconds a dialog `Reminder` shows the task's name and `Starting soon (HH:MM)`, with the start time, not the reminder's. `Close` closes it, `Open file` opens the task note too. The desktop also gets a system notification `TaskChute Plus`, and a click on it opens the dialog again. A phone gets the dialog alone. Two reminders due together show one dialog after the other.
- **Not covered yet: a time already past.** Save a time more than a minute ago. The bell and the note change as usual, and no dialog comes that day.
- **Not covered yet: a task already started or finished.** A running task still gets its dialog. A task finished before its time should get none, and its bell and note stay. Also open the list again after finishing: the code then schedules the reminder again.
- **Not covered yet: a copy with its own reminder.** Change the reminder of a duplicated row. The time goes to that copy in `TaskChute/Logs/<month>-state.json`, and the task note and the first row keep theirs.

## Gotchas

- To see the dialog without a long wait, save the present minute early in that minute. A reminder more than 60 seconds late is dropped. Typing in a note holds reminders back until 10 seconds after the last key. Do not type in the editor while you wait.
- Reminders are read when the list loads on today. After a restart none comes until the list has been opened, and one set on another day's list waits for that day.
- `reminder_time` holds no date, so a routine reminds on every day it is due. A later change of the start time does not move it.
- Playwright cannot see the system notification. Put a recording stand-in for `Notification`, with the permission `granted`, in the page first. Without that permission the code opens the dialog twice.
