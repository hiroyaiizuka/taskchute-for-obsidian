# What a project tells its AI

A person writes standing instructions for a project once, and every AI task and chat of that project gets them at the start. What an AI learned in one task is kept in the project's memory and given to the next.

## Sub-features

- Write and change a project's AI instructions, from its card, its note or a chat.
- Send them, and the project's memory, ahead of an AI task's own prompt.
- Move an old instructions note into the project's AI folder.
- Add what a finished chat taught to the project's memory.

Both are kept in `TaskChute/AI/Projects/<project>/`: the instructions in `AGENTS.md`, the memory in `MEMORY.md`. The project note links to the first one with `ai_instructions`.

## How to get to it (user POV)

- Everywhere: a projects folder is set and Pro is active. Without Pro the dialog opens, but has no `AI instructions` field.
- On the [project board](./project-board.md), press ⋯ (`More`) on a card or right-click it, then choose `Edit`. A `Bases kanban` has no such cards, so use the command there. The [goal tree](./goal-tree.md) has the same `Edit` on a project.
- On the [project screen](./project-screen.md), press the pencil (`Edit`).
- With a project note or its `AGENTS.md` open, run the command `Edit project AI instructions`. The note's `More options` menu and a right-click in the file explorer have the same item.
- In a new [chat](./ai-chat.md) about a project that has none, press `Write` beside `No instructions yet`. This needs `Enable AI tasks` on.
- To see whether a task gets them, open `Edit AI task` on its row and unfold `Project AI instructions`.
- On the left of `Command center`, use `More` on a project and choose `Open rules` or `Open memory`. Both lead to `Rules & memory` on the [project screen](./project-screen.md). Use `Edit rules` to change the instructions or `Open note` to open either existing note. For a missing memory, use `Edit in note` when available.
- The memory grows when an AI task of the project stops or its chat closes. Click the notice to open `MEMORY.md`.

## Driving it with Playwright

Preconditions: each spec sets the projects folder and makes its project. All but the move of an old note stub an active license. The specs that send a prompt use the synthetic Claude CLI.

- **Write them on the board, then start a task.** Choose ⋯ and `Edit` on the card, write, press `Save`, then press ▶️ on the project's AI task. Run `npm run test:e2e -- specs/projects/write-project-instructions.spec.ts -g "open the first prompt of its AI tasks"`. The folder has `AGENTS.md` with the text, `CLAUDE.md` with `@AGENTS.md`, and `sources/`. The project note has the link and the card a mark. The dialog shows a later change of the file. The task's settings name the project. The prompt starts with `# Project instructions`, and the task's own request comes after the text.
- **Write them from the project note.** Partly by code: the spec asks the command itself whether it is offered, not the palette. Run the command, save, then open the dialog again from `More options`. Run `npm run test:e2e -- specs/projects/write-project-instructions.spec.ts -g "command and menu open its instructions"`. The dialog is `Edit "Site"` with the cursor in the instructions, and `AGENTS.md` has the text. The menu and the command on `AGENTS.md` show it again. A note outside the projects folder is not offered the command.
- **Write them from a chat.** Beside a project without instructions, open the list of chats, press the tab with the project's name and `New chat`. Press `Write`, then `Save`, and send a message. Run `npm run test:e2e -- specs/ai-pane/list-chats-by-project.spec.ts -g "says so in its new chat"`. `No instructions yet` gives way to an `AGENTS.md` button, and the first message carries the text.
- **Rename the project in the same dialog.** Change the name and the instructions, then press `Save`. Run `npm run test:e2e -- specs/projects/write-project-instructions.spec.ts -g "renames the project along"`. With a taken name a notice says so, the dialog stays open and no `AGENTS.md` is written. With a free one `AGENTS.md` is in a folder of the new name, and the dialog shows the text again.
- **They change elsewhere while the dialog is open.** The spec changes `AGENTS.md` on the disk, as a sync would. Run `npm run test:e2e -- specs/projects/keep-instructions-changed-elsewhere.spec.ts`. Edited instructions are not saved: a notice says `AGENTS.md was changed outside this dialog, so nothing was saved.`, and both texts stay. With only a new name typed, the name is saved and the change stays. The same goes for instructions that arrive where there were none. A file that cannot be read shows `Could not read the AI instructions.` and no field (skipped on Windows). After the project could not be renamed, partly by code, a second `Save` works.
- **Move an old instructions note.** Partly by code: the spec turns the plugin off and on without the settings screen. Run `npm run test:e2e -- specs/projects/write-project-instructions.spec.ts -g "an old instructions note moves"`. The text is in `AGENTS.md`, the project links to it, the old note is gone, and a notice says `Moved the AI instructions of 1 project(s)`.
- **Give the next task what was learned.** Press ▶️ on one AI task, wait for the reply, press the button again, then start a second task of the project. Run `npm run test:e2e -- specs/projects/project-memory.spec.ts`. The first prompt has no memory. After the stop a notice says `Added 1 line(s) to the memory of "Course site"`, and `MEMORY.md` has the line under `## Added by AI`. The second prompt has `# Project memory` with that line and one written by hand. A click on the notice opens `MEMORY.md`.
- **Not covered yet: the other ways to the dialog.** No spec presses the pencil of the project screen or the item in the file explorer, or right-clicks a card. The goal tree spec opens the dialog and closes it unsaved.
- **Not covered yet: the dialog's special cases.** No field without Pro, emptying the text, text found in a folder with the same name, and a move that fails.
- **Not covered yet: the project's goal changed elsewhere while the dialog is open.** In the code it follows the rule of `AGENTS.md`. If the goal or the instructions were changed both in the dialog and elsewhere, neither is saved. For the goal the notice says `This was changed elsewhere, so nothing was saved.` Unit tests look at the goal field alone, not at the dialog.
- **Not covered yet: more of the memory.** Closing a chat instead of stopping its task, a chat with nothing worth keeping, adding to a memory that has lines, and shortening a long one. Text over 4000 characters, which is cut in the prompt, has no spec either.

## Gotchas

- Stop the task only after the reply is there. Stopped in the middle of a reply, nothing is learned.
- Learning asks the same AI once more, so the synthetic Claude CLI counts one message between the two tasks. Its answer is scripted. The specs do not show that a real AI picks good lines.
- Only Claude Code and Codex add to the memory. Every AI is given it.
- With goals on, the task's goal path comes before the instructions, so the prompt does not start with `# Project instructions`.
- The rename spec waits for Obsidian's own `Update links` question and answers `Just once`.
