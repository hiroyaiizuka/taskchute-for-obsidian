# Add and edit tasks

A person puts a task on the day's list by name, then changes it from its row: copy it, delete it, set its start time, or link it to a project and a goal. The task is a note in `TaskChute/Tasks`, and what holds for one day only is in the month's state file.

## Sub-features

- Add a task, new or picked from past ones.
- Duplicate a task, and delete it for the day or for good.
- Pick or create the project and the goal of a task.
- Set the scheduled start time, register the task to a calendar, rename it.

## How to get to it (user POV)

- Run the command `Open TaskChute` and press + (`Add new task`). The [goal tree](./goal-tree.md) and the [project screen](./project-screen.md) have their own +.
- Press ⋯ (`Task settings`) on a row: `Duplicate task`, `Delete task`, `📁 Set project`, `🎯 Set goal` or `🎯 Change goal`, `🕐 Set start time`, `🗓️ Register calendar`.
- Right-click a row: `Start` or `Stop`, `Reset to not started`, `Duplicate task`, `Delete task`.
- On the row itself, press `Set project`, the project's name or 🎯. A list of 900px or less has no `Set project`, and shows a project without its name: press 📁 instead. Under 760px neither is there. Pressing the task's name opens its note, where it is renamed.
- Click an empty part of a row, then run `Duplicate selected task`, `Delete selected task` or `Reset selected task`.
- Settings: `Enable goal feature` for goals, `Show advanced settings in the task creation modal` for the start time, reminder and calendar in the dialog, the switch for calendar registration for `🗓️ Register calendar`.

## Driving it with Playwright

Preconditions: each spec makes its own notes and sets the project folder, goals and AI tasks it needs. No spec here needs a real AI.

