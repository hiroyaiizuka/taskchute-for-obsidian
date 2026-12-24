# Past and listed chats

A person finds every chat with an AI in one list, those going on and the past ones, under their projects. A past chat opens to be read, and goes on once a message is sent.

## Sub-features

- See the chats of the screen beside the list, or all of them by project.
- Start a chat in a project or in none.
- See what Claude Code, Codex, Cursor and Antigravity did in the vault's folder, also outside Obsidian.
- Search, archive, take out of the archive, stop and close.
- Read a past chat and go on with it.

## How to get to it (user POV)

- Everywhere: on a computer, with Pro active and `Enable AI tasks` on in the settings.
- Run the command `Open AI chats`. The list opens in the right sidebar on `All`. Without AI there is only the notice `Turn on AI tasks to chat with an AI.`
- Once opened, the list stays in the right sidebar as the tab `AI chats`. In a narrow pane, press `Back to the list` in an open chat.
- Press `Talk` at the top of the [project screen](./project-screen.md). It opens a new chat of that project.
- Over the list: `New chat`, `Reload`, `Archived`, the tabs `This screen` and `All`, and `Search chats`. Under `All`, the ＋ (`New chat`) beside `Projects` asks for a project, and the ＋ beside a project's name starts one there.
- On a row: click it to open the chat. A chat going on has `Stop and close`, a past one `Archive` or `Take out of the archive`.
- A task card on the project screen opens the chats of its task. Past chats with a Bot are also on [its own screen](./bots.md).

## Driving it with Playwright

Preconditions: each spec has a home folder of its own, puts the synthetic Claude CLI there and turns AI on with a stubbed license. `resume-past-session.spec.ts` writes the session files of the agents into that folder. What is said inside a chat is in [Chat with an AI](./ai-chat.md).

- **List chats by screen and by project.** Partly by code: the spec renames the project's note through Obsidian, not in the file list. Start a chat beside a project, run an AI task of another project, switch between `This screen` and `All`, fold a project, then rename the other. Run `npm run test:e2e -- specs/ai-pane/list-chats-by-project.spec.ts -g "is listed beside it and under it"`. `This screen` shows only the chat of the project, then only that of today's task. `All` shows both under their projects. The folded project hides its chat, and the renamed one keeps its chat under the new name.
- **Close a chat, read it again, find it.** Press `Stop and close` on the row and in the dialog, click the past row, go back and search. Run `npm run test:e2e -- specs/ai-pane/list-chats-by-project.spec.ts -g "is listed beside it and under it"`, the same test. The chat is a past one in the same project and says it was started `today`. A word the person wrote finds it. A word of the project's instructions gives `No chats match.`
- **Start a chat from the project screen.** Press `Talk`, type, press it again, send, press it once more. Run `npm run test:e2e -- specs/ai-pane/list-chats-by-project.spec.ts -g "is started from its screen"`. The chat is named `Course site › Claude` with the cursor in its box. The second press keeps the text. After the first message the chat is named by it, and `Talk` opens a new one.
- **Start a chat from the list.** Press the ＋ beside `Projects` and choose a project, `No project`, then `Create a new project`. Run `npm run test:e2e -- specs/ai-pane/list-chats-by-project.spec.ts -g "in a project or in none"`. A chat nothing was sent in is not listed, and its text moves into the next new one. A chat that waits for an answer has `Needs you`, and `All` counts it (1) while `This screen` is open. The new project's chat opens with its name.
- **See, search and archive the sessions of every agent.** Run `npm run test:e2e -- specs/ai-pane/resume-past-session.spec.ts -g "archives and restores"`. Two sessions of Claude Code, one of Codex and one of Cursor are listed, newest first. One that ran in another folder is not. Words of the first message, or from the middle of a conversation, find a session. The row shows the words found in the middle. `Archive` moves a row to `Archived`, and `Take out of the archive` brings it back.
- **Read a past chat and go on.** Click a row, then send a message. Run `npm run test:e2e -- specs/ai-pane/resume-past-session.spec.ts -g "a past chat opens to be read"`. The old reply shows, and nothing runs yet. The new reply comes under the old one. The spec reads from the plugin that the run is in the same folder and has no task. The list has the chat once.
- **Order by the last thing said.** Run `npm run test:e2e -- specs/ai-pane/resume-past-session.spec.ts -g "last talked in days ago stays below"`. A session whose file changed minutes ago, but which was last talked in three days ago, is at the bottom with that time.
- **Not covered yet: go on with a past chat of another agent.** The specs only list the sessions of Codex and Cursor, and open one of Claude Code. No spec lists one of Antigravity.
- **Not covered yet: the ＋ beside a project's name, `Reload`, and a list of more than 50 chats without a project.** The specs use the `New chat` over the list and the ＋ beside `Projects`.
- **Not covered yet: what stays after Obsidian reloads.** No spec looks at the archive or at folded projects after a reload.
- **Not covered yet: when something is missing.** No spec opens a chat whose file or folder is gone, runs the command without AI, or presses `Cancel` in the dialog of `Stop and close`.
- **Not covered yet: `This screen` beside the goals, the goal tree and the project board.** The specs stay on the project screen and today's list.

## Gotchas

- The command's id is `open-session-history`, but the palette says `Open AI chats`.
- Below 640 pixels of the pane's own width an open chat hides the list. Go back first, or no row is visible.
- A chat going on has `data-run` on its row, a past one `data-session`. After `Stop and close` the past row comes once the session files were read again: give it 20 seconds.
- Under `All` the buttons of a row are seen only on hover, and its words only while searching. `This screen` always shows the last words.
- The order test uses Japanese screens. The titles of the other session files are Japanese too, on English screens.
- A chat of a task or goal runs that task again when it goes on. That is in [Work on a goal or project with AI](./goal-sessions.md). Instructions written from a new chat are in [What a project tells its AI](./project-instructions.md).
