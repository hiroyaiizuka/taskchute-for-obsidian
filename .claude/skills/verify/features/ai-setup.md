# Choose and set up the AI

A person turns AI on, picks which AI agents to use, and sees what each one still needs before it can chat. When something is missing or signed out, the chat itself says so and helps.

## Sub-features

- Turn AI tasks on. Switch each agent on or off, and choose the default AI.
- Check whether an agent is ready, and set the location of its program.
- Choose a default model and effort for each agent, and a model for one task.
- Sign in from the chat, and follow the setup window with its install commands.

## How to get to it (user POV)

- Settings → TaskChute Plus → `Pro settings`, on desktop only. Without an active [license](./license.md) the page has no AI settings. The rest of the page is in [Settings](./settings.md).
- There, under `AI task`: `Enable AI tasks`, `Enabled AI agents` and `Default AI`. Each agent has `Check`, `Model and path` and a switch. `Model and path` holds `Default model`, `Default effort`, `Get the latest models` (not for Claude Code), and the location of the program with `Browse`.
- The setup window, `Get ready to use AI`: press `Open setup` on an agent that says `Setup needed`, or on the card in the chat.
- The sign-in: press `Sign in` on the card in the chat, or in the setup window.
- The note `Your Obsidian installer is out of date` stands right under `Enable AI tasks` when it is on and the installer is old. `Open the download page` leads to a new one.
- The model of one task: in the add-task dialog choose `AI task`, open `Advanced settings` and press the button under `AI model:`. For a task that exists, press 🤖 (`Edit AI task`) on its row.

## Driving it with Playwright

Preconditions: the license is stubbed, and AI tasks are turned on by code unless a line says otherwise. The agents are stand-ins in the throwaway home folder. The settings spec opens the settings window by code and runs in Japanese; its labels are given in English here.

- **Check an agent and open its setup.** Press `Check` on Claude Code, Antigravity and Cursor, which has no stand-in. Then press `Open setup` and `Choose its place`. Run `npm run test:e2e -- specs/settings/choose-ai-agents.spec.ts -g "manages enabled AI agents"`. All four agents start as `Not checked yet`. The first two become `Ready to use`, Cursor `Setup needed`. Claude Code's row says how much of its plan is left and when it starts over, Antigravity's says nothing. The window says `Not found on this computer`, then closes, and the location box of Cursor has the focus.
- **Set the location of a program.** Open `Model and path`, type a path, then clear it and press `Check`. Run `npm run test:e2e -- specs/settings/choose-ai-agents.spec.ts -g "manages enabled AI agents"`, the same test. A new path puts the agent back to `Not checked yet`. With the box empty it is found by itself and is `Ready to use`.
- **Switch agents off and on.** Turn Claude Code off, then Codex and Cursor. Run `npm run test:e2e -- specs/settings/choose-ai-agents.spec.ts -g "manages enabled AI agents"`, the same test. `Default AI` moves from Claude Code to Codex, and the last agent cannot be turned off. It stays the default when the others are back on.
- **Use the choice in a new task.** Partly by code: the spec submits the dialog's form without pressing `Save`. Run `npm run test:e2e -- specs/settings/choose-ai-agents.spec.ts -g "manages enabled AI agents"`, the same test. The dialog offers the three agents that are on, with the default one selected. The note has `ai_task_host: antigravity`, and ▶️ brings its reply into the chat.
- **Pick a model.** Open the list for Claude Code, then for Cursor, press `Get the latest models` and choose a new one. Run `npm run test:e2e -- specs/ai-pane/pick-model.spec.ts`. Claude Code has five entries, `Default model` among them, and no refresh button. Cursor's list is fetched on opening, one row per model. After the refresh only the newest version of each is left, and added ones say `New` until chosen. Opening again soon does not fetch. The task is not saved.
- **Sign in from the chat.** Start an AI task whose agent is signed out and press `Sign in`. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "signed-out AI is signed in"`. The card shows and nothing is sent. The spec swaps in a signed-in synthetic Claude CLI just before the press, so no browser is involved. Then the card goes, and the prompt is sent once and answered.
- **See what is missing and go on.** Start an AI task without the ACP adapter, press `Open setup`, put the adapter back, press `Check again` and Escape. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "what is missing is named in the chat"`. The card names the adapter. The window shows `npm install -g @agentclientprotocol/claude-agent-acp`, and `Start` waits. After the check all five items are fine, and the chat answers the prompt by itself.
- **Turn AI off.** Press `Enable AI tasks` while a command runs in a [terminal](./terminal.md). Run `npm run test:e2e -- specs/ai-pane/terminal-tabs.spec.ts -g "turning AI off asks first"`. After `Cancel` AI is still on, and after `Stop and turn off` it is off.
- **Hear about an old installer.** Partly by code: the spec tells the plugin which Electron it runs on. Press `Enable AI tasks`, press `Open the download page`, then turn AI off again. Run `npm run test:e2e -- specs/settings/show-old-installer.spec.ts`. In English and Japanese, with an old one the note comes right under the switch, is found by the settings search, and goes away with AI off. The button asks for `https://obsidian.md/download`; the spec opens no browser. With a new one there is no note.
- **Not covered yet: `Default AI` itself, and going on after turning AI on.** The installer spec presses the switch, but no spec turns AI on that way and then uses it. `Default AI` is only read, after an agent was switched off.
- **Not covered yet: `Default model` and `Default effort`.** No spec uses these lists. `specs/tree/browse-goal-tree.spec.ts` writes a default model by code and sees it reach the agent, see [Work on a goal or project with AI](./goal-sessions.md). A new chat should start with them too. Only `tests/features/ai-task/chat/chat-model-picker.test.ts` checks that.
- **Not covered yet: model and effort of one task.** No spec saves a task with a picked model, sets `Reasoning mode:`, or sees a list that cannot be fetched. Those of a chat are in [Chat with an AI](./ai-chat.md).
- **Not covered yet: the rest of the setup window and the cards.** Its tabs, `Sign in`, `Cancel`, `How to install` and `Copy`, an agent that is too old, a sign-in that fails, `Check again` on the card, and `Choose its place` from the chat. No spec presses `Check` on Codex, or `Browse`.

## Gotchas

- The settings spec is skipped on Windows. It expects no Cursor on the computer. A `cursor-agent` in `/opt/homebrew/bin` or `/usr/local/bin` is still found and breaks it.
- `Check` starts the agent, so give it 30 seconds. It cannot be pressed while AI tasks are off.
- `Start` and `Sign-in` stay without a word until the programs above them are all found.
- Settings can open in a window of their own. Look for the page that opened before you look for the rows.
- The default model and effort fill in a new AI task, the AI menu of goals and a new chat, also with a Bot. A default effort without a default model is not used in a chat.
