# Today's list

The main screen: the tasks of the day in time slots, with a menu and icons that lead to the other screens. It opens as a tab in Obsidian.

## Sub-features

- Open the list, and come back to the same tab later.
- Slots of the day, with `No time` on top. A row moves by drag, or is selected for a command.
- The menu (☰) and the icons at the top right to the other screens.
- The project of a task, with a link to its note.
- Leave Obsidian's own look and speed alone.

## How to get to it (user POV)

- Press the check mark in the left ribbon (`Open TaskChute`), or run the command `Open TaskChute`.
- Run `Show today's tasks` to set the list back to today, or `Reorganize idle tasks to current slot`.
- On the goal, tree, project and Bot screens, press ☰ (`Open navigation`) and choose `Today`. The tree and the Bots have the icon `Today` at the top right too.
- On the list, ☰ shows `Today`, `Routine`, `Review`, `Log`, `Projects` and `Settings`. `Goals` needs `Enable goal feature`, and `Recipes` needs `Enable recipe feature`.
- At the top right, the icon `Command center` needs AI tasks and Pro, and the icon `Tree` needs `Enable goal feature`. With AI tasks on, `Human` and `AI` beside them choose [whose tasks show](./ai-tasks.md).
- Drag a row by its grip (`Drag to move`), or with a mouse by the row itself. Click a row to select it for `Duplicate selected task`, `Delete selected task` or `Reset selected task`.
- Press 🔗 (`Open project note`) beside the project of a row. A list narrower than 800px shows 📁 and 🔗 without the name, and one under 760px shows neither.
- Under `Advanced settings`, `Section` changes the slots, and `Collapsible time slots` lets a click on a slot's heading fold it.

## Driving it with Playwright

Preconditions: none. Each spec opens the list and makes the notes and settings it needs.

