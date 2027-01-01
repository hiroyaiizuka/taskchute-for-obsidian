# Project screen

One project has a screen of its own. It shows the project's tasks as cards in four columns, its files, comments, AI rules and memory, and linked goal. Moving a card starts, stops or undoes the task's timer.

## Sub-features

- Cards in `To do`, `Today`, `In progress` and `Done`, moved by dragging, with `Undo` for a card put back.
- A card's dialog: state, note, record, comments and AI chats. Another dialog asks for the times of a task that was not timed.
- `Project comments`, off until its switch is on, and comments on tasks that land in the project note.
- The `Outputs` tab: files of the project, its tasks and its chats.
- `Rules & memory` (Pro only) shows the project's [AI instructions and memory](./project-instructions.md). `Goal` shows the linked goal, its purpose and success line.

## How to get to it (user POV)

- Open ☰ on today's list or another TaskChute screen, choose `Projects`, then click a card of the [project board](./project-board.md). The setting `Project view` must be `TaskChute board`. There is no command. A tab that already shows the project is used again.
- With AI tasks on, press `Command center` on today's list or the tree, then click a project on the left. See [Bots](./bots.md). Its `More` menu opens `Tasks` with `View details`, or a section of `Rules & memory` with `Open rules` or `Open memory`.
- In the project conversation, look for `Threads` on the right. In a narrow pane, press `Threads` to open the drawer. Choose a project with threads in `Ready to review` and `Resolved`. Both groups start closed. Click each heading or focus it and press Enter or Space, open a thread, then press `Back to list`. Check that a refresh keeps the groups you opened or closed.
- Leave focus on a heading while another thread changes. Check that focus and the fold stay on that heading. Move a focused working thread into the closed review group. It should open to show the thread. Move focus elsewhere and refresh. The group should close again.
- Choose `Tasks`, `Outputs`, `Rules & memory` (Pro only) or `Goal`. The goal banner at the top hides while `Goal` is open. Click a task card for its dialog. For comments, turn on `Show the comment button on projects` in the plugin's settings, `Advanced settings`, then press the round `Comments` button at the bottom right. After an update it is already on if a project had comments.
- To comment on a running task from today's list, press 💬 on its row. See [Comments](./comments.md).

## Driving it with Playwright

Preconditions: `projectsFolder` is set. A task belongs to the project by its `project` link. Specs that press ▶ on an AI task or open chats use the synthetic Claude CLI.

