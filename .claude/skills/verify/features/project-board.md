# Project board

A person sees every project as a card in `To do`, `In progress` or `Done`, and moves, makes, edits and deletes projects there. On Obsidian 1.14 or later, a kanban of Obsidian's Bases can take the board's place.

## Sub-features

- Move a card to another column or another place in its column.
- Create, edit and delete a project.
- Open a project's screen or its note.
- Start an AI from a card, or create a project with AI.
- Use a Bases kanban in place of the board.

## How to get to it (user POV)

- Run the command `Open TaskChute`, press ☰ and choose `Projects`. The ☰ beside the heading of the other screens has the same item. The board has no command of its own.
- Create: `Create project` beside the heading, or `Add project` under the last card of a column.
- A card's ⋯ (`More`) or a right-click on the card: `Open note`, `Edit`, `Delete`. A click on the card opens the [project screen](./project-screen.md).
- The robot on a card (`Brainstorm with AI`) and `Create with AI` in the create dialog are there with Pro on a computer. They start only with AI tasks on, goals on and a goal folder set.
- Bases kanban: in the settings, under `Projects`, set `Project view` to `Bases kanban`. ☰ and `Projects` then open it.

## Driving it with Playwright

Preconditions: each spec makes its own project notes and sets the project folder. The AI specs turn on Pro, AI tasks and goals, and use the synthetic Claude CLI.

- **Move a card with a mouse.** Drag a `To do` card below one in `In progress`, then drag a second one above it. Run `npm run test:e2e -- specs/projects/move-project-card.spec.ts`. A mark shows below or above the card under the pointer. Both notes get `status: in-progress`, the first card stands below the one it was dropped on, and no dialog opens.
- **Drop a card anywhere in a column.** Drop one in an empty `Done`, one under the last card, and others on `Add project`. Run `npm run test:e2e -- specs/app/add-row-to-list.spec.ts -g "can be dropped anywhere in a column"`. Each card stands at the end of that column, and no dialog opens. The spec reads the new status from the note only for the drop back to `To do`. In a column that scrolls, a drop on the heading puts it first. After `Load more` the card is where it was dropped.
- **See where `Add project` stands.** Run `npm run test:e2e -- specs/app/add-row-to-list.spec.ts -g "right under the last card"`. It is as wide and as high as a card, and stays in sight when the cards scroll.
- **Come from another screen.** Use the ☰ of the goals screen, then the board's own. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "the menu icon beside each"`. The board shows its heading and `Create project`, and its ☰ leads on to today's list.
- **Open a project.** Click its card. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "cards stand where"`. The project's screen opens with its name as the title.
- **Rename a project.** Choose ⋯ and `Edit`, then change the name. Run `npm run test:e2e -- specs/projects/write-project-instructions.spec.ts -g "renames the project along"`. A name in use shows a notice and keeps the dialog open. A free one renames the note, the link in its task and the card. The rest of the dialog is in [project instructions](./project-instructions.md).
- **Give a project a goal.** Pick it in the same dialog. Run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "goal is inherited by its tasks"`. The project note gets `goal`, and its task on today's list shows that goal.
- **Start an AI from a card.** Press the robot and pick the AI. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "AI on a project card"`. A new AI task linked to the project runs on today's list. It is done after ⏹, and its run log says `stopped`.
- **Pick another AI and effort.** Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "sends the board request"`. The menu has no `Advance`. Only the stand-in of the picked AI starts, once, with the chosen effort and a request that names the project.
- **Create a project with AI.** Name it and press `Create with AI`. Run `npm run test:e2e -- specs/goals/record-ai-sessions-as-tasks.spec.ts -g "Create with AI for a new project"`. The AI gets one message, and a running task links to `Project - <name>`.
- **Bases kanban before Obsidian 1.14.** Open `Projects` with the kanban saved as the choice. Run `npm run test:e2e -- specs/projects/use-bases-kanban.spec.ts -g "the Bases kanban cannot be chosen"`. The TaskChute board opens, no `.base` file is made, and `Project view` is greyed out with `needs Obsidian 1.14`.
- **Bases kanban on Obsidian 1.14.** Partly by code: the spec sets the choice of view itself, also to go back to the board. Skipped on the pinned Obsidian, so first set `TASKCHUTE_E2E_OBSIDIAN_VERSION=1.14.4`. Run `npm run test:e2e -- specs/projects/use-bases-kanban.spec.ts -g "opens a Bases kanban that moves"`. `Projects/TaskChute Projects.base` opens with a column per status, `in_progress` apart from `in-progress`. A dragged card changes `status` in its note. A view name edited in the file is still there after opening again.
- **Not covered yet: create a project without AI.** No spec presses `Create` or `Add project`, so the note, its column, the name prefix and the template are unproven. The closest spec makes one from [a task's picker](./tasks.md).
- **Not covered yet: delete a project from its card.** The [goal tree](./goal-tree.md) spec confirms the same dialog from a tree row, but no spec looks at the board afterwards.
- **Not covered yet: other moves of a card.** No spec moves one within its column, or by its grip with a finger. None checks that a drop leaves the project's screen closed.
- **Not covered yet: the rest of the card and columns.** No spec uses `Open note` or the right-click menu, or sees a `To do` project go to `In progress` when its AI starts.
- **Not covered yet: choose the view, or have Bases off.** No spec picks `Bases kanban` in the settings, or sees the notice and the TaskChute board when the Bases core plugin is off.

## Gotchas

- One of the two tests of `use-bases-kanban.spec.ts` is always skipped. The suite pins Obsidian 1.13.7, which skips the kanban one. With `TASKCHUTE_E2E_OBSIDIAN_VERSION=1.14.4` in the environment the other one is skipped. That version is downloaded on first use. Unset the variable afterwards.
- With a mouse the grip stays hidden, even on hover. The spec drags from the grip's place and from the card's name.
- Give seeded notes an `order`. Cards without one stand below all cards that have one, sorted by name.
- Wait until Obsidian has indexed the seeded notes before you open the board. It reads them when it opens and does not follow later changes made elsewhere.
- The robot's menu asks which AI. `Create with AI` does not ask and starts at once.
