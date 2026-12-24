# AI tasks

A person hands a task on today's list to an AI. Starting the row starts its timer and a chat with the prompt from the note, and stopping the row ends both.

## Sub-features

- Make an AI task, switch a human task to AI and back, edit its settings.
- Start it by hand, or at its start time. Send the goals above it at the head of the first prompt.
- Link a human task to an AI routine, so that both start and stop together. Delete one of the two.
- Allow a working folder, or skip permissions, on this device.

## How to get to it (user POV)

- Everywhere: the desktop app, an active Pro license, and `Enable AI tasks` on in the settings. `Allow skip permissions on this device` and [which AI and model](./ai-setup.md) are there too. Without Pro, `AI task` in the dialog [offers Pro](./license.md).
- Press + (`Add new task`) on today's list and choose `AI task`. While the list shows `AI` (of `Human`, `AI`, `Mixed`), the dialog starts with `AI task`.
- Press ⋯ (`Task settings`) on a row and choose `Change task type`. It is grey while the task runs.
- Press 🤖 (`Edit AI task`) on the row for `Start time:`, `Prompt (optional)` and `Goal path`. `Execution mode:` and `📁 Working directory:` are under `Advanced settings`.
- Press ▶️ on the row, or right-click it and choose `Start`. An [action](./actions.md) or [tco](./tco.md) can start it too.
- To link: make the AI task a [routine](./routines.md). Its routine dialog then has `Obsidian integration`, with `Link with Obsidian`, `Matching task name` and `Match type`.
- To delete: `Delete task` in ⋯ or by right-click, or the command `Delete selected task`.

## Driving it with Playwright

Preconditions: each spec writes the synthetic Claude CLI into the throwaway home folder and turns AI on with a stubbed license. Unless a line says otherwise, the spec writes the task notes itself. Specs that save the dialog submit its form without pressing `Save`.