- **Move a card.** Drag a card of today to `In progress`, `Done`, then `To do`. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "moving one works its timer"`. `TaskChute/Logs/running-task.json` gains the task, then loses it. Stopping opens the completion dialog. In `To do` the task note no longer has today's date. A routine is refused there with `Not for a routine`. The linked goal and its purpose stand above the cards.
- **Finish a task that was not timed.** Drag a card from `To do` to `Done`, cancel once, then enter both times and press `Mark as done`. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "not timed is done with the times given"`. Cancelled, the card stays. Saved, it shows `Started 00:00` and today's list has it done.
- **Take a move back.** Put a running card, then a finished one, back to `To do` and press `Undo`. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "can be returned with its timer"`. The timer goes on from its first start. The finished card has its stars and comment again.
- **Use a card's dialog.** Change `Status`, add, delete and bring back a comment, finish the task, then press `Open note`. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "a card opens on its state"`. The timer follows `Status`, the added comment is in the project note, the card counts it (💬), and the comment written when done is shown.
- **Follow a link in the note.** Click a link inside the dialog. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "a link in the note opens"`. The dialog closes and the linked note is the active file.
- **Comment on the project.** Partly by code: the spec writes the setting instead of using its switch. Press the round button, write, delete, `Undo`, then switch to `Today`. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "round button opens the comments"`. The project note has the 💬 line with its time. A comment written when a task was done is listed too and opens that task. A comment under `Today` is also on today's list.
- **Show and hide the comment button.** Turn its switch on, post, start another text, then turn it off and on. Run `npm run test:e2e -- specs/projects/project-comments.spec.ts -g "keeps a post and draft"`, then `npm run test:e2e -- specs/projects/project-comments.spec.ts -g "inside the command center"`. The button goes and comes at once, on the project screen and in the Command center. The post and the unsent text are still there. `Comments for the day` changes only whether `Today` is offered.
- **Update from a version without the switch.** The spec puts older settings and notes into the vault. Run `npm run test:e2e -- specs/projects/project-comments.spec.ts -g "an unset switch stays off"`, then `npm run test:e2e -- specs/projects/project-comments.spec.ts -g "keeps the button only until"`. Without earlier project comments the button stays hidden. With them it is there until it is switched off, also after a restart.
- **Comment on a running task.** On today's list, add, edit and delete comments, then finish the task and comment again. Run `npm run test:e2e -- specs/projects/record-comments-in-project-note.spec.ts -g "post-execution comment to the linked"`. The project note's log holds each remaining comment once, under the day and the task, and the last one with `✓`.
- **Comment without a project, or delete the only comment.** Run `npm run test:e2e -- specs/projects/record-comments-in-project-note.spec.ts -g "does not touch project notes"`. A task without a project leaves the note as it was. Deleting the only comment takes the task and the day out of the log and leaves the log heading.
- **Look through the outputs.** Open `Outputs`, pin a file, filter by `Images and files`, open a file. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "the pinned ones on top"`. Each row says where the file was found. The pinned one is under `Pinned` and in `pinned` of the project note. A link the spec adds to the note shows by itself.
- **See what an AI task made.** Press ▶ on an AI task of the project, then open `Outputs` and the task's card. Run `npm run test:e2e -- specs/projects/project-chats.spec.ts -g "is on top of the materials"`. The file reads `Made by Claude Code` and the filter `Made by AI` keeps it. The dialog has a button with the chat's result that opens the chat, and says `Running` while it answers. `TaskChute/AI/Chats` has one file without the reply's text.
- **See a chat of another computer.** The spec writes the chat's file into the vault, as a sync would. Run `npm run test:e2e -- specs/projects/project-chats.spec.ts -g "a chat of another computer is listed"`. The project's tab and `All` in the [chat list](./ai-history.md) show it with `Another computer`. It opens without an input, and its file opens from there.
- **Use a narrow pane.** Hold a card at the right edge. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "in a narrow pane the columns scroll"`. The columns scroll sideways to `Done`, and a drop on `In progress` starts the task.
- **Use a phone.** Drag a card by its grip with touch events. Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "a card moves by its grip"`. The grip is visible and the task runs.
- **Open it beside another plugin.** Run `npm run test:e2e -- specs/projects/project-screen.spec.ts -g "adds to the header of every tab"`. The spec imitates a plugin that adds to every tab's header. The cards and the added element are both there.
- **Open project tabs from the Command center.** Pin `Newsletter` in `More`. Open its memory and goal, then the rules and goal of `Course site`. Use `View details` and `Outputs`. Delete `Newsletter` and open the other project's memory. Partly by code: the spec edits the memory and reads the saved pins. Run `npm run test:e2e -- specs/projects/open-project-tabs-from-menu.spec.ts -g "menu pins a project to the top"`. `Newsletter` comes first, shows empty sections without creating its AI folder and loses its pin on deletion. The other project shows its rules, memory, goal, four task columns and linked output. The memory updates without losing the scroll position.
- **Keep pins through a rename.** Partly by code: the spec saves two pins, reloads the plugin, renames one project and deletes and recreates the other before either screen opens. Run `npm run test:e2e -- specs/projects/open-project-tabs-from-menu.spec.ts -g "pins follow renames"`. Both pins load. Only `Projects/Renamed.md` remains in the saved `pinnedProjects`.
- **Open a goal without Pro.** From `Projects`, open `Course site` and press `Goal`. Run `npm run test:e2e -- specs/projects/open-project-tabs-from-menu.spec.ts -g "without Pro, the project screen"`. The tabs are `Tasks`, `Outputs` and `Goal`. The purpose and success line appear.
- **Not covered yet: the buttons inside the tabs.** No spec presses `Set goal` or `Open goal screen` in `Goal`, checks the hidden goal banner, presses `Edit rules`, `Open note` or `Edit in note` in `Rules & memory`, or chooses `Unpin` in the project menu.
- **Not covered yet: Threads.** No device spec checks the drawer, group counts and folds, keyboard focus on refresh, opening a thread and going back, answering a question, pinning or resolving. Check the touch targets for adjacent `Resolve` buttons and that pressing a timestamp opens the thread on desktop.
- **Not covered yet: the buttons at the top.** No spec presses the goal's name, `Edit`, `More` (`Open note`, `Delete`) or `Add task` here. `Talk` is in [Past and listed chats](./ai-history.md).
- **Not covered yet: other moves, and the filter `Tasks shown as done`.** No spec drops a card on `Today`, starts a finished one again, moves an AI task or enters wrong times. Unit tests check the date for `Today`, the wrong times and the filter's days.
- **Not covered yet: the rest of `Outputs`, and the dialog and comments on a phone.** No spec uses the filter `Notes` or `Show more`, or lists a file found through a property or the project's AI folder. The phone spec only moves a card.

## Gotchas

- Make the window 1440 wide before dragging. In a narrow pane `Done` lies outside it.
- A dropped card stays where it was dropped for up to 15 seconds, even if the records say otherwise. Check the log or the note too.
- `Done` shows only tasks started today until its filter is changed. The dialog's comment input is there only while the task runs, and never for an AI task.
- The screen says `Outputs`. Test titles and selectors say "materials" (`data-tab="materials"`).
- The switch to `Today` in the comments needs the setting `Comments for the day`. `record-comments-in-project-note.spec.ts` uses Japanese screens, so its log heading is `## ログ`.
- Two tests enter 00:00 to 00:01 as the times. They fail in the first minute after midnight.
