# Bots

A Bot looks after one or more projects. At its times it looks around by itself, asks what has to be decided and suggests tasks, and a person can also talk with it.

## Sub-features

- Make, rename, archive and delete a Bot. Edit its notes `SOUL.md` and `MEMORY.md`.
- Keep its schedules, each a note. Start one by hand, read what a run wrote, run a failed one again.
- Answer its questions, turn a suggestion into a task, and talk with it in tabs beside its projects.

## How to get to it (user POV)

- Pro is active and `Enable AI tasks` is on. Press the icon `Bot` at the top right of today's list or the tree. The number on it is how many questions wait. The ☰ menus do not have it, and there is no command.
- Without a Bot, press `Create a bot` in the middle. Later, use the ＋ (`Create a bot`) beside `Bot` on the left. `Rename`, `Archive` and `Delete` are in the ⋯ (`More`) on its row and beside its name.
- The right column has `Home` (`Waiting for you`, `Suggestions`, `Schedule`, `Last run`) and `Notes`. ⋯ on a schedule has `Run now`, `Pause` or `Resume`, `Read the last result`, `Edit`, `Open note` and `Delete`. The chat is in the middle: press `Talk to the bot`.
- `Run now` and the schedule need `Bots work on this computer` in the settings. Making the first Bot turns it on. A project on the left opens [its screen](./project-screen.md) here.

## Driving it with Playwright

Preconditions: each spec makes its project and its Bot on the screen, and turns AI on with the synthetic Claude CLI, whose answers are scripted. Notes of a Bot are in `TaskChute/AI/Bots/<name>/`.

