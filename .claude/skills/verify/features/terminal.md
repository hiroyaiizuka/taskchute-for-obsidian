# Terminals

A person opens a plain shell as a tab beside the [chats](./ai-chat.md) in the right sidebar or in the `Command center`. The AIs themselves run in chats, never in these terminals.

## Sub-features

- Open, name and close terminals as tabs, and find them again after Obsidian reloads.
- Put a command of the AI on the command line. The person presses Enter.
- Be asked before something that still runs is stopped.
- Apart from these, one optional button opens the terminal of another Obsidian plugin.

## How to get to it (user POV)

- On a computer, with Pro active and `Enable AI tasks` on: run the command `Open AI chats`, press ＋ (`New chat or terminal`) at the end of the row of tabs, then `New terminal`. It starts in the vault's folder.
- In the `Command center`, choose `New terminal` from ＋ beside a Bot's chats. The terminal opens in the middle and stays with that Bot.
- In a chat, press `Put in terminal` on a block of shell code. A chat with a [Bot](./bots.md) has the button too, and the terminal opens on the right.
- Close a terminal with the × on its tab, or type `exit`. Turning `Enable AI tasks` off in the [settings](./ai-setup.md) closes all of them.
- The other plugin: turn on Settings → TaskChute Plus → `Advanced settings` → `External tools` → `Show Terminal button`. It is off by default. Open today's list again, then press 🤖 (`Open Terminal`) at the top. It needs the Terminal plugin, which is not part of TaskChute Plus, but neither Pro nor AI tasks.

Nobody can reach the older pane of AI terminals any more, with its `Session history`, its `Files` and `Split the run pane`. [Past chats](./ai-history.md) took the place of the history. The command `Restart AI terminals` is registered, but the palette never offers it. Terminals left by an older version are let go in [Update the plugin](./updates.md).

## Driving it with Playwright

Preconditions: the spec writes a plain prompt into the shell's startup files in the throwaway home folder. AI is turned on with a stubbed license, and the synthetic Claude CLI gives the answers. The shell is a real one.

- **Put a command in a terminal.** Press `Put in terminal` on a block of one line, then Enter. Go back to the chat and do the same with two lines. Run `npm run test:e2e -- specs/ai-pane/terminal-tabs.spec.ts -g "is put in a terminal, and runs once"`. The command stands on the line and runs only after Enter. A block of JSON has no button. What was half written in the chat is still there, and the idle terminal is used again.
- **Do it from a Bot's chat.** Run `npm run test:e2e -- specs/ai-pane/terminal-tabs.spec.ts -g "a command of a Bot in the middle"`. The terminal opens in the right sidebar with the cursor in it. The Bot's chat keeps its messages and the half-written one.
- **Close tabs.** Start `sleep 300`, put a command in a terminal, close the busy one, type `exit` in the other, then close the tab of the task's chat. Run `npm run test:e2e -- specs/ai-pane/terminal-tabs.spec.ts -g "asks first and ends it"`. The busy terminal is named `sleep` and left alone: the command goes to a new one. Its × asks, and it goes after `Stop and close`. `exit` takes the tab along. The × of the chat asks too: after `Cancel` its tab and task go on, after `Stop and close` only an empty `New chat` is left, the row is done and no AI runs.
- **Turn AI off while something runs.** Partly by code: the spec opens the settings by code. Press `Enable AI tasks`, then `Cancel`. Press it again, then `Stop and turn off`. Run `npm run test:e2e -- specs/ai-pane/terminal-tabs.spec.ts -g "turning AI off asks first"`. After `Cancel` the switch is on again and both tabs stay. After the second press it is off, no tab is left, and it is still off when the settings are opened again.
- **Reload Obsidian.** Partly by code: the spec opens the pane by code. Set a variable in a terminal, then reload. Run `npm run test:e2e -- specs/ai-pane/terminal-tabs.spec.ts -g "a terminal goes on after Obsidian reloads"`. The tab is back with its old text, and the same shell still knows the variable.
- **Not covered yet: the rest of the tabs and of `Put in terminal`.** No spec opens a second terminal from ＋, cancels the question of a terminal's ×, or uses a `console` block with a prompt in it. Nor does one see the notices for lines that were copied instead or for characters that were removed.
- **Not covered yet: a shell that does not start or is cut off, and Windows.** In the code a notice gives the reason. Where terminals do not work, `New terminal` and `Put in terminal` are missing. The spec types the commands of a Unix shell.
- **Not covered yet: Ctrl+C.** It should stop the program in front and leave the shell. One spec presses it only to clear a line at the prompt, and none stops a running program with it. `tests/features/ai-task/terminal-ctrl-c.integration.test.ts` does so in a real shell without Obsidian. A terminal that was open before the update to 3.2.0 does not get the repair.
- **Not covered yet: a clean command line after a reload.** When a terminal that once ran a program such as `vim` is drawn again, no stray characters like `12;2$y` or `rgb:…` should stand on its line. The reload above only sets a variable. Only unit tests check this.
- **Not covered yet: the button of the other plugin.** No spec turns on `Show Terminal button` or presses 🤖. Without the Terminal plugin, a press should give the notice `Terminal plugin not found. Please install it.` Only the unit test `tests/ui/header/task-header-controller.test.ts` presses it.
- **Not covered yet: `Restart AI terminals` stays out of the command palette.** `specs/app/load-plugin.spec.ts` only checks that the command is registered, see [Today's list](./today-list.md).

## Gotchas

- A tab takes the name of the program in front, so `Terminal` turns into `sleep` while that runs. Look for the tab by the name it has at that moment.
- A shell needs a moment before its prompt shows. Wait for the prompt before you type, up to 20 seconds the first time.
- 🤖 (`Open Terminal`) over the list opens the other plugin. On a task row 🤖 is `Edit AI task`.
- The button of the other plugin is drawn when the list opens. A list that was open while the setting changed does not show it yet.
- Unit tests of the older pane (`tests/features/ai-task/ai-run-pane-*.test.ts`) still exist. They prove no screen.
