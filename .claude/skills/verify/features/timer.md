# Time a task

A person starts and stops a task on today's list. The row shows its state, and the finished run is kept in the month's log.

## Sub-features

- Start, stop, and time a finished task again.
- Reset a task to not started.
- Keep one running row while the list is closed and opened.
- Time a task from another screen.
- Correct the start and stop times.

## How to get to it (user POV)

- Run the command `Open TaskChute`, then press ▶️ on a row. The same button stops it (⏹).
- Open the row's ⋯ menu and choose `Reset to not started`.
- Click the start time on a started or finished row to correct it.
- Move a card on the [project screen](./project-screen.md).

## Driving it with Playwright

Preconditions: each spec makes its own task for today.

- **Start, stop, reset and run again.** Press the row's button, press it again, reset it from ⋯, then time it once more. Run `npm run test:e2e -- specs/today/move-reset-and-rerun-task.spec.ts -g "leaves one entry in the log"`. The row goes idle, running, done, idle, running, done. `TaskChute/Logs/<month>-tasks.json` has one entry after the first run, none after the reset and one at the end.
- **Start while the list is being read again.** Partly by code: the spec reloads the list and presses the button on screen in the middle of it, at three different moments. Run `npm run test:e2e -- specs/today/move-reset-and-rerun-task.spec.ts -g "a start pressed during a reload"`. Each time there is one notice, one running row and one timer in `running-task.json`. After the stop the log has one entry, with the same ID.
- **Reset from a menu that was open during a reload.** Partly by code: the spec reloads the list while ⋯ is open. Run both rows of a linked pair, stop them, open ⋯ on the human row and choose `Reset to not started`. Run `npm run test:e2e -- specs/today/move-reset-and-rerun-task.spec.ts -g "reset from an open menu"`. The human row and the AI row are both idle.
- **Run a linked pair again after a reset.** Reset the human row of a finished pair, open the list again and press ▶️. Run `npm run test:e2e -- specs/today/move-reset-and-rerun-task.spec.ts -g "a linked human task started again"`. Both rows run, and the AI starts once.
- **Close the list while a task runs.** Start the task, then close and open the list twice. Run `npm run test:e2e -- specs/today/move-reset-and-rerun-task.spec.ts -g "stays one running row"`. One row is left each time, still running.
- **Finish one of several copies.** Duplicate a task twice and finish one copy. Run `npm run test:e2e -- specs/today/finish-copy-keeps-original.spec.ts`. Every row keeps its state after the list opens again and after Obsidian reloads.
- **Keep the project while running.** Partly by code: the spec submits the add-task dialog without pressing `Save`. Start a task of a project, add another task, comment and stop. Run `npm run test:e2e -- specs/running-project.spec.ts`. The project stays on the row and in the log, and the comment lands in that project's note.
- **Change it from another screen.** Partly by code: the spec calls the change that other screens make. Run `npm run test:e2e -- specs/today/run-task-from-another-screen.spec.ts`. The open list shows running, idle and done as the timer changes, and the log has the given times.
- **Check an idle row with a scheduled start.** Run `npm run test:e2e -- specs/today/align-task-rows.spec.ts`. With estimates on or off, the clock stays blank until you hover over the row. Click `--:--`, enter a start time and cancel. AI tasks follow the same display rule, covered by the row unit tests.
- **Not covered yet: correct the times on a row.** The idle-row check cancels the edit. It does not save a correction to a running or finished task.
- **Not covered yet: a start that fails, or a list that changed while it was read.** No spec moves or deletes the task during the reload, or presses ▶️ while the list takes longer than five seconds. A start that did not happen should leave an idle row, no timer and the notice `Failed to start task`. Only `tests/features/ai-task/start-current-row.test.ts` checks this.

## Gotchas

- The row changes before the log is written. Poll the log file instead of reading it once.
- A note without a `taskId` gets one when its timer starts, so the note changes a moment after ▶️.
- The button of a finished row (☑️) starts a new copy of the task. It does not go on with the old run. On an AI task it can refuse, see [AI tasks](./ai-tasks.md).
- `running-project.spec.ts` uses Japanese screens and an older vault whose log folder is `TaskChute/Log`.