- **Make a Bot and answer it.** Press `Bot`, `Create a bot`, pick a project, `Next`, `Create`. The spec writes the question's note itself. Press one of the answers. Run `npm run test:e2e -- specs/bots/look-after-bots.spec.ts -g "a Bot is made for a project"`. The Bot's name is on top, and `SOUL.md` and `bot.json` name the project. The question adds a 1 to the row, which goes away with the answer. Its note in `TaskChute/AI/Items` has `status: in_progress` and `answer: This week`.
- **Look after a Bot.** Make one for `All projects`, write in `Notes`, rename it, open a project, archive it, delete it. Run `npm run test:e2e -- specs/bots/look-after-bots.spec.ts -g "renamed, archived and deleted"`. `MEMORY.md` has the text and moves with the new name. The project shows its four columns. The archived row looks so, and the deleted one is gone with its `MEMORY.md`.
- **Keep schedules.** Press `Add a schedule`, save without `What to do`, fill it in, edit it, choose `Pause` and `Resume` in its ⋯, then delete `Patrol`. Run `npm run test:e2e -- specs/bots/keep-schedules.spec.ts -g "added, edited, turned off and deleted"`. An empty `What to do` and a taken name are refused. The row reads `Friday 17:00, 18:30`. The folder `schedules` has three notes at first and the right three at the end. Paused, the row says `Off` and its note `enabled: false`.
- **Read what it wrote.** Choose `Run now`, fold `Suggestions`, switch to `Notes` and back, press `Read` on the run, then choose `Read the last result` in the ⋯ of `Patrol`. Run `npm run test:e2e -- specs/bots/keep-schedules.spec.ts -g "is read from its run"`. The section stays folded, and both open the text in a tab.
- **It looks around at its time.** Partly by code: the spec sets the time of `Patrol` to ten minutes ago in the plugin. Then `Run now` and `Make it a task for today`. Run `npm run test:e2e -- specs/bots/bot-looks-around.spec.ts -g "by itself at its time"`. One question, one suggestion and one run show up. The AI has no tools, and its request to write is refused. The second run asks nothing twice, and only the last run shows. The suggestion leaves and is on today's list.
- **A run fails.** The AI crashes. Press `Run again`. Run `npm run test:e2e -- specs/bots/bot-looks-around.spec.ts -g "a run that failed says why"`. The run says `Stopped halfway`. The new one is done and no `Run again` is left.
- **An answer moves a task.** Press `Next week` on a question about a task, then the button in the notice. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "an answer is taken at once"`. The card says `Waiting for the bot` and leaves, and the run shows the Bot's reply. The task's `target_date` is the day the Bot named, then the old one again. [A routine is not moved](./routines.md).
- **The Bot leaves an answer out.** Open the second of two questions and the first again, then answer both, the second while the Bot works. It takes only the second. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "answers a Bot leaves out"`. One question is open at a time, and the next opens after an answer. One card stays, and the Bot's folder `runs` keeps three notes for the next three seconds.
- **Nothing is left of the AI's plan.** Partly by code: the spec sets the time of `Patrol` as above. The synthetic Claude CLI says in a chat that 0% is left. Run `npm run test:e2e -- specs/ai-pane/show-what-is-left.spec.ts -g "with nothing left, a job at its time"`. The run says `Did not run, nothing was left of the AI’s plan`, and the AI gets no message for it. Little left is in [Chat with an AI](./ai-chat.md).
- **Change the schedule in a chat.** Ask for it, press `Patrol`, then `Change to this` on the card. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "the schedule is changed in a chat"`. The card shows old and new times. The schedule changes only after the press, to `Every morning 9:00`, and the AI hears of it with the next message.
- **Allow a tool.** Ask for something in the chat and press `Allow`. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "uses its tools for what the user asks"`. Nothing is answered before the press. The reply comes after it.
- **Go on after the AI ended.** Partly by code: the spec stops the AI in the plugin. Write once more. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "the same Bot goes on"`. The reply comes in the same conversation, and the AI gets the notes about the schedule again.
- **Reload Obsidian.** Reload after a full reply, then in the middle of one. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "only a chat that still owed an answer"`. The first time the reply is there and nothing else. The second time a card has the one button `Continue`.
- **Tabs.** Open a second chat with `New chat`, go back, look at a project, close both, and pick one from `Past chats`. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "the chats with a Bot are tabs"`. A half-written message stays in its tab. Closing one at work asks first, and `Stop and close` stops its AI. The picked chat has its reply.
- **Another chat on the right.** The spec puts an empty chat in the right sidebar. Write in both. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "no agent starts before the user"`. No AI starts until `Talk to the bot` is pressed. Each chat gets its own message and reply.
- **Wide and narrow.** Press `Close the right column`, open it, drag its border, then make the window 800px wide. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "the rest is a drawer"`. Closed, its button shows 1 for the waiting question. The dragged border moves with the mouse. Narrow, the chat comes first and the column is a drawer with `Close`. No button is cut off.
- **Not covered yet: smaller buttons of the screen.** No spec presses `Dismiss`, `Undo` after archiving, `Back to the list`, `Open note` or `Leave it`, types in `Search projects`, closes the list, comes in from the tree, or leaves by the icons `Today` and `Tree`. None reads the number on the icon `Bot`. The goal filter is only set to the goal of the question, so nothing is seen to be hidden.
- **Not covered yet: when it does not run, and the other two schedules.** No spec turns `Bots work on this computer` off, presses `Use this computer`, uses up the ten runs, sees `Runs today 8 / 10` (hidden below eight), misses a time, uses `Run now` with nothing left (in the code it is tried all the same), or runs `Weekly planning` or `Nightly memory tidy-up`.
- **Not covered yet: the rest of the chat, and phones.** No spec presses `Continue`, adds or deletes a schedule from a chat, or opens a Bot's chat from the list on the right. A phone has the Bots without a chat.

## Gotchas

- The clock is real. A new Bot has `Patrol` on weekdays at 8, 12, 16 and 20:00 and `Weekly planning` on Mondays at 9:00. A test that runs over one of these gets an extra run, which breaks its counts.
- The chat and the right column are side by side only from 680px of room for both. The specs set the window to 1440px. In a narrow one, press `Open the right column` before looking for a card or a schedule.
- A question about the same task or project is not asked again for seven days after its answer. A Bot does one thing at a time, and runs started by an answer count toward the ten a day.
- The synthetic Claude CLI reads its answers when it starts. Write new ones before the next run or the next chat. An AI already open keeps the old ones.
