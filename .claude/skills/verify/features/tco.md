# Work from outside with tco

`tco` is a separate command-line tool that writes task notes and the running timer into the vault's files, and asks the plugin for things with an `obsidian://taskchute` request; the person then sees the result in Obsidian. A result produced by writing files or sending a request never counts as proof that a button or dialog works.

## Sub-features

- A task note made, edited, renamed or removed outside shows on the open list.
- A timer started or stopped outside shows on the row and in the log.
- A request starts an AI task, stops its AI or its timer, closes AI tabs or tells the status. The answer is a file.
- The run ledger, a file outside the vault, tells other programs what each AI run of a task is doing.

## How to get to it (user POV)

- Run the command `Open TaskChute`, leave the list open, and change files in the task folder with another program.
- Open `obsidian://taskchute?vault=<vault>&op=<op>&requestId=<id>`. No button or command of the plugin sends it.
- `op` is `start-ai` (needs `taskId`), `stop-ai` (`taskId` or `runId`), `stop-timer` (`taskId` if more than one AI task runs, `runId` too for one run only), `stop-run-timer` (`taskId`, `runId`, `instanceId` and `timerStartedAt`, as `ai-status` gives them), `close-ai-tabs` (`taskId`, `runId`, or `scope` as `task` or `all`) or `ai-status` (`taskId` if wanted).
- Every request needs the desktop app, a Pro license and the setting `Enable AI tasks`. They act on AI tasks, not on human ones.
- Read the answer in `TaskChute/Logs/ai-requests/<requestId>.json`. An older vault has `Log` in place of `Logs`.
- Read the ledger in `~/.taskchute/runtime/<hash>.json`. It is kept while AI tasks are on, and starts once Obsidian has been closed and opened after the update.

## Driving it with Playwright

Preconditions: no spec runs the real `tco`. One writes files the way it does, one sends the same request, and one reads the ledger. The last two use the synthetic Claude CLI.

