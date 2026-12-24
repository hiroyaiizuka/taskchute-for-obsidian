# Terminals

TaskChute Plus no longer opens terminals of its own: every AI runs in a [chat](./ai-chat.md). What is left is one optional button that opens the terminal of another Obsidian plugin.

## Sub-features

- Show a 🤖 button over today's list that opens the Terminal plugin.
- Gone, though code and unit tests remain: the pane with AI terminals, its `Session history` and `Files`, and restarting the terminals.

## How to get to it (user POV)

- The button: on a computer, turn on Settings → TaskChute Plus → `Advanced settings` → `External tools` → `Show Terminal button`. It is off by default. Open today's list again, then press 🤖 (`Open Terminal`) at the top, before the add button. It needs the Terminal plugin, which is not part of TaskChute Plus. It needs neither Pro nor AI tasks.
- Commands to type yourself: the [setup window](./ai-setup.md) shows install, update and sign-in commands to copy. You paste them into a terminal of your own. `Sign in` there or in the chat runs in the background and opens no terminal.

What nobody can reach any more, and where to go instead:

- The pane with AI terminals, its tabs and `Split the run pane`. An AI task, a goal and a project open a [chat](./ai-chat.md).
- `New terminal session`, a plain shell. Nothing took its place.
- The pane's `Session history` with `Resume`. The command `Open AI chats` lists [past chats](./ai-history.md).
- The pane's `Files` with its file editor. Nothing took its place.
- The command `Restart AI terminals`. It is still registered, but the command palette never offers it, because it is only for a version that runs terminals. The button `Restart terminals` was in the old pane.
- A setting that picks terminal or chat. A stored choice is dropped when the settings load.

Terminals still running from an older version are let go when the plugin is updated. That is in [Update the plugin](./updates.md).

## Driving it with Playwright

Preconditions: none. No spec drives a terminal of this version, so there is no command to run here.

- **Not covered yet: the 🤖 button and its setting.** No spec turns on `Show Terminal button` or presses 🤖. Without the Terminal plugin, a press should give the notice `Terminal plugin not found. Please install it.` That can be checked in the test vault. With the plugin, its terminal should open, but the test vault does not have that plugin. Only the unit test `tests/ui/header/task-header-controller.test.ts` presses the button.
- **Not covered yet: `Restart AI terminals` stays out of the command palette.** `specs/app/load-plugin.spec.ts` only checks that the command is registered, see [Today's list](./today-list.md). No spec looks for it in the palette.

## Gotchas

- Three buttons show 🤖. Over the list, 🤖 alone (`Open Terminal`) opens the Terminal plugin and 🤖 `Bot` opens the [Bots](./bots.md). On a task row it is `Edit AI task`.
- The button is drawn when the list opens. A list that was open while the setting changed does not show it yet.
- Unit tests of the old pane (`tests/features/ai-task/ai-run-pane-*.test.ts`) and of the restart command still exist. They prove no screen. Do not look for `.ai-run-pane` in Obsidian.
- Words such as "terminal under the goal tree" in comments of the source are old. A chat is what opens.
