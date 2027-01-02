# Settings

A person chooses where TaskChute keeps its notes and which features show. The screens speak the language of Obsidian.

## Sub-features

- `TaskChute file paths`: keep the `TaskChute` folder at the top of the vault or below a folder you pick. When two folders such as `Task` and `Tasks` both hold files, a row here asks which to use. So does a dialog, the first time something is written there.
- `Log` is in [Backups](./backups.md). `Review` has the file name prefix and template of [reviews](./review.md).
- `Projects`: prefix, folder and template of new project notes, and the [view](./project-board.md) that `Projects` opens.
- `Goals`: `Enable goal feature` adds the [goals](./goals.md) screen and the [tree](./goal-tree.md), and shows the rows for prefix and folder.
- `Advanced settings`, a page of its own. For the add-task dialog: `Show advanced settings in the task creation modal` and `Default reminder time (minutes)`. The switch for calendar registration adds the calendar to ⋯ on a row.
- Also there: `Enable estimates` ([Estimates](./estimates.md)), `Enable recipe feature` ([Recipes](./recipes.md)), `Comments for the day` and `Show comments in the task list` ([Comments](./comments.md)), and `Show the comment button on projects` ([Project screen](./project-screen.md)). `Section` sets the times that split the day. `Collapsible time slots` lets a click on a slot's heading fold it. `Show Terminal button` adds 🤖 to the top of the list, on desktop only.
- `Pro settings`, on desktop only: the [license](./license.md) and the [AI](./ai-setup.md).
- `Version`: the last line, such as `3.1.12 (900)`, with the build number in brackets.

## How to get to it (user POV)

- Run the command `TaskChute settings`.
- Open ☰ on today's list or beside another screen's heading, then `Settings`.
- Open Obsidian's own settings and choose `TaskChute Plus` in the list of plugins.
- Some messages lead here: `Create goal` with no goal folder, the [offer of Pro](./license.md), and `Choose its place` when an AI program is missing.
- Language: change it in Obsidian's settings and restart. The plugin has no switch. It speaks English and Japanese, and English for every other language.

## Driving it with Playwright

Preconditions: a new vault. The folder specs put older folders or settings into the vault before Obsidian opens it.

- **Open the tab.** Partly by code: the spec opens the settings by code, not by the command or a menu. Run `npm run test:e2e -- specs/app/load-plugin.spec.ts -g "opens its settings tab"`. The tab of TaskChute Plus is the open one and has rows.
- **Open it from ☰.** Press ☰, then `Settings`, and turn `Enable goal feature` on and off. Run `npm run test:e2e -- specs/tree/browse-goal-tree.spec.ts -g "the menu and the way to the tree follow"`. A settings window opens. `Goals` comes into the menu and the icon `Tree` to the top right of the list, and both go again.
- **Turn goals on.** Partly by code: the spec opens the settings by code. It then clicks `Enable goal feature` and types into `Goal files location`. Run `npm run test:e2e -- specs/settings/turn-on-goals.spec.ts`. The folder `TaskChute/Goals` is made and filled in. A folder that does not exist shows `Folder was not found: TaskChute/Go` under the row, no notice, and is not saved. One that exists is saved.
- **Folders of a new vault.** Partly by code: this spec asks the plugin which folders it uses, here and in the next three lines. Run `npm run test:e2e -- specs/settings/choose-folders.spec.ts -g "gets plural folders"`. `TaskChute` holds `Tasks`, `Logs` and `Reviews`. `Projects` is the name to come, but is not made yet.
- **Folders of an older vault.** Partly by code, as above. Run `npm run test:e2e -- specs/settings/choose-folders.spec.ts -g "keeps its singular folders"`. `Task`, `Log`, `Review` and `Project` stay in use, the old note is still there, and no plural folder is made.
- **Both names in one vault.** Partly by code, as above. Run `npm run test:e2e -- specs/settings/choose-folders.spec.ts -g "waits for a choice"`, then `npm run test:e2e -- specs/settings/choose-folders.spec.ts -g "uses the singular one"`. With notes in both, neither is used until the person chooses: both notes stay and `folderNames` has no `task`. With notes in `Task` only, `Task` is used.
- **Both names, one already remembered.** Partly by code, as above. Run `npm run test:e2e -- specs/settings/choose-folders.spec.ts -g "keeps the remembered one"`, then `npm run test:e2e -- specs/settings/choose-folders.spec.ts -g "moves to the one with the notes"`. The remembered folder stays in use, unless it is empty and the other has notes.
- **Read it in English and Japanese.** Partly by code: the spec opens the settings by code. Start Obsidian in each language. Run `npm run test:e2e -- specs/settings/switch-language.spec.ts`. The settings heading, the ☰ labels, the add-task dialog and the project board are in that language.
- **Not covered yet: the command `TaskChute settings`, and the plugin's place in Obsidian's own list.** `load-plugin.spec.ts` only checks that the command exists.
- **Not covered yet: choosing between two folders on the screen.** No spec presses a folder in the dialog, or picks one in the row that `TaskChute file paths` shows until then. The dialog says `Both TaskChute/Task and TaskChute/Tasks contain files. Choose which folder to use.` Unit tests cover it.
- **Not covered yet: `Default storage location` and `Specified folder`.** Every spec keeps `TaskChute` at the top of the vault.
- **Not covered yet: the rows for prefixes, templates and `Project files location`.** Specs set the project folder by code, and none changes a prefix or a template of reviews or projects.
- **Not covered yet: `Section`, from `Add boundary` to `Apply` and `Reset to default`.** No spec changes the times. Others only read the usual four slots.
- **Not covered yet: the switches for the dialog, reminder time, calendar, folding slots and the Terminal button.** No spec turns them on.
- **Not covered yet: goals in an older vault with a `Goal` folder, another language of Obsidian, and the `Version` line.** The specs start with no goal folder, in English or Japanese.

## Gotchas

- Settings can open in a window of their own. Look for the rows there, or read the open tab as the specs do.
- The names of folders that exist are kept as `folderNames` in the plugin's `data.json`, a moment after start. Poll the file.
- `Section` changes nothing until `Apply` and a second `Apply` in the dialog. Closing the settings drops the edit.
- Changing the storage location moves no notes and does not redraw an open list. Close and open the list to see the new place.