- **Add a task note.** Write a note for today into the folder while the list is open. Run `npm run test:e2e -- specs/today/see-notes-changed-outside.spec.ts -g "and is still there after reopening it"`. Its row appears, and is there after the list opens again.
- **Add a task note as a sync does.** Partly by code: the spec makes the note with Obsidian's own file call. Run `npm run test:e2e -- specs/today/see-notes-changed-outside.spec.ts -g "as a sync makes it"`. Its row appears.
- **Edit a task note.** Write a new `title` and `scheduled_time: "23:00"`. Run `npm run test:e2e -- specs/today/see-notes-changed-outside.spec.ts -g "name and time edited outside Obsidian"`. The row shows the new name and moves from no slot to 16:00-0:00.
- **Remove notes.** Delete one note from the disk. Run `npm run test:e2e -- specs/today/see-notes-changed-outside.spec.ts -g "a task note removed outside Obsidian leaves"`. Its row goes and the other task stays. For a whole folder run `npm run test:e2e -- specs/today/see-notes-changed-outside.spec.ts -g "a folder of task notes removed outside"`. Both of its rows go.
- **Rename a folder of notes.** Rename it on the disk. Run `npm run test:e2e -- specs/today/see-notes-changed-outside.spec.ts -g "a folder of task notes renamed outside"`. Each note has one row, under its new path.
- **Rename or delete inside Obsidian.** Partly by code: the spec calls Obsidian's own rename and delete, not its file list. Run `npm run test:e2e -- specs/today/see-notes-changed-outside.spec.ts -g "deleted in Obsidian takes its rows"`, `npm run test:e2e -- specs/today/see-notes-changed-outside.spec.ts -g "a folder of task notes renamed in Obsidian"` and `npm run test:e2e -- specs/today/see-notes-changed-outside.spec.ts -g "and renamed back shows its name"`. The rows go, move to the new path, and show each `title` written between two renames.
- **Start and stop an AI task by request.** Partly by code: the spec hands the request to Obsidian's handler in the page, not to the system. Run `npm run test:e2e -- specs/ai-pane/control-by-uri.spec.ts -g "with no TaskChute view open"`. With no list open, `start-ai` starts one run and its timer, and a second one answers `already_running`. `ai-status` lists both. `stop-ai` ends the run and leaves the timer in `running-task.json`, and `stop-timer` removes it. A human task answers `not_ai_task`. No list is left open.
- **Start with the list open, then close tabs.** Partly by code: the spec hands the requests over in the page, as above. Run `npm run test:e2e -- specs/ai-pane/control-by-uri.spec.ts -g "refuses a chat that goes on"`. The row turns to running. `close-ai-tabs` answers `run_active` for the running chat, and after `stop-ai` it is ok with nothing to close.
- **Stop one run and its timer.** Partly by code, as above. Run `npm run test:e2e -- specs/ai-pane/control-by-uri.spec.ts -g "stop-run-timer refuses a different start"`. A start time that is off by a millisecond answers `run_replaced` and stops nothing. With the right one the AI stops and the row is done.
- **Leave a later run alone.** Partly by code, as above. Run `npm run test:e2e -- specs/ai-pane/control-by-uri.spec.ts -g "stop-timer with the runId of an ended run"`. `stop-timer` with the first run's `runId` answers `run_replaced` while a second run of the note is at work. That one goes on until its own `runId` is given.
- **Read what a chat is doing.** Press ▶️ on an AI task, `Stop` in its chat, then stop the row. Run `npm run test:e2e -- specs/ai-pane/tell-other-programs-of-chats.spec.ts`. The ledger says `running` and `working`, then `idle`, then `stopped` with the log saved and no activity.
- **Send a bad request.** Partly by code: the spec hands them over in the page. Run `npm run test:e2e -- specs/ai-pane/control-by-uri.spec.ts -g "names no known op"`. The answer is `unknown_op`, or `invalid_params` for a `stop-ai` without a target. A `requestId` that is a path gets no answer file.
- **Ask without a license.** Partly by code: the spec hands the request over in the page. Run `npm run test:e2e -- specs/ai-pane/control-by-uri.spec.ts -g "that AI tasks need Pro"`. The answer in the older `TaskChute/Log` folder is `unlicensed`, and no run or timer starts.
- **Not covered yet: a human task started or stopped from outside.** No spec writes its timer or log entry and looks at the row or the log. The closest, `specs/ai-pane/stop-one-row-of-note.spec.ts`, adds an AI task's timer to `running-task.json` and sees it after going to that day.
- **Not covered yet: the log after `stop-timer`.** The specs check the answer, the timers and, for `stop-run-timer`, the row.
- **Not covered yet: the rest of the ledger.** No spec sees `waiting`, looks for names that must not be in it, opens the vault twice, or makes the file impossible to write.
- **Not covered yet: the rest of the requests.** No spec opens a real link through the system, closes a finished tab, names a run to `stop-ai`, or gets `ambiguous` with two AI tasks running. None sends one after Obsidian closed on a running AI task. In the code `close-ai-tabs` then leaves the timer on, and a timer of another day does not hold back `start-ai`. With one of today, `start-ai` answers `already_running` with `aiRunning: false`, which is there only when that AI is surely over on this device. A chat still open from an earlier day also makes it answer `already_running`, without `aiRunning`, and is not ended. Unit tests look at the last two.
- **Not covered yet: one note renamed on the disk.** Only a folder is. The rename of a single note is done in Obsidian.

## Gotchas

- In the code, the open list does not watch `running-task.json` or `<month>-tasks.json`. An outside start or stop shows only at the next redraw: a task note or the month's state file changes, the day is switched, or the list opens again. The [project screen](./project-screen.md) does watch them.
- The list redraws about half a second after the last note change, and within 3 seconds while changes keep coming. Poll the row.
- With files in both `Log` and `Logs` and none chosen yet, a request gets a notice and no answer file. `stop-ai` and `close-ai-tabs` are carried out all the same. Only `tests/features/ai-task/uri/ai-request-folder-names.test.ts` checks this.
- On macOS a new vault can miss the `TaskChute` folder. Call the helper `reindexVault` before writing notes, as the spec does.
- Do not open the link through the system in a test. It can reach the Obsidian a person is working in.
