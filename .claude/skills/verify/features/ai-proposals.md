# Take in what the AI proposes

An AI that works on a goal or a project hands back a proposal, and TaskChute writes it into the notes. New things are saved at once, and text the person already has is replaced only after a review.

## Sub-features

- Save new tasks, child goals, log lines and empty goal sections at once.
- Review a change to a written goal section, a project's note or its AI instructions.
- Find a proposal that was left over, then apply parts of it or discard it.
- Send the same proposal again without repeating items already on record.

## How to get to it (user POV)

- There is no command or menu for it. Start a session from `AI` on a goal or project row of [the tree](./goal-tree.md), or in one of the other ways in [Work on a goal or project with AI](./goal-sessions.md), and agree with the AI on what to write.
- The dialog `Review goal changes` or `Review project changes` then opens by itself. Its buttons are `Cancel` and `Save selected changes`.
- For a proposal left over after its session, the notice counts items still to apply, for example `AI suggestions for “Site” that differ from your notes (3)`. If all are on record or match the notes, no notice appears. Press `Review proposal` to open `Review proposal for “<name>”` with `Cancel`, `Apply selected items` and `Discard this proposal`.
- To get a leftover back in its chat, open that chat again ([past chats](./ai-history.md)) and ask the AI to send the same proposal.

## Driving it with Playwright

Preconditions: For the English tests, AI tasks, Pro and goals are on. The spec makes a goal with a written purpose and an empty success line, and a project of that goal. It starts `Advance` from the tree with the synthetic Claude CLI. That stand-in proposes nothing. The spec reads the file name from the first message and writes the proposal to `.taskchute/inbox/` itself. The Japanese test starts with a goal and two proposal files already in the vault.

- **Take in a goal's proposal.** The proposal has a task, a purpose and a success line. Tick the purpose and press `Save selected changes`. Run `npm run test:e2e -- specs/goals/review-ai-proposal.spec.ts -g "written to its empty sections"`. The dialog has one checkbox. Before anything is ticked, the task's note exists, the success line is in the goal's note and the old purpose is still there. After saving, the dialog closes, the new purpose has replaced the old one and the proposal file is gone.
- **Review a project's note and AI instructions.** The proposal has a task and new text for both. Tick the project note only and save. Run `npm run test:e2e -- specs/goals/review-ai-proposal.spec.ts -g "project note and its instructions waits"`. The dialog has two checkboxes. The task's note exists while both texts are unchanged. After saving, the project's note has the new text and the AI instructions keep the old one.
- **Send the same proposal again.** Partly by code: the spec changes the note by a call. Save all of it, change the project note by hand, then send the same file again in the same chat. Run `npm run test:e2e -- specs/goals/review-ai-proposal.spec.ts -g "sent again makes no second task"`. No review opens, no second task is made, and the person's own words stay.
- **Close the review undecided, and save it later.** Partly by code: the spec changes the note by a call, and turns AI, goals and projects on again after the reload. Press Escape in the review, reload Obsidian, and press `Review proposal` in the notice. Apply the project note, change it by hand, open the notice again and apply the AI instructions. Run `npm run test:e2e -- specs/goals/review-ai-proposal.spec.ts -g "offered when Obsidian opens again"`. The task is disabled first and the saved project text is disabled next. The file stays until the last part is saved. There is one task, and the words written by hand stay. If you change how proposals are saved, also run [proposal-inbox](../../proposal-inbox/SKILL.md). See the [known gap](../../proposal-inbox/SKILL.md#known-gap) for duplicates after an interruption.
- **Compare leftover proposals on Japanese screens.** Partly by code: the spec edits the success line. Reload Obsidian, open the notice, tick the success line and apply it. Run `npm run test:e2e -- specs/goals/review-ai-proposal.spec.ts -g "反映済みの案は知らせず"`. At first there is no notice. After the edit the notice counts one difference. The purpose is disabled with `✓ 反映済み`. Applying restores the proposed success line and removes only the proposal that differed.
- **Not covered yet: the rest of the review dialog.** Nothing is ticked at first, and `Save selected changes` is off until something is. No spec checks that, reads the old and new lines, presses `Cancel` (which drops the changes), or reads the notice after closing it undecided.
- **Not covered yet: the rest of a leftover.** No spec presses `Discard this proposal`. The English label for `✓ 反映済み` is `✓ Already applied`. When the plugin cannot tell, the notice starts with `Could not determine whether the AI proposal for “Site” was applied.` No spec checks that warning or that the notice omits the inbox path.
- **Not covered yet: a leftover while two task folders are in use.** If `Task` and `Tasks` both hold notes and none was chosen, `Review proposal` first asks which folder to use. Closing that question should keep the proposal and make no task. Only `tests/features/goal/unapplied-proposal-import.test.ts` checks this. It should be offered again after a restart or a change of the proposal. No test looks at that after the question was closed.
- **Not covered yet: the same proposal after its chat was opened again.** No spec sends it then, or looks for the notice about an earlier one.
- **Not covered yet: child goals, log lines and what is in a new task.** The spec only checks that the task's note exists, not its day, memo or link to the goal or project.
- **Not covered yet: a proposal that cannot be saved.** Examples are a wrong shape, another goal's name, a note edited during the review, and AI instructions kept in a note other than `AGENTS.md`. Each should end in a notice.
- **Not covered yet: written notes open in tabs beside the tree.** Only the check with the real Claude Code in `brainstorm-with-ai.spec.ts` looks at this, and it is skipped by default.

## Gotchas

- Write the proposal under another name and rename it, as the spec does. Its `target.name` must be the note's file name, with a prefix such as `Goal - ` if it has one.
- The inbox is a dot folder, so Obsidian does not show it. Read it from disk. A running session looks at its file every 1.5 seconds.
- After a session's review the proposal file goes away only if all of it was saved or `Cancel` was pressed. After a partial save it stays, and that is correct. In the dialog for a leftover, `Cancel` keeps the file and `Discard this proposal` removes it.
- Leftovers are looked for at start and every 30 seconds, and never while a session holds the file. The first notice stays 15 seconds. The scan remembers unchanged proposals, even fully matched ones. Reload after editing a note to force another comparison.
- Tasks are saved before the review opens. `Cancel` does not take them back.
