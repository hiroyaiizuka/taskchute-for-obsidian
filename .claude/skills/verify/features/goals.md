# Goals

A person writes down what the work is for. Each goal is one note, and the goals screen lists them all and edits the chosen one.

## Sub-features

- Create a goal, with a parent goal and a due date.
- See every goal in a nested list, open and close its branches, and drag a goal to another place.
- Edit a goal's name, parent, due date, purpose, success line and notes, or delete it.
- Use the screen on a phone, one pane at a time.

## How to get to it (user POV)

- First turn on `Enable goal feature` in [the settings](./settings.md). It fills in `Goal files location` when that is empty.
- Open the screen: ☰ on today's list or beside another screen's heading, then `🎯 Goals`. Or run the command `Open goals`.
- Open it at one goal: ⋯ or right-click on a goal in [the tree](./goal-tree.md), then `Goal details`. Or press the goal's name on the [project screen](./project-screen.md).
- Create: the button `Create goal` on the goals screen or in the tree, `+` on a goal in the tree, or the command `Create goal`. The goal picker of [a task](./tasks.md) can create one too. `Create with AI` is in [Work on a goal or project with AI](./goal-sessions.md), as is `Brainstorm with AI`.
- Change only the parent: open the goal's note, then run the command `Change parent goal`.
- Delete or open the note: ⋯ or right-click on a goal in the list, or ⋯ beside its name.

## Driving it with Playwright

Preconditions: goals are on and the goal folder is `Goals`. Each spec sets both and makes its own goals.

- **Goals off.** Ask for `Create goal` in a new vault. Run `npm run test:e2e -- specs/goals/create-goal.spec.ts -g "goals are off by default"`. The setting is off and the command is not available. The spec looks at no screen. The ☰ menu without goals is checked in [Goal tree](./goal-tree.md).
- **No goal folder.** Run `Create goal` with goals on and no folder. Run `npm run test:e2e -- specs/goals/create-goal.spec.ts -g "points to the settings"`. A notice asks for a folder, and the dialog does not open.
- **Create goals under each other.** Partly by code: the spec renames the parent note and turns goals off by direct calls. Fill in the dialog three times, picking a parent. Run `npm run test:e2e -- specs/goals/create-goal.spec.ts -g "makes a templated note"`. `Goals/Goal - <name>.md` has the headings Purpose, Success line and Notes, plus `status`, `due` and `parent_goal`. `Change parent goal` does not offer the goal itself or one below it. The link follows the rename, and links stay when goals are off.
- **Create in the phone layout.** Run `npm run test:e2e -- specs/goals/create-goal.spec.ts -g "phone layout too"`. The dialog works there and the note has `status: todo`.
- **Read the list and a goal.** Open ☰, choose Goals and click two goals. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "lists every goal"`. The list shows `3 goals`, the child one level in and the due date. The right side shows the values of the note.
- **Edit and rename.** Change the purpose, success line, due date and parent, then type a new name and press Enter. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "changing a field writes"`. Each value is in the note. After Obsidian's question about links, the child goal and the project link to the new name.
- **A text changed elsewhere meanwhile.** Type in a field. The spec then changes the note on the disk, as a sync would. Leave the field. Run `npm run test:e2e -- specs/app/keep-what-changed-elsewhere.spec.ts -g "a goal's text"`. The note keeps the other change, a notice says `This was changed elsewhere, so nothing was saved.`, and the typed text stays in the field, also after a look at another goal. The other fields are saved all the same. `Show the latest` under the field brings the note's text, and so does typing the old text back.
- **Close a branch and drag.** Press a goal's arrow, then drag goals with the mouse. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "a drag moves one"`. The child hides and comes back. Dropping on the middle of a goal writes `parent_goal`, dropping on its top edge writes `order`, and dropping a goal back on itself moves nothing.
- **Drag while notes change.** Partly by code: the spec makes and edits notes while the mouse holds a goal. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "stays in the hand while notes change"`. The goal stays held and its line stays. Let go, it lands there, the goal made meanwhile shows up, and what was written in the other note is kept.
- **Scroll the list.** Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "scroll apart"`. With 40 goals the list moves and the details stay.
- **Delete.** Use ⋯ and right-click in the list, then ⋯ in the details. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "deleted from the list"`. A dialog asks first and Cancel keeps the goal. After Delete the note is gone, the child loses its parent and another goal is shown.
- **Go to the tree and back.** Press `Show the tree`, then ⋯ and `Goal details` on another goal. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "lead to each other"`. The tree has the goal in view, and the goals screen comes back at the other goal.
- **Move between screens.** Use ☰ beside each heading. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "beside each screen"`. Goals is marked in the menu, and Projects and Today open from it. The tree and today's list then lead to each other by the icons at the top right.
- **On a phone.** Open a goal far down the list and press `List`. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "list keeps its place"`. The list is where it was. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "keeps its label"`. The parent field of an open goal shows its label.
- **Not covered yet: `Create goal` on the goals screen, and what opens after creating.** The specs use the command, or the button in the tree. None checks that the new goal is shown.
- **Not covered yet: the command `Open goals`, saving `Change parent goal`, `Open the note`, and the goal's name on the project screen.** One spec only checks that the commands exist, and one opens the parent dialog and cancels. That `Change parent goal` saves nothing when the parent changed elsewhere meanwhile is left to a unit test.
- **Not covered yet: clearing a parent or due date, and an empty or taken name.** The specs change the fields to new values only.
- **Not covered yet: the list by keyboard or finger, the screen with no goals, and editing, moving or deleting on a phone.** The drag spec uses a mouse, and the phone specs only open a goal.

## Gotchas

- New notes get the file name prefix `Goal - `. The screens show the name without it.
- Text is saved when the field is left, dates and parents at once. Leave the field, then poll the note. On this screen only text is compared with the note first. Of dates and parents, the last one chosen here stays. `Change parent goal` and `Edit` in the tree do compare.
- Text that could not be saved because the note changed elsewhere is in no file. It is gone when Obsidian closes or the plugin is loaded again.
- A wide pane shows the first goal before anything is clicked. When the pane, not the window, is 560px wide or less, the list and the details take turns, and both stay in the page. Check what is visible.
- The specs set the goal settings in memory only. The switch to the phone layout reloads the plugin, so set them after it.
- After a rename the test vault asks whether to update links. Press `Just once`, or the other notes keep the old name.
