# Goal tree

One screen shows the way from the top goals down to projects and today's tasks. A person can add, change, move and delete things right on its rows.

## Sub-features

- Open the tree and read its rows.
- Create, edit, reorder and delete goals.
- Add a task to a project, and edit or delete the project.
- Put a task on today or take it off, and set its day and state.
- Filter by state, today's list and whose task, on a phone too.

## How to get to it (user POV)

- First turn on `Enable goal feature` in the settings of TaskChute Plus, under `Goals`. Without it the button and the command are not there.
- At the top right of today's list or the Bots, press the icon `Tree`. The ☰ menus do not have it.
- Run the command `Open tree`, or press `Show the tree` on the [goals screen](./goals.md).
- On a row, use its buttons: + on a goal or project, ☀ on a task, ⋯ on all three. Right-click opens the ⋯ menu. The AI button is in [another file](./goal-sessions.md).
- At the top right, press `Filter` (an icon) or `Create goal`. The icons `Today` and `Command center` there lead to the other two screens.

## Driving it with Playwright

Preconditions: each spec turns goals on by a setting and makes its own notes in `Goals` and `Projects`. `browse-goal-tree.spec.ts` also sets the filter to show done rows.

- **See the way to it.** Turn `Enable goal feature` on in the settings window, then off. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "the menu and the way to the tree follow"`. The icon `Tree` comes to the top right of today's list and `Goals` into its ☰ menu, then both go.
- **Read the rows and change a task.** Open the child goal and its project, press ☀ on another task twice, then right-click a task and choose `Edit`. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "leads from the top goal"`. The goal shows its due date, the closed project `In progress` and `Tasks 1`, and the task `☀ Today`. ☀ writes today into `target_date` and takes it out again. The dialog writes the picked day and `status: done`. A click on the name opens the note.
- **Edit a goal.** Choose `Edit` in ⋯ or by right-click. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "edit its parent"`. The goal's note gets the new `parent_goal` and `due`, and its row moves. A linked project and one made in the dialog both get the `goal` link.
- **A goal or a task changed elsewhere meanwhile.** Choose `Edit` and pick another date. The spec then changes the note on the disk. Press `Save`. Run `npm run test:e2e -- specs/app/keep-what-changed-elsewhere.spec.ts -g "a goal and a task edited in the tree"`. With the date changed in both, the note keeps the other date, a notice says `This was changed elsewhere, so nothing was saved.`, and the dialog stays with the picked one. With only the state of the task changed in the dialog, the note gets `status: done` and keeps the date from elsewhere.
- **Drag a goal.** Drop a row on the edge of another, then on its middle. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "reorders it"`. A line, or a frame around the new parent, shows where it lands. The notes get `order` or `parent_goal`. A goal cannot go under its own child.
- **Create a goal.** Press + on a goal and name the new one. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "right under it"`. `Goals/Goal - <name>.md` links to the parent, which opens to show it. `Create goal` at the top opens the same dialog with no parent.
- **Delete a goal.** Cancel once, then confirm. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "moves its children up"`. The dialog counts child goals, projects and tasks. The note is gone, the child goal has the upper parent, and the project and task stay without the link.
- **Work on a project row.** Press + and name a task, open `Edit`, then choose `Delete`. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "adds a task linked to it"`. The task's note has the `project` link and its row shows. `Edit` opens the project's dialog, which is closed unsaved. After the delete the project's note is gone and its tasks stay without the link.
- **Check buttons and heading.** Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "not only under the mouse"` and `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "size and margins"`. The three buttons are there on a row the mouse is not on. The heading has the size and margins of the project board's.
- **Open it empty or full.** Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "explains how to make one"` and `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "hundred goals"`. With no goals it says `No goals yet.` and keeps `Create goal`. With 100 goals the first row shows within 3 seconds, pressing the icon `Tree` included.
- **Go to the goals screen and back.** Press `Show the tree`, then ⋯ and `Goal details` on another row. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "lead to each other"`. The tree opens down to the goal, with its row in view. The goals screen then has the other goal selected.
- **Plan today with the filter.** Choose `Not on today`, then press ☀ on both tasks left. Run `npm run test:e2e -- specs/tree/filter-tree.spec.ts -g "opens on what is not done"`. Done rows are hidden at first and the icon is lit. Each task leaves the tree with a notice, and the first one's note has today's date. `Clear all` brings back all six rows.
- **Keep the filter.** Partly by code: the spec turns the plugin off and on by a call instead of restarting Obsidian. Run `npm run test:e2e -- specs/tree/filter-tree.spec.ts -g "keeps the filter across a reload"`. The choices are in the plugin's `data.json` and are still on in the panel.
- **Press the chips and close the panel.** Run `npm run test:e2e -- specs/tree/filter-tree.spec.ts -g "chips toggle on and off"`. The rows follow the chips of state, today's list and whose task. Escape, a click elsewhere and the icon each close the panel, and the choices stay.
- **Use it on a phone.** Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "phone layout too"` and `npm run test:e2e -- specs/tree/filter-tree.spec.ts -g "on a phone"`. The goal's row shows. At 390 px wide the filter icon and its panel stay on the screen, and a chip can be pressed.
- **Not covered yet: drag a project or a task.** Only goals are dragged, and only with a mouse. No spec makes a subtask, moves a row to another goal or project, or drags by the grip with a finger.
- **Not covered yet: the rest of a task's menu.** No spec chooses `Delete`, `☀ Put on today` or `Take off today` there, or picks `No date` in `Edit`. Routine rows, which have no ☀, are not made either.
- **Not covered yet: a goal's parent, state or projects, or a task's state, changed elsewhere while its dialog is open.** Unit tests look at the goal's parent. No test looks at a task whose state changed elsewhere, or at a project that was linked to another goal meanwhile.
- **Not covered yet: save a project from its row, and see the tree with goals off.** The spec closes the project's dialog unsaved. Other screens save it, see [project instructions](./project-instructions.md). With goals off, `specs/goals/brainstorm-with-ai.spec.ts` sees that a message shows, but not its words. Nothing opens the tree with a missing goal folder.

## Gotchas

- A fresh vault opens on `To do` and `In progress`. A row that turns done leaves the tree unless the filter shows it.
- Child goals and projects start closed. Open them before you look for a row below.
- A task whose note was made today gets tomorrow's date, not an empty one, when it is taken off today.
- The tree redraws a moment after a note changes. Wait for the row, and poll the note. The 3 seconds for 100 goals can fail on a loaded machine.