- **Add a task.** Partly by code: the spec submits the dialog's form without pressing `Save`. Type a new name while another task runs. Run `npm run test:e2e -- specs/running-project.spec.ts -g "another task: today"`. The new row is on the list, and the other task still runs with its project.
- **Pick a past task on a phone or tablet.** Partly by code: the spec opens the list and fakes the keyboard's height. Type part of a name and tap the last suggestion. Run `npm run test:e2e -- specs/today/select-task-suggestion.spec.ts`. The list shows 15 names above the keyboard. The tapped one fills the name box and the list closes. Nothing is saved.
- **Delete a routine for today, then add it back.** Choose `Delete task`, confirm, then pick the same name in the add-task dialog and press `Save`. Run `npm run test:e2e -- specs/today/move-reset-and-rerun-task.spec.ts -g "a routine deleted for today"`. The row stays away after the list opens again, then comes back as one row, not two.
- **Duplicate a task and delete the original.** Make two copies from ⋯, then delete the first row. Run `npm run test:e2e -- specs/today/duplicate-and-delete-task.spec.ts -g "Duplicate a task and delete the original"`. Both copies stay after the list opens again and after Obsidian reloads. `TaskChute/Logs/<month>-state.json` lists them.
- **Another note takes the name meanwhile.** Partly by code: with `Confirm task deletion` open, the spec deletes the note and makes another one of the same name. Confirm. Run `npm run test:e2e -- specs/today/duplicate-and-delete-task.spec.ts -g "cannot remove a replacement note"`. A notice says `Could not confirm that this note belongs to the task. The original record was kept.` The new note is as it was, with either setting of Obsidian for deleted files.
- **Create a project from the task.** Type a name no project has and press Enter. Run `npm run test:e2e -- specs/today/create-project-from-task.spec.ts -g "creates the project and links it"`. The task note links the new project note (`status: todo`), the row shows its name, the picker marks it ✓ and the board has its card. With no project yet, run `npm run test:e2e -- specs/today/create-project-from-task.spec.ts -g "closing makes nothing"`. Esc makes no note, and choosing the typed name makes the first project.
- **Take the project off.** Press the project's name on a running row and choose `Remove project`. Run `npm run test:e2e -- specs/running-project.spec.ts -g "another task: unlinked"`. The name leaves the row, and the log entry has no project.
- **Give a task its own goal.** A task shows its project's goal until it picks one, and again after `Remove this task's own goal`. Run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "inherited by its tasks"`. The tooltip of 🎯 names the goal and the project it comes from, and `goal` in the task note is written, then removed.
- **Create a goal from the task.** Type a new name in the goal picker. Run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "creates a goal from the typed name"`. The goal note is made with `status: todo` and the task links it. The same name typed again is offered as a goal, not as a new one.
- **Open the goal picker elsewhere.** Press 🎯 on the row: run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "opens the same goal picker"`. The new goal is in the note and the task did not start. Use ⋯ on a phone: run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "in the phone layout"`. The goal is in the note.
- **Pick goal and project in the dialog of an AI task.** Partly by code: both specs submit the form without pressing `Save`. Run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "a new AI task picks its goal"`. The project box appears after the goal and offers only that goal's projects. The note holds the project alone. Then run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "changing the goal clears the project"`. The project box is empty and the note holds the goal alone.
- **Open the dialog from each list.** Press + in the AI list and in the human list. Run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "opens a new task as an AI task"`. `AI task` is selected from the AI list, `Human task` from the other.
- **Goals off.** Partly by code: the first spec turns goals off and redraws the list itself. Run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "no goal menu or mark shows"`. 🎯 and its menu item are gone, and the note keeps its goal. For the dialog run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "has no goal or project row"`. An AI task has neither box.
- **Not covered yet: the rest of the add-task dialog.** No spec tries a refused name, `Cancel`, `Create new copy`, `Restore` for a task deleted that day, project names after @, or `Advanced settings`.
- **Not covered yet: a copy changed on two devices.** Its slot, start time and reminder are kept with the copy in `TaskChute/Logs/<month>-state.json`. When both devices changed the same one, the later change should stay, by the clocks of the two devices. When only one of the two has a time of change, that one stays. When neither has, because an older version changed them, this device's value stays. `tests/services/day-state-conflict-resolver-orders.test.ts` checks how the two are put together, and `tests/task-sort/task-sort-slot-overrides.test.ts` a slot changed on both. No test was found that a start time or reminder changed on the screen gets its time of change. No test uses two real devices.
- **Not covered yet: the log of a deleted row.** Deleting a finished row should take its run out of the [log](./log.md) of the day it started, also when the row is of an earlier day. The runs of its copies and of other days stay. For copies, earlier days and rows without a linked task, only `tests/services/delete-original-keeps-copies.test.ts` checks this. For a finished linked pair of today, `Delete a finished routine` of [routines](./routines.md) checks the log too.
- **Not covered yet: the scheduled start time.** Specs write `scheduled_time` into the note instead of using `🕐 Set start time`.
- **Not covered yet: the calendar.** No spec opens `Register to Google Calendar` behind `🗓️ Register calendar`. In the code, `Open calendar` opens an address of Google Calendar in the browser, filled in. For a routine its `recur` has the weekdays the list goes by and `UNTIL` for the end date, and a weekly one begins on the first day the list has it, from the shown day on. With none left before the end date, or in a note with the old `routine_type: weekdays` or `weekends`, there is no `recur`. `Recurrence` in the dialog names the weekdays of a weekly routine, but neither the interval nor the end date. No spec ticks `Register to calendar:` in the add-task dialog either. It appears under `Advanced settings` once `Start time:` is filled, with calendar registration on, and opens the address at once on `Save`, without that dialog. Unit tests look at the address. What Google Calendar makes of it is not looked at. With another date set there, a one-time task moves too, and the list and the date above it follow only when the move was saved. Only `tests/views/taskchute-view/calendar-and-reminder.test.ts` checks this.
- **Not covered yet: the right-click menu, and deleting a single human task for good.** The closest spec right-clicks an AI task to delete it, see [AI tasks](./ai-tasks.md).
- **Not covered yet: the commands for the selected task.** `specs/app/load-plugin.spec.ts` only checks that they exist.
- **Not covered yet: linking a project that already exists, and a new name on the row after a rename.** The project specs create or remove. The rename in `specs/today/see-notes-changed-outside.spec.ts` is of a note with its own `title`, which the row shows instead of the file name.

## Gotchas

- Enter in the name box of the add-task dialog does not save. Press `Save`.
- `Open calendar` in `Register to Google Calendar`, and `Save` with `Register to calendar:` ticked, leave Obsidian for the browser. In a test, put a stand-in for `window.open` in the page first and read the address from it. The 🗓️ and the date over the list have the same name but only pick a day, so look for the button inside the dialog.
- A narrow pane hides the project's name, then the whole project. Widen the window to 1440 before you look for a project on a row.
- The start time on a row not started yet starts the task when you save it. On a computer its box has no save button: press Enter or click outside it. Only `🕐 Set start time` plans the task.
