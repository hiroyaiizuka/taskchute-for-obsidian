# TaskChute Plus feature map

Find the feature, open its file, run its commands. [Launch and Doctor](../SKILL.md) come first.

## Preconditions of every command

- Run it from the repository root, after `npm ci`.
- The vault is new and holds one note. Each spec makes the tasks, projects and goals it needs.
- Obsidian is the desktop app in English unless a file says otherwise. "On a phone" means the
  phone layout inside the desktop app, not a real device.
- No real AI runs. The *synthetic Claude CLI* is a script the specs put in the throwaway home
  folder in place of Claude Code. The other agents have the same kind of stand-in.
- `tco`, the command-line tool that writes tasks into the vault from outside Obsidian, never
  stands in for a screen. What it does to the screens is in [its own file](./tco.md) only.

## How to read a file

`Driving it with Playwright` pairs each thing a person does with a command and the result that
proves it. Two labels limit what a line proves:

- **Not covered yet** has no spec. The reason follows.
- **Partly by code** means the spec calls the plugin directly for the step it names, so that
  step's button or menu is not proven.

## Features

The day

- [Today's list](./today-list.md)
- [Add and edit tasks](./tasks.md)
- [Time a task](./timer.md)
- [Go to another day](./dates.md)
- [Estimates and the day's end](./estimates.md)
- [Routines](./routines.md)
- [Reminders](./reminders.md)
- [Comments](./comments.md)
- [Actions of a task](./actions.md)
- [Recipes](./recipes.md)
- [Log](./log.md)
- [Review](./review.md)

Goals and projects

- [Goals](./goals.md)
- [Goal tree](./goal-tree.md)
- [Project board](./project-board.md)
- [Project screen](./project-screen.md)
- [What a project tells its AI](./project-instructions.md)

AI

- [AI tasks](./ai-tasks.md)
- [Chat with an AI](./ai-chat.md)
- [Past and listed chats](./ai-history.md)
- [Work on a goal or project with AI](./goal-sessions.md)
- [Take in what the AI proposes](./ai-proposals.md)
- [Choose and set up the AI](./ai-setup.md)
- [Terminals](./terminal.md)
- [Bots](./bots.md)

The plugin

- [Settings](./settings.md)
- [Backups](./backups.md)
- [License](./license.md)
- [Narrow panes and phones](./phone.md)
- [Update the plugin](./updates.md)
- [Work from outside with tco](./tco.md)

`specs/docs/take-docs-screenshots.spec.ts` takes pictures for the documentation and is no check.
`specs/app/reload-while-saving.spec.ts` checks how the specs themselves reload the window (`tests/e2e/helpers/reloadWindow.ts`), not the plugin.
