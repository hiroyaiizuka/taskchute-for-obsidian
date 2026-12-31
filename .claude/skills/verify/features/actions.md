# Actions of a task

A person gives a task actions that run by themselves when it starts: open pages, or start an AI task. A ⚡ on the row shows that the task has some.

## Sub-features

- Set the actions in the Actions dialog, from the menu or the ⚡.
- Open a page in Obsidian, beside the list, or in the default browser.
- Start an AI task for today along with the person's own.
- Set the same actions while editing a routine.

## How to get to it (user POV)

- Run the command `Open TaskChute`, press ⋯ (`Task settings`) on a row and choose `⚡ Actions`. Once a task has an action, pressing ⚡ on its row opens the same dialog.
- In the dialog, choose `Open URL` or `Start AI task`. A URL has a second choice: `Open in Obsidian`, `Open in Obsidian (split right)` or `Open in default browser`. `Add action` adds a line, ✕ (`Remove`) takes one out.
- Press ☰, choose `Routine`, then the pencil (`Edit`) of a [routine](./routines.md). The same fields stand under `⚡ Actions`. The dialog behind 🔄 on a row does not have them.
- The actions run when the person starts the task: ▶️, `Start` in the right-click menu, ☑️ on a finished row, or a card moved to `In progress` on the [project screen](./project-screen.md).
- `Start AI task` needs what [AI tasks](./ai-tasks.md) need: the desktop app, Pro and `Enable AI tasks`. Without them it reads `Start AI task (unavailable)`.
- To see web pages inside Obsidian, turn on Obsidian's own core plugin `Web viewer`.

## Driving it with Playwright

Preconditions: each spec writes its task notes, most with `task_actions` already in them. `open-action-page-beside-list.spec.ts` serves its own pages and turns the Web viewer on or off by code. The AI is the synthetic Claude CLI.