- **Switch to AI and back.** Partly by code: the spec submits the form. Choose `Change task type` in ⋯, pick `AI task`, write a prompt, save, then pick `Human task` the same way. Run `npm run test:e2e -- specs/today/switch-task-to-ai.spec.ts`. The note gets `ai_task: true` and the row gets 🤖, and both go away again. The prompt and the person's own text stay in the note. The task does not start.
- **Execution mode in the dialog.** Partly by code: the specs submit the form. Make a task with `AI task`. Run `npm run test:e2e -- specs/ai-pane/start-in-auto-mode.spec.ts -g "a new AI task starts in auto mode"`. `Execution mode:` offers `Manual`, `Auto mode` and `Skip permissions`, with `Auto mode` chosen, and the note's `ai_task_args` holds `--permission-mode` and `auto`. For an older task without `ai_task_args`, press 🤖, save, then press ▶️. Run `npm run test:e2e -- specs/ai-pane/start-in-auto-mode.spec.ts -g "an existing AI task without execution-mode"`. The mode is `Not set (as in the settings of Claude Code)`, the note's properties stay the same, and the chat starts without the plugin choosing a mode.
- **Make and run one with Cursor.** Partly by code: the spec submits the form. Pick Cursor in the dialog, save, press ▶️. Run `npm run test:e2e -- specs/ai-pane/run-cursor-agent.spec.ts`. The dialog says that Cursor asks for permission in the chat. The note has `ai_task_host: cursor`. The stand-in for Cursor gets the prompt, and its reply is in the chat.
- **Start at the start time.** Partly by code: the spec sends the window's focus event instead of waiting for the next check. Run `npm run test:e2e -- specs/ai-pane/start-at-scheduled-time.spec.ts`. The task that is due runs, the one for later stays idle. When TaskChute is opened at the moment a due task starts, one list stays open with the task running.
- **Allow the working folder.** Press ▶️ on a task whose `ai_task_cwd` is outside the vault. Run `npm run test:e2e -- specs/ai-pane/approve-working-folder.spec.ts`. The dialog names the task and the folder. `Cancel` starts nothing. `Allow this folder` starts the AI in that folder, and a second task there starts without a question.
- **Ask before skipping permissions.** Press ▶️ on three tasks whose notes ask for it, and for an argument the settings do not have. Run `npm run test:e2e -- specs/ai-pane/pass-note-arguments.spec.ts`. `Run in auto mode this time` starts the first in auto mode. `Allow on this device` starts the second with permissions skipped, and the third is not asked about. The other argument never reaches the AI, and a notice names it. The answer is kept on this device, not in the synced settings.
- **Run a linked pair.** Press the button of the human row, or of the AI row. Run `npm run test:e2e -- specs/ai-pane/link-ai-and-human-task.spec.ts`. Both rows run, with both timers in `TaskChute/Logs/running-task.json`. Stopping the human row, or `Stop and close` on the chat in the list, makes both done and logged. The run's note in `TaskChute/AI/Logs` says `stopped`. With no stop, both still run 2 seconds later. For `Reset to not started` on the finished human row, run `npm run test:e2e -- specs/today/move-reset-and-rerun-task.spec.ts -g "a linked human task started again"`. Both rows go idle, and both run again after ▶️.
- **Stop one of two rows of a note.** Partly by code: the spec writes a timer from yesterday into `running-task.json` while today's AI runs. Stop yesterday's row, then today's. Run `npm run test:e2e -- specs/ai-pane/stop-one-row-of-note.spec.ts`. The first stop leaves the AI and today's row running. The second ends both.
- **Delete the linked AI task, keep the human one.** Choose `Delete task` and leave `Also delete the linked "Write report"` unchecked. Run `npm run test:e2e -- specs/ai-pane/delete-ai-of-linked-task.spec.ts -g "the AI task at work stops the AI"`. The AI stops, and the human row runs on until the person finishes it. The same spec does it before the start, by right-click, and after the end: the human note and record stay.
- **Delete both.** Check that box. Run `npm run test:e2e -- specs/ai-pane/delete-ai-of-linked-task.spec.ts -g "by right click takes both"`. Both rows, both timers and the human note are gone, and the AI has stopped. When the human task is a routine too, the box starts checked: run `npm run test:e2e -- specs/ai-pane/delete-ai-of-linked-task.spec.ts -g "the AI task at work takes the human row"`. Both rows of today are gone and both notes stay. With the box cleared, run `npm run test:e2e -- specs/ai-pane/delete-ai-of-linked-task.spec.ts -g "unchecking a human routine"`. The human row stays.
- **Delete a copy.** Choose `Duplicate task` on one side of a running or finished pair, then delete the copy. Run `npm run test:e2e -- specs/ai-pane/delete-copy-of-linked-task.spec.ts`. The rows, records, timers, AI and human note are as before the copy, also after the list opens again.
- **Start with the goal path.** Press 🤖, unfold `Goal path`, close, press ▶️. Run `npm run test:e2e -- specs/ai-pane/start-with-goal-path.spec.ts -g "with an inherited goal starts"`. The field shows the goals as a tree. The first message begins with `# Goal path` and has both goals before the task's own prompt. After the stop, the run's note lists the goal notes. With a [recipe](./recipes.md) as well, run `npm run test:e2e -- specs/real-ai/carry-goal-to-claude-code.spec.ts -g "the contract carries the goal"`. The message holds the recipe's contract, with the goal's success line in its objective.
- **Pick the goal while making the task.** Partly by code: the spec submits the form. Type part of a goal's name in the dialog and pick it. Run `npm run test:e2e -- specs/ai-pane/start-with-goal-path.spec.ts -g "a goal chosen in the add-task dialog"`. The first message of the new task begins with the goal path too.
- **Real Claude Code, skipped by default.** These run only with `TASKCHUTE_E2E_REAL_CLAUDE=1`, an account, and Claude Code at `~/.local/bin/claude`. Run `npm run test:e2e -- specs/ai-pane/start-with-goal-path.spec.ts -g "the real Claude Code can say"`. The answer has the top goal's purpose. Run `npm run test:e2e -- specs/real-ai/carry-goal-to-claude-code.spec.ts -g "without a recipe"`. The answer speaks of the success line. A twin test does it with a recipe.
- **Not covered yet: the rest of a linked pair.** The specs write the link (`obsidian_sync`) into the note with an exact match, so its fields and `Partial match` are unproven. The docs pictures open them but save nothing. No spec deletes the human side (in the code, the box for the AI row starts checked), moves a pair to another day, or renames a running one.
- **Not covered yet: the other fields of the dialog.** No spec sets `Start time:` or `📁 Working directory:`, picks `Manual` or `Skip permissions`, or presses `Change to auto mode`. The switch in the settings is not pressed.
- **Not covered yet: other starts by time.** An AI routine, a task whose folder is not allowed (it should not start, with a notice), and one that asks to skip permissions (it should run in auto mode, with a notice).

## Gotchas

- An AI that has finished its answer does not finish the task, and `Stop` in [the chat](./ai-chat.md) ends only the reply. Stop the row to end both.
- Start times are checked every minute and when the window gets focus. A linked AI routine never starts by its own time, and a task switched to AI does not start by time that day. The second test of `start-at-scheduled-time.spec.ts` skips itself from 23:50.
- The link needs an AI task that is a routine and is turned on. The human task is found by its name on the shown day.
