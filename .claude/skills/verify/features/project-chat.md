# Talk about a project

Each project has one conversation with an AI in the middle of the Command center. Beside it, `Threads` lists the other chats about that project, and each can be read and answered there.

## Sub-features

- Ask about a project, look at its details and go on with the same conversation.
- See the other chats about it by what they need, open one and reply.
- Pin a thread or mark it as resolved.
- Choose what to do with the old conversation when a project was deleted and made again under the same name.

## How to get to it (user POV)

- Everywhere: a computer, Pro, `Enable AI tasks`, and Claude Code or Codex among the enabled AIs. Otherwise a click on a project opens the [project screen](./project-screen.md).
- Press `Command center` on today's list or the tree, then a project on the left. The middle shows its name, `What would you like to work on?` and a box. The box has the model and the permission, as in [every chat](./ai-chat.md).
- For the board, choose `Project details` in the project's `More` menu. Press the project again to go back to the conversation.
- On the right is `Threads`: chats of `Talk`, of the list of chats and of AI tasks of this project. They are grouped under `Waiting for you`, `Pinned`, `Working`, `Ready to review` and `Resolved`. The last two start closed. In a narrow pane, press `Threads` to open them in a drawer.
- Press a thread to read it, write under `Reply in thread`, and go back with `Back to list`. ⋯ (`Thread actions`) has `Pin` or `Unpin`, and `Resolve`, which asks first and stops the AI. While a thread waits for you, ⋯ has no `Resolve`, and a resolved one has no ⋯. Lines under `Pinned` and `Ready to review` have a `Resolve` button of their own. With a mouse it shows when you point at the line or focus it.
- This conversation is not in the [list of chats](./ai-history.md), and not among the chats of a [Bot](./bots.md).

## Driving it with Playwright

Preconditions: the spec puts the synthetic Claude CLI in place, and in most tests makes a project and a Bot by code and stops the Bot's schedule. Two tests make their projects on the screen, without a Bot. Its screens are Japanese, so the labels here are the English ones for the same buttons.

- **Ask, look at the details and go on.** Press the project, write, send, choose `Project details`, press the project again and send once more. Then look at the Bot's `Home chat` and at `Open AI chats`. Run `npm run test:e2e -- specs/bots/project-conversation.spec.ts -g "continues after viewing details"`. No AI starts before the first message. The board has four columns. Back in the conversation both messages and replies are there, in one session of the AI, started once. None of it is in the home chat, and the list of chats is empty.
- **Read a reply with headings, lists, code and a table.** Partly by code: the spec starts the thread by a call. Run `npm run test:e2e -- specs/bots/project-conversation.spec.ts -g "the central project conversation renders"` for the conversation and `npm run test:e2e -- specs/bots/project-conversation.spec.ts -g "the project thread renders"` for a thread. Each part is drawn as such. What the AI did is folded into `1 step`, and there is one `Copy`.
- **Talk about three projects.** Make three with the ＋ beside `Projects` and ask one question in each. Run `npm run test:e2e -- specs/bots/project-conversation.spec.ts -g "in three projects"`. Each has only its own question and reply, in its own session. The test prints how many AI processes are alive, and sets no limit on it.
- **Make a project again under the same name.** Leave a message half written, delete the project, make it again and press `Start a new conversation`. Open `Previous conversation`, select the old text with the mouse and copy it. Run `npm run test:e2e -- specs/bots/project-conversation.spec.ts -g "copy the previous draft"`. The new box stays empty, the old text can be pasted elsewhere, and no AI starts.
- **Reply in a thread.** Partly by code: the spec starts the other chat by a call. Write half a message in the middle, open the thread under `Ready to review`, reply and go back. Run `npm run test:e2e -- specs/bots/project-conversation.spec.ts -g "reply in the thread"`. The reply of the AI is in the thread, each message went out once, and the middle still has its text.
- **Resolve a thread, then write in it again.** Partly by code, as above. Choose `Resolve` in ⋯ and in the dialog, then reply. Run `npm run test:e2e -- specs/bots/project-conversation.spec.ts -g "a resolved thread returns to working"`. It says `Resolved` until the message is sent, then `Working`, and `Ready to review` after the reply.
- **Not covered yet: a thread that waits for you.** No spec answers a question, presses `Allow once` or `Do not allow`, or writes a reply while a question is open. With one open question, writing should withdraw it and send the message once. With more, they stay. The unit tests `tests/coordinator/projectThreadPanel.test.ts` and `tests/coordinator/threadReply.test.ts` check this.
- **Not covered yet: the list of threads itself.** No spec pins a thread, reads the counts, opens the drawer in a narrow pane, or looks at focus and folds while another thread changes. A group you opened or closed should stay so, and focus should stay on its heading. A focused thread that moves into a closed group should open it. The unit test `tests/coordinator/ThreadPanel.test.ts` checks this, and `tests/coordinator/projectThreadConnection.test.ts` the drawer.
- **Not covered yet: the rest of the box.** No spec chooses a model, an effort or a permission here, types `/`, presses `Stop`, lets a message wait, approves a plan, or presses `Continue the previous conversation`. Only `tests/project-screen/project-tabs-and-menu.test.ts`, `tests/project-screen/project-conversation-matrix.test.ts` and `tests/features/ai-task/chat/project-composer.test.ts` check this.
- **Not covered yet: other AIs, and Obsidian opened again.** The spec uses Claude Code only, and never closes Obsidian or ends the AI in the middle of a reply.

## Gotchas

- `TASKCHUTE_E2E_PROJECT_BEFORE=1` turns on one more test. It took a picture of an earlier build, where the click opened the board, and fails on this one.
- After a thread ends, another AI session may start to write down what it learned about the project. Count the messages of the thread's own session.
- The groups `Ready to review` and `Resolved` are closed at first, so a thread in them is not visible until you open its heading.
