# Update the plugin

A person updates TaskChute Plus, turns it off and on, or restarts Obsidian, and goes on where they were. The old version stops completely, nothing runs twice, and older folders and notes still work.

## Sub-features

- Let go of terminals that an older version left running, by reloading the window once.
- Stop an AI task the older version was just starting.
- Keep the chats with an AI when updating from a recent beta, and show what the AI said after its turn.
- Take over what older versions left: [folders](./settings.md), the [instructions note](./project-instructions.md) of a project and the [license code](./license.md).
- Show the installed version.

## How to get to it (user POV)

- Update: Obsidian's settings, `Community plugins`, `Check for updates`, then update TaskChute Plus. Beta versions come through the BRAT plugin.
- Turn it off and on: the switch of TaskChute Plus in the same list.
- Restart: quit and open Obsidian, or run its command `Reload app without saving`.
- See the version: run the command `TaskChute settings` and scroll to the last line, `Version`, such as `3.1.12 (900)`. The number in brackets is the build. A build that does not know it shows the version alone.

## Driving it with Playwright

Preconditions: macOS or Linux, and a network connection the first time. The specs download `main.js` of the releases they update from, out of this repository's GitHub releases, and keep it in the test cache. No variable is needed. AI tasks are on with a stubbed license and the synthetic Claude CLI.

| Spec | Updates from | What it has open |
| --- | --- | --- |
| `hand-over-terminals-on-update.spec.ts` | 3.0.1 | a terminal |
| `update-from-chat-release.spec.ts` | each beta in `RELEASES_WITH_CHATS` of `tests/e2e/helpers/pluginUpdate.ts`, now 3.2.0-beta.18 and 3.2.0-beta.19 | a chat of a Bot, with a synthetic AI |

The first spec counts connections with `lsof` on macOS and `ss` on Linux. Its seven tests are partly by code in the same way: the spec copies `main.js` into the plugin folder and turns the plugin off and on by calls. A plain shell stands in for the AI terminal and is started by a call too. "The listener" below is a local server of the spec that records whatever reaches it.

- **Update with a terminal open.** Partly by code: the spec starts the terminal and updates by calls. Run `npm run test:e2e -- specs/upgrade/hand-over-terminals-on-update.spec.ts -g "with a live terminal lets the old broker go"`. The window reloads by itself, and `Open AI chats` shows the list of chats. Nothing is connected to the old terminal process any more. That process is still alive at this point, and no new one has started.
- **Nothing old calls back.** Partly by code: the spec updates by calls, kills the old terminal process and puts the listener on its port. Run `npm run test:e2e -- specs/upgrade/hand-over-terminals-on-update.spec.ts -g "a process that takes the old broker"`. With the chats open, the listener gets no connection in 3 seconds.
- **Update while an AI task is starting.** Partly by code: the spec starts the task by a call, holds that start back, and records the window reload instead of doing it. Run `npm run test:e2e -- specs/upgrade/hand-over-terminals-on-update.spec.ts -g "was starting when the update landed"`. The start fails because the old version is gone, and the listener gets nothing.
- **Update while the old version is reconnecting.** Partly by code: the spec kills the old terminal process, starts the reconnecting by a call, and only records the reload. Run `npm run test:e2e -- specs/upgrade/hand-over-terminals-on-update.spec.ts -g "was retrying when the update landed"`. The listener gets nothing in 10 seconds.
- **Update with AI off.** Partly by code: the spec takes the license away by code, updates by calls and swaps in the listener. Run `npm run test:e2e -- specs/upgrade/hand-over-terminals-on-update.spec.ts -g "whose shutdown failed is not retried"` for terminals that could not be stopped before the update, and `npm run test:e2e -- specs/upgrade/hand-over-terminals-on-update.spec.ts -g "into a vault where AI tasks do not start"` for no license after it. Both times the window still reloads and the listener gets nothing.
- **Turn it off, update, turn it on.** Partly by code: the spec does all three by calls, with 12 seconds in between. Run `npm run test:e2e -- specs/upgrade/hand-over-terminals-on-update.spec.ts -g "handoff expired while the plugin was off"`. The window reloads and the listener gets nothing.
- **Update from a recent beta with a chat open.** Partly by code: the spec updates by calls. The chat is used on screen. Run `npm run test:e2e -- specs/upgrade/update-from-chat-release.spec.ts -g "the window reloads once"`. The window reloads once, the chat still has its reply, and nothing was sent again. In a new chat whose AI does not start in Auto, the message waits under `Not sent yet`.
- **Update after the AI went on by itself.** Partly by code: after the turn, the spec adds a later reply to the AI's own file, which the old version does not show, and updates by calls. Run `npm run test:e2e -- specs/upgrade/update-from-chat-release.spec.ts -g "after its turn is in the Home chat"`. The Home chat of the Bot shows both replies and the question once. No message was sent and no AI was started.
- **Not covered yet: a real update.** No spec presses anything in `Community plugins` or uses BRAT, or updates from a release other than those in the table.
- **Not covered yet: today's list after the update.** No spec looks at the row or timer of an AI task whose terminal was let go, or waits until the old terminal process has ended.
- **Not covered yet: running things when the plugin is turned off and on.** No spec does it with a task, chat, reminder or Bot schedule running and checks that each is there once. The closest reload or close Obsidian instead: [timer](./timer.md), [AI tasks](./ai-tasks.md), [chat](./ai-chat.md), [Bots](./bots.md) and [goal sessions](./goal-sessions.md).
- **Not covered yet: the `Version` line.** Only the unit test `tests/settings/settings-version.test.ts` reads it.
- **Not covered yet: other things carried over.** Separate folder paths from an old `data.json`, estimates that stay on for a person who had set an end time, and a start time under its old name `開始時刻`.

## Gotchas

- On Windows six of the seven tests from 3.0.1 are skipped, because 3.0.1 kept no separate terminal process there. Only the AI task that was starting runs.
- Only `main.js` is the old one. The manifest and styles are this build's, and the vault is new. So the spec proves nothing about the version shown, old folders or old settings.
- The reload does not come with every update. It comes on a computer when 2.1.0 to 3.0.1 ran in the same window, or when the AI part a later version left running does not fit the new one. A reload clears the stubbed license and settings, so set them again. Check how long Obsidian takes to save its settings.
  - If the save finishes within 8 seconds, the window reloads once without a notice.
  - After 8 seconds, a waiting notice appears once. If the save finishes before 60 seconds, the notice disappears and the window reloads once.
  - At 60 seconds, the notice asks you to wait about another minute before restarting Obsidian. It stays until dismissed. The window does not reload even if the save finishes later. AI tasks from version 3.0.2 or later stop 10 seconds after the timeout. For version 3.0.1 or earlier, check detachment and process exit separately. TaskChute disconnects from the old runtime, but terminal AI tasks may keep running for the default 30 minutes after the last client disconnects or longer.
  - If you turn the plugin off during the wait, any waiting notice disappears and the window does not reload.
- To update from one more beta, add it to `RELEASES_WITH_CHATS` with the number of its AiTaskManager. This build's number is read from `AI_TASK_MANAGER_API_VERSION`. It has to be higher than that of every beta in the list, or the window does not reload and the tests from that beta stop at their first line.
- "This build" is the `main.js` in the repository root. With `TASKCHUTE_E2E_SKIP_BUILD=1` a stale one is tested.
- The tests wait 3 to 12 seconds on purpose to see that nothing happens. Do not shorten that.
