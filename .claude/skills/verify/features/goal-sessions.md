# Work on a goal or project with AI

A person opens a chat with an AI about one goal or project, to move it forward or to talk it through. The chat runs as a task of the day until it is stopped or closed, and can be gone on with later.

## Sub-features

- Choose `Advance` or `Brainstorm`, the AI, and the effort for this one start. Or make a goal or project with AI.
- Keep time: the chat is a task on today's list, linked to its goal or project.
- Go on with a past chat, also after Obsidian restarts.

## How to get to it (user POV)

- Everywhere: a computer, Pro, `Enable AI tasks`, `Enable goal feature` and a folder in `Goal files location`.
- In [the tree](./goal-tree.md): the `AI` ▾ button on a goal, project or task. Choose `Advance` or `Brainstorm`, then the AI. `Effort` is at the end of the list of AIs.
- On [the goals screen](./goals.md): `Brainstorm with AI` under the goal's details. On [the project board](./project-board.md): the robot on a card. Neither offers `Advance`.
- In [the list of chats](./ai-history.md), under `Goals`: the ＋ beside a goal's name, with the same two choices and the default AI.
- In the project's edit dialog: `Brainstorm with AI`, which saves first. Open the dialog with ⋯ and `Edit` on the board or in the tree, `Edit` on the [project screen](./project-screen.md), or `Edit project AI instructions` in the command palette or the project note's menu.
- `Create with AI` in the dialogs `Create goal` and `Create project`. It asks nothing more and starts the default AI.
- Go on: run the command `Open AI chats` and open the chat, or press the button of its finished row on today's list.

## Driving it with Playwright

Preconditions: each spec makes its goal and project notes, turns goals and AI on with a stubbed license, and puts the synthetic Claude CLI in place. What the AI proposes is in [another file](./ai-proposals.md).

- **Brainstorm on a goal.** Press `AI` on the row in the tree, then `Brainstorm` and `Claude Code`. Run `npm run test:e2e -- specs/goals/brainstorm-with-ai.spec.ts -g "starts a session in the goal tree"`. The tree stays in front and the chat `Brainstorm goal - <goal>` is in the right sidebar. The AI gets one message that names the goal note. The only note in `TaskChute/Tasks` has the chat's name.
- **Advance a goal.** Run `npm run test:e2e -- specs/goals/brainstorm-with-ai.spec.ts -g "starts a session with the goal path"`. The chat is `Advance goal - <goal>`. Its message opens with the parent goal and this goal, with their success lines. The row's right-click menu has no AI item.
- **Use the keyboard.** Open the menu and each list with Enter. Run `npm run test:e2e -- specs/goals/brainstorm-with-ai.spec.ts -g "from the keyboard alone"` and `npm run test:e2e -- specs/goals/brainstorm-with-ai.spec.ts -g "stays open when Enter comes again"`. The chat starts, also after two Enter presses at once, which the second test sends as page events.
- **Brainstorm from the goals screen.** Run `npm run test:e2e -- specs/goals/brainstorm-with-ai.spec.ts -g "beside the goal screen"`. The menu has no `Advance`. The goals screen stays, the chat is at its right, and no tree opens. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "sends the screen request"` too: where there is no room below, the menu opens above the button and does not cover it.
- **Pick another AI and effort.** Choose `Brainstorm`, the effort `Low`, then Antigravity. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "sends the goal request"` and `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "sends the project request"`. Only that AI starts, once, with its set model and low effort, and is asked to brainstorm the goal or project.
- **Start from the edit dialog.** Write instructions, open the menu, close it with Escape and with a click outside, then start. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "sends the editor request"`. The dialog and its text survive both. The message names the project and `AGENTS.md`.
- **Brainstorm on a task in the tree.** Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "sends the task request"` for an AI task and `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "sends the human request"` for a plain one. The AI gets the task's prompt and is told not to start the work yet. The picked AI and model are not written to the note.
- **It is a task of the day.** Start, then press ⏹ on its row. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "Brainstorm on a goal in the tree"`. The new note has today's date, `ai_task: true` and a link to the goal. Its row runs, then is done, and the run log in `TaskChute/AI/Logs` says `stopped`. The same spec has one such test for `Advance` on a goal, both choices on a project in the tree, the goals screen, a card of the board and the edit dialog. Leave `-g` out to run them all.
- **Create with AI.** Type a name and press `Create with AI`. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "Create with AI for a new goal"` and `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "Create with AI for a new project"`. The task runs and stops as above, linked to `Goal - <name>` or `Project - <name>`.
- **Close the chat.** Show tomorrow, go back to the list of chats, open `Goals`, and press `Stop and close` on the row and in the dialog. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "while TaskChute shows another day"`. The run is in the log as completed, and today's row is done.
- **Go on from the list of chats.** Stop the task, open the chat from `Open AI chats` and send a message. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "from the history runs the same task"`. The same task runs again in the same conversation, with no second note. After ⏹ there are two run logs.
- **Go on after a restart.** The window reloads in place of a restart. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "after Obsidian opened again"`. The row is still done after the reload, and a message makes it run again.
- **Go on with a chat that a restart cut off, a day later.** Partly by code: the spec moves the running timer to the day before in its file. Open the chat and press `Continue`, then close it from the list. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "left open when Obsidian closed"`. The chat is listed once. The timer of the day before goes on, with no second one, and the task is not logged as completed. After `Stop and close` the timer is gone and the task is logged.
- **Start while today's list is not loaded.** Reload with the tree in front of TaskChute's tab, start from the tree, then close the chat. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "waits unloaded behind it"`. No failure notice shows, the task runs and ends, and its row is done once TaskChute is opened.
- **Without Pro.** Press `AI` on a goal, then `Brainstorm with AI`. Run `npm run test:e2e -- specs/goals/brainstorm-with-ai.spec.ts -g "items open the Pro dialog"`. The dialog says that this needs TaskChute Plus Pro, and no chat starts.
- **Not covered yet: go on from the task's row.** No spec presses the button of a finished chat's row, or sees the notice when the conversation is not on this device. The specs above go through the list of chats.
- **Not covered yet: when AI cannot start.** AI tasks or goals off, an AI marked `Not detected`, a note changed while the menu is open, and the goals screen without Pro.
- **Not covered yet: the rest of the starts.** The edit dialog opened from anywhere but the board, `Advance` on a task, a `To do` project that goes to `In progress`, and the templates for goals and projects made with AI.

## Gotchas

- An AI in the menu is off until its program is found. Wait until its row is enabled before you click it.
- Let Obsidian index the seeded notes first. If the note changes while the menu is open, the pick is refused with `The selected note or AI changed. Choose again.`
- After a reload the specs' settings and license are gone. Set them again, and redraw a tree that was open.
- The test that begins `with the real Claude Code` is skipped unless `TASKCHUTE_E2E_REAL_CLAUDE=1`. It then uses the installed Claude Code, which finds no sign-in in the empty home folder of a test. See the last command in [AI tasks](./ai-tasks.md) for what else it needs.