- **Set an action from the menu.** Choose `⚡ Actions` in ⋯, type a link without `https://`, press `Save`, correct it, choose `Open in default browser`, save. Run `npm run test:e2e -- specs/today/run-task-actions.spec.ts -g "dialog saves the actions to the note"`. The dialog opens on one empty line with the cursor in it. The wrong link turns red and the dialog stays. Then `task_actions` in the note holds one `open_url` with `open_in: browser`, the empty line is left out, and the row gets ⚡.
- **See where the add button stands.** Press ⚡ on a task with two links. Run `npm run test:e2e -- specs/app/add-row-to-list.spec.ts -g "in the Actions dialog and in the recipe editor"`. It lines up with the rows above it, and a ring shows around it, the × and `Save` when the keyboard is on them.
- **Change it from the ⚡.** Press ⚡ on the row and choose another place to open. Run `npm run test:e2e -- specs/today/run-task-actions.spec.ts -g "opens the same Actions dialog"`. The dialog shows the saved link and the note gets the change. The task stays idle and no page opens.
- **The actions changed elsewhere meanwhile.** Choose `⚡ Actions` in ⋯ and type another link. The spec then changes the link in the note on the disk. Press `Save`. Run `npm run test:e2e -- specs/app/keep-what-changed-elsewhere.spec.ts -g "an AI task's settings and a task's actions"`. The note keeps the other link, a notice says `This was changed elsewhere, so nothing was saved.`, and the dialog stays with the typed one. In the code the lines of the dialog are compared as one, so another line changed elsewhere stops the save too.
- **Another note takes the name meanwhile.** Partly by code: with the dialog open, the spec deletes the note and makes another one of the same name. Press `Save`, then set an action on another task. Run `npm run test:e2e -- specs/today/duplicate-and-delete-task.spec.ts -g "refuses to overwrite a replacement note"`. The dialog stays with the typed link and says `Could not verify the task note. No changes were saved.` The new note is as it was. The other task gets its action and ⚡.
- **Open a page and start an AI task.** Press ▶️ on a task with both actions. Its AI task is dated tomorrow. Run `npm run test:e2e -- specs/today/run-task-actions.spec.ts -g "starts its AI task, which keeps running"`. The link is opened once (a recorder stands in for `window.open`). The AI task comes onto today's list (a person presses `AI` there to see it, the spec shows both kinds by code), runs, and its note gets today's `target_date`. After the person's task is stopped, the AI task still runs.
- **Open in the default browser.** Press ▶️. Run `npm run test:e2e -- specs/today/run-task-actions.spec.ts -g "hands its URL to the OS"`. The link goes to the system and not to Obsidian. A stand-in takes it, so no browser opens.
- **Open beside the list.** Press ▶️ on tasks set to `Open in Obsidian (split right)`. Run `npm run test:e2e -- specs/today/open-action-page-beside-list.spec.ts -g "later pages join it as tabs"`. The first page opens to the right of the list, a new one joins as a tab, and one already open comes to the front, also after Obsidian reloads. The person stays on the list.
- **Two pages of one task.** Press ▶️. Run `npm run test:e2e -- specs/today/open-action-page-beside-list.spec.ts -g "two pages of one task open as tabs"`. Both load as tabs of one split with the first in front. Pressing the second tab shows its page.
- **A page that takes the cursor.** Press ▶️. Run `npm run test:e2e -- specs/today/open-action-page-beside-list.spec.ts -g "puts the cursor in a field of its own"`. The list is still the current pane and the keyboard is not in the page.
- **A tab that has moved on.** Partly by code: the spec sends the open tab to another address itself. Start a second task with the first page. Run `npm run test:e2e -- specs/today/open-action-page-beside-list.spec.ts -g "a tab that moved on to another page"`. The same tab goes back to the task's page.
- **Other places of the list and the page.** Partly by code: the spec arranges the panes itself. With the page open only to the left and in a sidebar, run `npm run test:e2e -- specs/today/open-action-page-beside-list.spec.ts -g "only to the left of the list"`. It opens again to the right. With the list in the right sidebar, run `npm run test:e2e -- specs/today/open-action-page-beside-list.spec.ts -g "with the list in the right sidebar"`. The pages open as tabs in the main area and the list stays visible.
- **Start from the project screen.** Partly by code: the spec calls what moving a card to `In progress` calls. Run `npm run test:e2e -- specs/today/open-action-page-beside-list.spec.ts -g "started from the project screen"`. The page comes in front of the project screen, and the person is on it.
- **Web viewer off.** Press ▶️. Run `npm run test:e2e -- specs/today/open-action-page-beside-list.spec.ts -g "with the Web viewer off"`. `Open in Obsidian (split right)` hands over the link just as `Open in Obsidian` does, to a recorder, and no pane is added.
- **The dialog in English and Japanese.** Choose the split and save, then press ▶️. Run `npm run test:e2e -- specs/today/open-action-page-beside-list.spec.ts -g "the choice is shown whole"`. The label is not cut, the note has `open_in: right`, the dialog shows it again, and the page opens beside the list. With AI tasks on, run `npm run test:e2e -- specs/today/open-action-page-beside-list.spec.ts -g "an action stands on one line"`. `Start AI task` can be chosen and all four controls stand on one line.
- **The real browser and a meeting app (Windows only, skipped elsewhere).** Press ▶️ with nothing replaced. Run `npm run test:e2e -- specs/today/run-task-actions-on-windows.spec.ts`. `Open in Obsidian` adds one Web viewer tab. `Open in default browser` reaches a client that is not Obsidian and adds no tab. A web link to a meeting adds a browser window with the app's name in its title. The app's own link starts that app with either choice.
- **Not covered yet: choose an AI task in the dialog, and set actions while editing a routine.** The specs write `run_ai_task` into the note. None uses `Choose an AI task`, sees `Missing AI task`, or opens the routine dialog that has the fields.
- **Not covered yet: the rest of the dialog and the ⚡.** No spec presses ✕, saves an empty list (it should take `task_actions` and ⚡ away), saves two actions, or reads the notice for a wrong link or the tooltip `Actions when started:`. `Cancel` is pressed only in the [license](./license.md) spec, with nothing changed.
- **Not covered yet: an action that fails or has nothing to do.** No spec sees `Could not open {url}`, `The AI task for this action was not found.` or `Could not start the AI task.`, or points at an AI task that already runs (nothing should happen) or is done (a copy should start).
- **Not covered yet: other starts, and phones.** Every start here is ▶️ on an idle row or the project screen's call. On a phone `Start AI task` should be skipped without a notice. Only the Windows spec proves that `Open in Obsidian` adds a Web viewer tab.

## Gotchas

- A skipped Windows run is no proof. It needs a Windows desktop with a default browser, internet for the web link, and the meeting app the spec names for the two tests of its own link, which skip without it. It opens real windows and leaves them open.
- `Open in` counts for web links only. Links with an app's own scheme always go to the system, `obsidian://` always to Obsidian.
- A start that is not the person's own runs no actions: the other side of a linked pair, an AI task that starts by time, or one that an action started.
- The row runs before the page has loaded. Wait up to 15 seconds for the page itself.
