# Recipes

A recipe is a reusable way to do a task: when it is done, its steps, its quality checks and its rules. A person sets it on a task, then opens it from the row and ticks the steps while working. Each recipe is a note in `TaskChute/Recipes`.

## Sub-features

- Turn the feature on.
- Make, find, edit and delete recipes.
- Reorder steps and quality checks.
- Set a recipe on a task, edit it from there, take it off.
- Tick the steps from the task's row.

## How to get to it (user POV)

- First turn on `Enable recipe feature` in the plugin's settings, on the page `Advanced settings`, under `Recipes`. It is off by default, and nothing below shows without it.
- Press ☰ on today's list and choose `Recipes`. `Create recipe` makes one, the pencil (`Edit`) and the trash icon (`Delete recipe`) sit on each card, and the arrow (`Open recipe source`) opens the note.
- Press ⋯ (`Task settings`) on a row: `🍽 Set recipe` on a task without a recipe, `🍽 Change or remove recipe` on a task with one.
- Press the recipe icon beside the task's name (`Open recipe`) to see the steps and tick them. Its pencil is `Edit recipe`.
- In the add-task dialog with `AI task` chosen, and in `Edit AI task`, press the `Recipe` row. What the AI then gets is in [AI tasks](./ai-tasks.md).
- No command and no right-click item opens a recipe.

## Driving it with Playwright

Preconditions: each spec turns the feature on by writing the setting, and makes the recipe note and the tasks it needs. No AI runs.

- **Reorder steps on a phone.** In the phone layout, open ☰, `Recipes`, then the pencil. Drag a step by its grip with a finger, up and back down, then swipe over the step boxes. Run `npm run test:e2e -- specs/recipes/reorder-steps.spec.ts`. Step 4 moves to place 2 and back to place 4, and the dialog does not scroll. The swipe scrolls the dialog and leaves the order alone. Nothing is saved.
- **See where `Add step` stands.** Open the editor from the pencil. Run `npm run test:e2e -- specs/app/add-row-to-list.spec.ts -g "in the Actions dialog and in the recipe editor"`. It is as wide and as high as the step boxes above it. The same test looks at the [Actions](./actions.md) dialog.
- **Edit the recipe of a task.** Choose `Change or remove recipe` in ⋯, press `Add step`, type a step and press `Save`. Run `npm run test:e2e -- specs/today/set-recipe-on-task.spec.ts -g "saving rewrites the recipe"`. The dialog `Edit recipe` opens with the name, the definition of done and both steps, and the buttons `Remove recipe`, `Cancel`, `Save`. The recipe note then holds the new step.
- **Take the recipe off a task.** Press `Remove recipe` in that dialog. Run `npm run test:e2e -- specs/today/set-recipe-on-task.spec.ts -g "takes the recipe off the task"`. The dialog closes, the icon leaves the row and `recipe` leaves the task note. The recipe note is still there.
- **Edit from the row's icon.** Press the recipe icon, then the pencil in the popover. Run `npm run test:e2e -- specs/today/set-recipe-on-task.spec.ts -g "opens the same dialog without Remove recipe"`. The dialog `Edit recipe` has only `Cancel` and `Save`.
- **A recipe changed elsewhere meanwhile.** Open ☰, `Recipes`, then the pencil. The spec changes the note on the disk. Change a step and press `Save`. Run `npm run test:e2e -- specs/app/keep-what-changed-elsewhere.spec.ts -g "a recipe: a step changed in both"`. The note keeps the other step, a notice says `This was changed elsewhere, so nothing was saved.`, and the dialog stays with the typed one. Put the step back, fill in the definition of done and press `Save` again. The note has it, with the step and the name from elsewhere.
- **Open the picker.** Choose `Set recipe` in ⋯ on a task without a recipe. Run `npm run test:e2e -- specs/today/set-recipe-on-task.spec.ts -g "still opens the picker"`. The dialog `Set recipe` has the search box and no `Remove recipe`. The spec stops there.
- **Not covered yet: setting a recipe on a task.** No spec picks one in the search box, or makes one with `Create a new recipe`, and saves. The picker spec only opens the dialog. The `Recipe` row of an AI task's dialog is not pressed either.
- **Tick the steps, then rename the running task.** Partly by code: the spec renames the note through Obsidian's API. Press ▶, press the recipe icon and tick a step. After the rename, tick the other one and restart Obsidian. Run `npm run test:e2e -- specs/recipes/rename-running-note.spec.ts`. Both ticks are there each time. `recipeProgress` in `TaskChute/Logs/<month>-state.json` has them once, under the task's ID, and the first keeps its time.
- **Not covered yet: the rest of the popover.** No spec takes a tick back or reorders steps there. Only unit tests cover the popover when ticks cannot be changed, as with `There are two records of these checks.`
- **Not covered yet: making, finding and deleting a recipe on the recipes screen.** `specs/docs/take-docs-screenshots.spec.ts` fills in a new recipe for a picture and never saves it. Nothing checks the search box, `Open recipe source`, `Delete recipe` (which also takes it off its tasks), or the messages for a missing name or empty content.
- **Not covered yet: reordering with a mouse or the keyboard, and saving the new order.** The phone spec is the only one that drags. Alt+↑ and Alt+↓ on a grip, and moving quality checks, have no spec.
- **Not covered yet: removing a step, and leaving with unsaved changes.** No spec presses `Remove step`, edits the name, the quality checks or the rules, or answers `Discard your unsaved changes?`.
- **Not covered yet: the `Enable recipe feature` switch.** Every spec writes the setting. `specs/tree/browse-goal-tree.spec.ts` checks that ☰ lists `Recipes` once it is on.

## Gotchas

- `Change or remove recipe` edits the recipe itself, so every task that uses it changes. To give the task another recipe, remove this one, then use `Set recipe`.
- `Save` closes the dialog only when it was opened from ⋯. From the popover's pencil or from ☰ it goes on to the list of recipes.
- Ticks belong to one task on one day. They are kept in the month's state file, never in the recipe note, and the row shows no count.
- Touch drags must be real touch input, as in the phone spec. Made-up pointer events skip the browser's choice to scroll. Let the dialog stop sliding before you measure a row.
- Two grips share a class: `.recipe-step-drag-handle` is in the dialog and in the popover. Look inside the one you mean.
