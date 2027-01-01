# Past and listed chats

A person finds every chat with an AI in one list, those going on and the past ones, by what they are about. A past chat opens to be read, and goes on once a message is sent.

## Sub-features

- See the chats of the screen beside the list, or all of them under `Goals`, `Projects`, `Tasks` and `Sessions`.
- Start a chat about a goal, in a project or in none.
- See what Claude Code, Codex, Cursor and Antigravity did in the vault's folder, also outside Obsidian.
- Search, archive, take out of the archive, stop and close.
- Read a past chat and go on with it.

## How to get to it (user POV)

- Everywhere: on a computer, with Pro active and `Enable AI tasks` on in the settings.
- Run the command `Open AI chats`. The list opens in the right sidebar on `All`. Without AI there is only the notice `Turn on AI tasks to chat with an AI.`
- The tab `AI chats` then stays in the right sidebar. After a restart it opens on [the chat that was open last](./ai-chat.md). In a narrow pane, press `Back to the list` in an open chat. In a wide one the list is on the right of the chat, or behind `Open the list` if you closed it.
- Press `Talk` at the top of the [project screen](./project-screen.md). It opens a new chat of that project.
- Over the list: `New chat`, `Search`, `Archive` and two tabs. The first has the name of the screen beside the list, such as `Today's tasks` or `📁 <project>`, and the second is `All`. There are no tabs without a TaskChute screen, or beside a Bot in the `Command center`.
- Under the first tab, `New chat` starts one in the project of that screen, if it shows one.
- Under `All`, `New chat` starts one in no project. The ＋ (`New chat`) beside `Projects` asks for a project, the ＋ beside a project's name starts one there, and the ＋ beside a goal's name asks for `Brainstorm` or `Advance`.
- The ⋯ (`More`) beside a project's name has `View details`, and with Pro `Open rules` and `Open memory`. They open in the [Command center](./bots.md) of the same window.
- Projects under `All` stand in the order of the Command center, the pinned ones first. Drag a project's name, or press Alt+↑ or Alt+↓ on it, to change the order in both.
- On a row: click it to open the chat. A chat going on has `Stop and close`, a past one `Archive` or `Take out of the archive`.
- A task card on the project screen opens the chats of its task. Past chats with a Bot are also on [its own screen](./bots.md).

## Driving it with Playwright

Preconditions: each spec has a home folder of its own, puts the synthetic Claude CLI there and turns AI on with a stubbed license. `resume-past-session.spec.ts` writes the session files of the agents into that folder. What is said inside a chat is in [Chat with an AI](./ai-chat.md).