- **Load the plugin.** Open a vault that trusts its plugins. Run `npm run test:e2e -- specs/app/load-plugin.spec.ts -g "loads the plugin outside restricted mode"`. The plugin is loaded and no dialog is up.
- **Find the commands.** Look at what the plugin adds. Run `npm run test:e2e -- specs/app/load-plugin.spec.ts -g "registers its commands"`. Obsidian has exactly the 16 commands the spec lists. It runs none of them.
- **Open the list.** Run the command `Open TaskChute`. Run `npm run test:e2e -- specs/app/load-plugin.spec.ts -g "opens the TaskChute view"`. One tab shows the slots 0:00-8:00, 8:00-12:00, 12:00-16:00 and 16:00-0:00, though there are no tasks.
- **Open it in English and Japanese.** Run the same command in both languages. Run `npm run test:e2e -- specs/app/load-plugin.spec.ts -g "localizes commands and the view"`. The command's name and the word for today on the list follow Obsidian's language.
- **Use the list while notes are still read.** Partly by code: the spec makes two notes, then the log of the day, take until it lets them in. Run `npm run test:e2e -- specs/today/show-tasks-while-notes-are-slow.spec.ts`. In both languages, wide and 390px wide, a line above the list says how many are still read, the tasks that are there can be started, and the others show by name. Pressing a grip brings a notice to wait. After ten seconds the line offers `Read again`, which the spec does not press. A task that comes in moves no row. With no task known, the line says `Reading today's list`.
- **Open a day among a thousand notes.** Opens the list 25 times, reloading the window in between. Run `npm run test:e2e -- specs/today/open-large-day.spec.ts`. Every task of today is there, and a list that opens at once never says that it reads. The times go to `times.json` beside the picture; no limit is set on them.
- **Reload while Obsidian indexes, skipped by default.** First set `TASKCHUTE_E2E_RELOADS` to how many times to reload, such as `40`. Run `npm run test:e2e -- specs/app/reload-while-indexing.spec.ts`. With the plugin on and off, Obsidian's index gets every note. It is a search for a rare stop of the index itself, seen once in 200 reloads with the plugin off. When it stops, the output says which notes it lacks and what the list shows.
- **Not covered yet: move on after `Read again`.** No spec presses it, or checks that tasks of a past slot then move to the current one. `tests/views/taskchute-view/list-in-parts.test.ts` does both.
- **Go between the list and a note.** Press the ribbon's daily note and TaskChute buttons in turn, several times. Run `npm run test:e2e -- specs/app/return-from-ribbon.spec.ts`. Each press puts its own screen in front, and TaskChute is then Obsidian's current tab.
- **Read the menu.** Turn `Enable goal feature` on and off in the settings while the list is open. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "the menu and the way to the tree follow"`. `Goals` comes in between `Log` and `Projects`, the icon `Tree` comes to the top right, and both go away again.
- **Go round the screens.** Press ☰ on the goal screen and the project board, then the icons `Tree` and `Today` at the top right. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "the menu icon beside each screen"`. The goal screen is marked in its menu, a click outside closes the menu, and `Today` shows the list both ways.
- **See the project link.** Start a task whose project has a long name, in a window 1300px wide. Run `npm run test:e2e -- specs/today/show-project-link.spec.ts -g "leaves the link icon clear"`. The name is cut short, and 🔗 stays in its box, left of the start time, with nothing over it.
- **Tap the project link.** Touch on, list 440 to 1100px wide. Run `npm run test:e2e -- specs/today/show-project-link.spec.ts -g "on a touch screen"`. From 760px a tap on 🔗 opens the project's note. At 440 and 600px the project is left out. Up to 900px a tap on the empty part of a row without a project opens nothing.
- **Read the rows down their columns.** Partly by code: the spec sets the list's width and the running times. It makes ten rows, with and without a project, estimate, badges and AI, some running and some done. Run `npm run test:e2e -- specs/today/align-task-rows.spec.ts`. With a mouse and with a finger, from 1680 to 430px, the columns start at the same place in every row and nothing overlaps. With a finger the scrollbar is 5px wide, as on Android. A computer used by touch alone has a wider one, which is not looked at. The passing time and the grip move nothing. A row is one line, and two from 520px down. Below 800px, turning estimates off gives their space to the names. From 800px, check the project name and the column positions on both sides of 1360px and 1560px.
- **Which tab is in front when a screen opens.** For today's list, the goals, the tree and the command center: open the screen and go to another tab while it loads (the spec makes the loading last), open it and stay, open it again, and the same 400px wide. Run `npm run test:e2e -- specs/app/keep-tab-in-front.spec.ts`. A screen that was left stays behind. One that was not is in front, is Obsidian's current tab, has one tab, and takes what is typed.
- **Show the list inside another plugin's screen.** Partly by code: the spec builds a host that makes the list again whenever Obsidian has read the notes. Run `npm run test:e2e -- specs/app/settle-on-view-rebuild.spec.ts`. After 3 seconds one list is shown, made at most 3 times, with at most 3 file changes.
- **Keep Obsidian's styles.** Partly by code: the spec adds an empty `is-hidden` element and turns the plugin off by a call. Run `npm run test:e2e -- specs/app/keep-obsidian-styles.spec.ts`. The element's `display` is the same with the plugin on and off. No other style is compared.
- **Not covered yet: drag a row to another place or slot.** The drag specs move goals, project cards and recipe steps, never a row of this list. The order kept in `TaskChute/Logs/<month>-state.json` is not checked either.
- **Not covered yet: which slot a row is in.** No spec checks that unfinished rows of past slots move to the current one, or that done rows come first. Only a spec for [outside changes](./tco.md) sees a 23:00 task in the last slot. Own slots and folding have no spec. Nor has a row moved to another slot: it should still be there when the list opens again, a routine too, and a copy and its original should not move each other. Only `tests/task-sort/task-sort-slot-overrides.test.ts` checks that.
- **Not covered yet: `Reorganize idle tasks to current slot`.** Only its registration is checked. In the code it moves nothing and shows two notices, one saying it is under construction.
- **Not covered yet: select a row and run a command on it.** The three commands for the selected task are only checked as registered.
- **Not covered yet: come back on the next day.** No spec looks at what an open list shows once midnight has passed, or runs `Show today's tasks`. In the code, a list left open past midnight stays on its old day.
- **Not covered yet: the other ways out.** No spec presses `Routine` or `Review` in the menu, or 🔗 with a mouse.

## Gotchas

- The project's name hides when the list, not the window, is narrower than 800px, and 📁 and 🔗 hide below 760px. Set a wide window, as the first test of `show-project-link.spec.ts` does.
- Unfinished rows move to the slot of the current hour when the list opens. Do not expect a morning task under 8:00-12:00 in the afternoon.
- A new command fails "registers its commands" until its id is in that spec's list.
