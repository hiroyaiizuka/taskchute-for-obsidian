# Narrow panes and phones

The screens fit a narrow pane beside a note, and the plugin also runs in Obsidian on a phone or tablet. This file is an index: every check of a narrow or phone layout, one bullet per screen.

## Sub-features

- Narrow: a screen drops columns, stacks them or shows one part at a time, by the width of its own pane.
- Phone and tablet: larger buttons, drawers, dragging by a grip with a finger, no AI tasks.
- The phone's keyboard: the list of past task names stays above it.

## How to get to it (user POV)

- Narrow on a computer: drag the border of a pane or sidebar, split the pane, or make the window small.
- Phone or tablet: open the vault in Obsidian's mobile app. The screens open from the same commands, the same ☰ menu and the same icons at the top right.
- Phone layout on a computer: run `app.emulateMobile(true)` in Obsidian's developer console, and `false` to go back. It reloads the window. The specs call `turnOnMobileLayout` (`tests/e2e/helpers/reloadWindow.ts`), which first lets Obsidian finish saving its settings.

## Driving it with Playwright

Preconditions: each spec sets its own size and layout. After a change to shared CSS run them all. The linked file has the rest of each screen.

- **[Today's list](./today-list.md): a finished task's 💬.** 390 px, touch on. Start and stop a task, then press where the empty 💬 is. Run `npm run test:e2e -- specs/today/write-comments.spec.ts -g "on a phone a done"`. The 💬 is not visible, and the completion dialog opens.
- **[Today's list](./today-list.md): columns, wide to narrow.** Partly by code: the spec sets the list's width, from 1100 to 430px, with a mouse and with touch. Run `npm run test:e2e -- specs/today/align-task-rows.spec.ts`. Every row starts its columns at the same place, and nothing overlaps. From 520px down a row has two lines.
- **[Today's list](./today-list.md): the project of a row.** 440 to 1100px, touch on. Run `npm run test:e2e -- specs/today/show-project-link.spec.ts -g "on a touch screen"`. From 760px a tap on 🔗 opens the project's note. Narrower, the project is left out.
- **[Add a task](./tasks.md): past names above the keyboard.** Partly by code: the spec opens the list and fakes the keyboard's height. 390 px and 820 px. Run `npm run test:e2e -- specs/today/select-task-suggestion.spec.ts`. The last of 15 names can be reached and tapped, and it fills the name box.
- **[Task menu](./tasks.md): pick a goal.** Mobile layout, no size set. Run `npm run test:e2e -- specs/today/link-task-to-goal.spec.ts -g "in the phone layout"`. The goal is in the task's note.
- **[Goals](./goals.md): create one.** Mobile layout, no size set. Run `npm run test:e2e -- specs/goals/create-goal.spec.ts -g "phone layout too"`. The goal's note has `status: todo`.
- **[Goals](./goals.md): list and details in turn.** 390 px. Run `npm run test:e2e -- specs/goals/edit-goal.spec.ts -g "on a phone"`. The parent field shows its label. After `List`, the list is where it was.
- **[Goal tree](./goal-tree.md): open it.** Mobile layout, no size set. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "phone layout too"`. The goal's row is visible.
- **[Goal tree](./goal-tree.md): the filter.** 390 px. Run `npm run test:e2e -- specs/tree/filter-tree.spec.ts -g "on a phone"`. The filter icon and its panel stay inside the screen, and a choice can be pressed.
- **[Project screen](./project-screen.md): narrow.** Window 900 px. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "in a narrow pane the columns scroll"`. Each of the four columns is at least 240 px wide. They scroll sideways under a held card, and a drop on `In progress` starts the task.
- **[Project screen](./project-screen.md): phone.** 412 px, touch on. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "a card moves by its grip"`. The grip shows without hovering, and a card dragged by it to `In progress` starts the task.
- **[Recipes](./recipes.md): reorder steps.** 412 px, touch on. Run `npm run test:e2e -- specs/recipes/reorder-steps.spec.ts`. A drag by the grip moves the step and does not scroll the dialog. A swipe over the step boxes scrolls it and moves nothing.
- **Dialogs and the [project board](./project-board.md): nothing runs off the side.** 390 px. Run `npm run test:e2e -- specs/app/add-row-to-list.spec.ts -g "nothing runs off the side on a phone"`. The buttons of the Actions dialog, the recipes and the board are inside the screen, and the × of a recipe step takes a press 16 px to either side.
- **[AI chats](./ai-chat.md): narrow and wide.** Partly by code: the spec sets the sidebar's width. 320 px and 720 px. Run `npm run test:e2e -- specs/ai-pane/chat-with-ai.spec.ts -g "narrow, the pane shows the list"`. Narrow shows the list or the chat, wide shows both.
- **[Bots](./bots.md): narrow.** Window 1280 px, then 800 px. Run `npm run test:e2e -- specs/bots/talk-with-a-bot.spec.ts -g "the rest is a drawer"`. The right column becomes a drawer with `Close`, and no button of the chat or the card is cut off.
- **[Log](./log.md): a narrow table.** Partly by code: the spec sets the table's box to 560 px and writes full ratings into it. Run `npm run test:e2e -- specs/today/edit-and-delete-comments.spec.ts -g "the log table keeps headings"`. Headings stay on one line, and the rating columns keep their width.
- **[License](./license.md): no offer of Pro.** Mobile layout, no size set. Run `npm run test:e2e -- specs/settings/upgrade-to-pro.spec.ts -g "on a phone, no upgrade prompt"`. The add-task dialog has no choice of task type, and neither it nor `⚡ Actions` offers Pro.
- **Not covered yet: the rest of today's list when it is narrow.** No spec checks the columns of a row below 430px (those at 390 px only start and stop a task, press 💬 or add a task), or presses a time or an estimate in a narrow list. Nor does one open the comment panel under a row, or the day's comments as a drawer on a phone.
- **Not covered yet: the rest of the project board.** On a phone only its width and `Add project` are checked. No spec moves a card there or looks at the heading.
- **Not covered yet: screens with no phone or narrow check at all.** [Another day](./dates.md), the box of [estimates](./estimates.md), [routines](./routines.md), [reminders](./reminders.md), [review](./review.md), [settings](./settings.md), [backups](./backups.md) and [terminals](./terminal.md). Bots and the log have none on a phone, and goals and the goal tree none in a narrow pane on a computer.

## Gotchas

- The emulation is not a phone or tablet. It is desktop Obsidian with the mobile layout: no software keyboard, no iOS or Android browser engine, and touch only where a spec sends it. Say so in your report.
- `.github/workflows/ios-autocomplete-e2e.yml` runs `tests/ios-sim/` in an iPhone and an iPad mini simulator. It covers one thing: with the real iOS keyboard open, the last past name in the add-task dialog can be scrolled to and tapped, also after an iPad is rotated. It loads that dialog and `styles.css` in a test page, not Obsidian.
- Obsidian picks phone or tablet by the window's size. Where no size is set, the spec waits only for `is-mobile`, so it does not prove the phone layout. Set the size and wait for `is-phone`.
- Switching the layout reloads the plugins. Wait for the plugin, then write settings and open screens.
- `emulateMobile` leaves `(hover: none)` false. Turn on touch emulation for CSS that depends on it.
- Most screens follow the width of their pane, not of the window. An open sidebar changes the result.