- **List chats by screen and by project.** Partly by code: the spec renames the project's note through Obsidian, not in the file list. Start a chat beside a project, run an AI task of another project, switch between the screen's tab and `All`, fold a project, then rename the other. Run `npm run test:e2e -- specs/ai-pane/list-chats-by-project.spec.ts -g "is listed beside it and under it"`. The screen's tab shows only the chat of the project, then only that of today's task. `All` shows both under their projects. The folded project hides its chat, and the renamed one keeps its chat under the new name.
- **Close a chat, read it again, find it.** Press `Stop and close` on the row and in the dialog, click the past row, go back, press `Search` and type. Run `npm run test:e2e -- specs/ai-pane/list-chats-by-project.spec.ts -g "is listed beside it and under it"`, the same test. The chat is a past one in the same project and says it was started `today`. A word the person wrote finds it. A word of the project's instructions gives `No chats match.`
- **Start a chat from the project screen.** Press `Talk`, type, press it again, send, press it once more. Run `npm run test:e2e -- specs/ai-pane/list-chats-by-project.spec.ts -g "is started from its screen"`. The chat is named `Course site › Claude` with the cursor in its box. The second press keeps the text. After the first message the chat is named by it, and `Talk` opens a new one.
- **Start a chat from the list.** Press the ＋ beside `Projects` and choose a project. Then press `New chat` over the list, and last the ＋ and `Create a new project`. Run `npm run test:e2e -- specs/ai-pane/list-chats-by-project.spec.ts -g "in a project or in none"`. A chat nothing was sent in is not listed, and its text moves into the next new one. The chat of no project is under `Sessions`. While it waits for an answer it has `Needs you`, and `All` counts it (1) while `Today's tasks` is open. The new project's chat opens with its name.
- **Start a chat from a goal's name.** Brainstorm on a goal from the tree, open the list and `All`, then press the ＋ beside the goal and choose `Advance`. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "is listed under its goal"`. The chat is under `🎯 <goal>` and nowhere else. After the ＋ there are two.
- **See, search and archive the sessions of every agent.** Run `npm run test:e2e -- specs/ai-pane/resume-past-session.spec.ts -g "archives and restores"`. Two sessions of Claude Code, one of Codex and one of Cursor are listed, newest first. One that ran in another folder is not. Words of the first message, or from the middle of a conversation, find a session. The row shows the words found in the middle. `Archive` on a row takes it off the list. `Archive` over the list shows it, and `Take out of the archive` brings it back.
- **Read a past chat and go on.** Open the Claude Code chat whose file lacks message IDs, then send a message. Run `npm run test:e2e -- specs/ai-pane/resume-past-session.spec.ts -g "a past chat opens to be read"`. The synthetic CLI supplies `Pack, then clean.` The plugin lists no task run yet. The new reply comes under the old one. The spec reads from the plugin that the run is in the same folder and has no task. The list has the chat once.
- **Read two chats before starting the AI.** Open two past Claude Code chats in turn, reopen the first and send `Book the van`. Run `npm run test:e2e -- specs/ai-pane/resume-past-session.spec.ts -g "a past chat is read without its AI"`. Each question and reply comes from Claude Code's own file, with no working indicator or AI start. Sending starts the AI once. It gets only the new message and `Booked.` follows the old reply.
- **Order by the last thing said.** Run `npm run test:e2e -- specs/ai-pane/resume-past-session.spec.ts -g "last talked in days ago stays below"`. A session whose file changed minutes ago, but which was last talked in three days ago, is at the bottom with that time. All three are under `Past week`.
- **Not covered yet: reading and continuing with other agents.** Codex can also show a chat from its file. Cursor and Antigravity start their AI to read it unless the same version is still in memory. The specs only list Codex and Cursor sessions. None lists Antigravity.
- **Not covered yet: `Past 2 weeks` and `Older`, and more than 50 chats under `Sessions`.** The specs use the `New chat` over the list, the ＋ beside `Projects` and the ＋ beside a goal. The ＋ beside a project is in [Chat with an AI](./ai-chat.md).
- **Not covered yet: the ⋯ of a project, and the order of the projects.** No spec presses the ⋯ here, drags a name or uses the keys. A pinned project should not move below one that is not, and nothing moves while searching. The order is kept on this device only. Only `tests/project-screen/project-tabs-and-menu.test.ts` and `tests/project-screen/project-order.test.ts` check this.
- **Not covered yet: a row for text that was not sent.** What it should show is in [Chat with an AI](./ai-chat.md).
- **Not covered yet: Threads in the project conversation.** See the drawer, group and focus checks in [Project screen](./project-screen.md).
- **Not covered yet: what stays after Obsidian reloads.** No spec looks at the archive or at folded projects after a reload.
- **Not covered yet: when something is missing.** No spec opens a chat whose file or folder is gone, runs the command without AI, or presses `Cancel` in the dialog of `Stop and close`.
- **Not covered yet: the heading `Tasks`.** No spec looks under `All` for the chat of a task without a project or goal.
- **Not covered yet: the screen's tab beside the goals, the goal tree, the project board and a past day.** The specs stay on the project screen and today's list.

## Gotchas

- The command's id is `open-session-history`, but the palette says `Open AI chats`.
- Below 640 pixels of the pane's own width an open chat hides the list. Go back first, or no row is visible. In a wider pane a closed list has no visible row either.
- A chat going on has `data-run` on its row, a past one `data-session`. After `Stop and close` the past row comes once the session files were read again: give it 20 seconds.
- Under `All` the buttons of a row are seen only on hover, and its words only while searching. The screen's tab always shows the last words.
- There is no button to reload. The list reads the agents' files again when it is shown and when Obsidian's window gets the focus.
- A chat stands once under `All`, below the first that fits of project, goal and task, so a goal's task with a project is under the project.
- The order test uses Japanese screens. The titles of the other session files are Japanese too, on English screens.
- A chat of a task or goal runs that task again when it goes on. That is in [Work on a goal or project with AI](./goal-sessions.md). Instructions written from a new chat are in [What a project tells its AI](./project-instructions.md).
