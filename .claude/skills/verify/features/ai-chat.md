# Chat with an AI

A person talks with an AI in a pane in the right sidebar, with or without a task behind it. The task of a chat runs until the person stops it or closes the chat, whatever the AI does meanwhile. One exception: a chat left open since an earlier day ends when [today's AI of that task](./ai-tasks.md) starts.

## Sub-features

- Write and send, let a message wait, take it back, stop a reply and go on.
- Name files and folders with `@`. Pick the AI's commands and settings with `/`.
- Answer when the AI asks for permission. Go on after its process ended, or after Obsidian reloads.
- See what the AI made, below its reply and in the project, and that little is left of the AI's plan.

## How to get to it (user POV)

- Everywhere: Pro is active and `Enable AI tasks` is on in the settings. Without AI, the command only shows `Turn on AI tasks to chat with an AI.`
- Press ▶️ on an [AI task](./ai-tasks.md) of today's list. Its chat opens with the prompt as the first message.
- Run the command `Open AI chats`, then press `New chat` over the list, or the ＋ (`New chat`) beside `Projects` or a project. A row opens [a listed or past chat](./ai-history.md). The ＋ (`New chat or terminal`) in the row of tabs over an open chat has one item per AI.
- Every open chat is a tab in that row. The × ends the chat's AI and stops its task. While the AI is running it asks first, with `Stop and close`. `Back to the list` ends nothing. [Terminals](./terminal.md) are tabs there too.
- Press `Talk` on the [project screen](./project-screen.md), or the line with the AI's name and time in the dialog of a task card there.
- [Work on a goal or project with AI](./goal-sessions.md) opens the same pane. [Bots](./bots.md) have chats on their own screen.

## Driving it with Playwright

Preconditions: each spec puts the synthetic Claude CLI in place and turns AI on with a stubbed license. Most make an AI task for today. The answers are scripted. Signing in and installing from the chat are in [Choose and set up the AI](./ai-setup.md).

- **Talk, and stop a reply.** Press ▶️, send a message, send a second one while the AI works, press `Stop`, then `Send now`. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "opens a chat that is talked in"`. The right sidebar shows the task's name, the prompt, the reply and `Read notes.md`. The second message waits, does not go out after the stop, and is answered after `Send now`. The row still runs after the stop.
- **Stop the task, then go on.** Press the row's button, then write once more in the chat. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "opens a chat that is talked in"`, the same test. The row is done and the run's note in `TaskChute/AI/Logs` says `stopped`. The new message makes the row run again, in the same conversation and folder.
- **Send a waiting message into a reply.** Press `Send now` beside it while the AI works. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "reaches the AI while it works"`. It moves up into the chat and the reply goes on without a stop.
- **Take a waiting message back.** Press `Remove` beside it while a long reply is written. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "taken back while a reply is written"`. The reply is finished and the AI never gets the message. A web picture in a reply is shown as text, with no image.
- **Stop while messages wait.** Send two messages while the AI works, then press `Stop`, or the row's button. Write another one, or press `Send now`. Run `npm run test:e2e -- specs/ai-pane/keep-waiting-messages.spec.ts`. A new message is answered, and the waiting one stays, marked `Not sent`, until `Send now`. It keeps its picture, and is there after a visit to another chat. With two waiting, each has its own `Send now`: it sends that one, and the other waits until it is chosen, too. Partly by code: the last test holds back the start of the AI, to visit another chat meanwhile.
- **Name a file with @.** Type `@` and part of a name, open a folder with Tab, pick with Enter, close the list with Escape. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "a file and a folder are named with @"`. The names `july.csv` and `Sales data` sit over the text, and both reach the AI as links. An e-mail address opens no list. The list after a bare `@` has no record files of TaskChute (`.json`).
- **Change the AI before sending.** Write in a new chat, then pick Cursor under the box. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "what is being written stays"`. The box says `Message Cursor` and keeps the text.
- **Answer a permission question.** Press `Allow` on the first card and `Do not allow` on the second. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "asks in the chat before it does something"`. The AI gets each answer and replies. The buttons of the allowed card are gone.
- **Go on after the AI's process ended.** Press `Continue` on the card. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "whose agent ended goes on"`. The card shows the cause while the row still runs. Then the card is gone and a new reply follows the old one, in the same conversation.
- **Narrow and wide.** Partly by code: the spec sets the sidebar's width instead of dragging its edge. Go back to the list and open the chat again, then widen. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "narrow, the pane shows the list"`. Narrow shows the list or the chat. Wide shows both and no `Back to the list`.
- **Reload Obsidian.** Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "after Obsidian reloads"`. The task's row still runs. The spec reads from the plugin, not from the screen, that the AI's run is kept as interrupted. Closing Obsidian and going on with `Continue` is in [AI tasks](./ai-tasks.md).
- **Read a long chat.** The spec writes a past chat of 60 exchanges. Open it, scroll to the middle while the AI writes, then to the end. Run `npm run test:e2e -- specs/ai-pane/follow-long-chat.spec.ts`. It opens at its end. What is read stays in place while a reply comes, and from the end the next reply is followed.
- **See what the AI wrote.** Open the project's `Outputs` tab after a chat of its task wrote a note. Run `npm run test:e2e -- specs/projects/project-chats.spec.ts -g "on top of the materials"`. The note is listed as made by Claude Code, and a file outside the vault is not. The task's card shows `Succeeded` and opens the chat. `TaskChute/AI/Chats` has one file, without the words of the reply.
- **See what the AI made below its reply.** The rows are the same in every chat, and the only spec that reads them talks with a [Bot](./bots.md). Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "below its reply, and among its outputs"`. A reply that wrote a note and an artifact has one row for each.
- **See what a chat on another computer wrote.** Partly by code: the spec writes the file that a sync would bring. Run `npm run test:e2e -- specs/projects/project-chats.spec.ts -g "a chat of another computer is listed"`. The chat has no box to write in, and the note it wrote opens with a click.
- **See that little is left of the plan.** The synthetic Claude CLI says that 12% is left. Run a [Bot](./bots.md), then press `Talk to the bot` and send a message. Run `npm run test:e2e -- specs/ai-pane/show-what-is-left.spec.ts -g "little left is told over the message box"`. `12% left · resets …` with the AI's logo is beside the Bot first, then over the message box instead. The spec also gives a model that is not in use only 3%. In the code that limit is not told, but no check looks for its absence.
- **Not covered yet: artifacts as the real Claude Code makes them.** The stand-in only says `Published` and an address. In the code, a page gets a row only when the answer says that it was published, or gives the address of a published version, not when Claude Code reads its guide, which has links to other pages. A page changed from its file keeps its title, and the file's name stands in only for a page that never had one. Unit tests check both.
- **Not covered yet: the `/` list, pictures, and files added with the mouse.** No spec types `/` (the synthetic Claude CLI offers `/review` and `/compact`), opens the ＋ menu (`Add image`, `Add file`, `Commands`), pastes or drops a picture, or removes an added file. The picture above is handed to the hidden file box.
- **Not covered yet: a new chat from the ＋ in the row of tabs.** The specs only choose `New terminal` there.
- **Not covered yet: the rest of waiting, asking and stopping.** A waiting message that goes out by itself when a reply that was never stopped ends, `Edit` on it, `Allow for this chat`, a stop while a question is open, and `Open the list of chats` on the card. Nor does a spec close a chat nothing was sent in, whose text the next new chat should get.
- **Not covered yet: the parts of a reply.** Unfolding a step or its changes, `Thinking`, a plan, `Show all`, `Copy`, and a link to a note.

## Gotchas

- What is left shows from 20% down, and only after the AI has said it since Obsidian was opened. No line means plenty, or not known.
- A finished reply does not finish the task. Wait for the reply's text, not for the row to be done.
- The round button is `Stop` only while the box is empty. With text in it, it is `Send later`.
- `Send now` is beside a waiting message: while the AI works, if that AI takes messages then, and after a stop once the AI is free. It sends only that message.
- After a stop, a message that the AI may have got is marked `Delivery unconfirmed`. It has `Resend` in place of `Send now`, which asks first.
- The list and the chat are side by side from 640 pixels of the pane's own width. Below that the open chat hides the list, so press `Back to the list` first.
- The first reply comes after a process has started: give it 20 seconds. The stubbed license is gone after a reload, so turn AI on again before looking at the pane.
