---
name: proposal-inbox
description: Check that a proposal from the AI is neither lost nor written twice, whatever interrupts its save. Use when changing how a proposal is taken, reviewed, saved, recorded or removed (src/features/goal/proposal/, goalSession.ts, resumeSessionTask.ts, ProjectInstructionsStore.ts).
---

# Saving what the AI proposes

The AI leaves a proposal as a file in `.taskchute/inbox`. The plugin makes the tasks, asks before
it replaces text, notes what it wrote in `.written.json`, and removes the file.

| Rule | In plain words | What breaks otherwise |
| --- | --- | --- |
| `Kept` | What is not saved yet is still in the file. | The person loses what they agreed on. |
| `Once` | A task is made once. | The same task is in the list twice. |
| `ByHand` | Text edited after the approval is not replaced. | The person's own words are gone. |

## Run

```bash
node .claude/skills/proposal-inbox/check.mjs --code                  # the code, one to two minutes
TLA2TOOLS=<tla2tools.jar> node .claude/skills/proposal-inbox/check.mjs   # and the model, with Java 11+
npm run test:e2e -- specs/goals/review-ai-proposal.spec.ts           # in Obsidian
```

`.github/workflows/proposals.yml` runs the second on a pull request that changes how a proposal is
saved, and on no other. It is not a required check. It holds the version and checksum of TLC.

- [The replay](../../../tests/features/goal/proposal-save.replay.ts) runs the real code on a vault in
  memory. It saves one proposal over and over, each time disturbed one read or write later: the
  plugin stops, Obsidian quits, or a revised proposal arrives. The edit by hand comes one promise
  later each time. The person then saves what is still offered, and the notes are compared.
- [The model](./SaveProposal.tla) has the same steps for [TLC](./SaveProposal.cfg), which tries every
  order of them, two disturbances in one save included.
- [check.mjs](./check.mjs) also puts four faults in, one at a time, in both. Each has to break its rule.

## Resume an interrupted save

Use only a throwaway vault as described under [Launch in verify](../verify/SKILL.md#launch).
These steps check `Kept` and `Once` and leave `ByHand` untested.

- **Same window.** Toggle the plugin or resume the conversation without reloading. Pending writes
  can finish. The window keeps track of who holds the proposal. In the replay, `disk.reload()`
  keeps the same code loaded. The separate test in `proposal-reload.test.ts` loads a second copy.
- **Fresh start.** Reload the window or quit and reopen Obsidian. Only the files survive.
  Pending writes never finish. The replay uses `disk.restart()`.

Neither way proves the other. For each, save from the conversation then the list. Repeat in reverse.

1. Interrupt the first save while part of the proposal is still unsaved. Note where you stopped.
   Before resuming, read the task notes, any note the proposal would edit, `.written.json` and
   the proposal file from disk. Every unsaved item must still be in the proposal file.
2. Resume and save the rest from the other place. End the conversation before using the list.
   The list scans every 30 seconds but skips proposals a conversation holds. Watch for the
   15-second notice. A repeat scan alone will not show it again for unchanged text.
3. Reread the notes and `.written.json` from disk. Each task needs one note and one matching
   entry. Each saved text change needs one entry too. Counting notes cannot reveal a missing
   entry. The record cannot reveal a second note.

- **Conversation first.** Tasks save automatically. By hand, you can defer only the text the
  review asks about. Press Escape in the review. To stop between tasks, use a temporary spec.
- **List first.** Have the proposal arrive after the conversation ends. Leave one task unchecked
  in the list. Reopen the conversation and ask the AI to resend the proposal with one new task.
  Reopening alone skips the old proposal. Sending it unchanged skips the unchecked task.

The test AI writes no proposals by default. Have the temporary spec write the file as `propose`
does in `review-ai-proposal.spec.ts`. On resume, wait until the test AI receives the message
from the reopened conversation before writing the file.

For each of the four cases, report the first result below that fits. If none fits, report a failure.

- **Failure.** A loss, repeat or missing entry falls outside the known gap. Offering to create
  the same task again counts as a repeat. Only a saved item can be missing its entry. An unsaved
  item missing from the proposal file or never offered by the list counts as lost even if a later
  resend restores it. So does an item you applied from the list in step 2, or the AI resent, that
  step 3 does not find in the notes.
- **Known gap.** You stopped after the plugin created a task but before it recorded that task.
  After a window reload or restart, the plugin offers or creates that task again. This is not
  a pass. The task entry is due before the review opens or the list reports its result.
  A missing entry at either point is a failure.
- **Unverified.** You skipped the case, stopped before the first save wrote anything, let it
  save everything, or got no proposal with a new task from the AI when the list went first.
- **Pass.** The second save wrote everything left and the checks in steps 1 and 3 passed.

The replay selects all offered items. When it resends, it sends the same proposal. It does not
check that the conversation wrote anything after the list. After a restart it does not compare
the final record. A pass proves nothing under "Not covered".

## When it fails

1. `code as it is` failed: the list in the output has one entry for each step, in order. An entry
   that differs is a step where the save can be disturbed with harm. Follow it in the code. If the
   promise was changed on purpose, change the replay and say so in the pull request.
2. `point the fault … at the same step again`: the line a fault replaces was edited. Update `from`
   and `to` in `check.mjs` so that the fault does the same harm to the new code.
3. `The replay no longer finds …`: the replay lost its use. Fix it before trusting a pass.
   `The known gap is gone`, or `repeated` is 0: the gap below was closed. Follow the message.
4. The model failed: read the path with `/statechart` and repeat it on the code before calling it a bug.

## Which code a step stands for

Synced with `bbab5b15`. Paths are under `src/features/goal/`.

| Step | Code |
| --- | --- |
| `Make` | `applyAiProposal` in `proposal/AiProposalApplier.ts`. Stops at the next item once the plugin stopped. |
| `Approve`, `Close` | `reviewed` in `proposal/receiveProposal.ts`, and `proposal/UnappliedProposalModal.ts` for the list. |
| `Replace` | `checkProjectContent` inside `vault.process`, which compares the text with the one shown. |
| `Note` | `recordWrites` in `goalSession.ts`, and the end of `UnappliedProposalImporter.apply`. Runs after a stop too. |
| `Remove` | `consume` in `proposal/ProposalInbox.ts`, and the end of `UnappliedProposalImporter.apply`. |
| `SaveLeftovers` | `proposal/UnappliedProposalWatcher.ts`, which waits for the claims in `ProposalInbox.ts`. |

After a change here, confirm each row, then move the commit above forward.

## Known gap

`Once` does not hold when Obsidian itself quits, or its window reloads, after a task is made and before
`.written.json` is saved. The task is offered again, and saving it makes a second note. It happens in a
save from the conversation and from the list. The model shows the path when `Quits` is `"any"`. Both
checks let only such a task be made twice, and fail when it no longer is.

## Not covered

- A failed write of `.written.json`: both checks take it to succeed. The save then goes on, and
  after a restart a task may be made twice.
- A proposal the person turns down: "Discard" in the list, or a review in the conversation saved with
  nothing chosen, removes the file with what is not saved.
- A project's AI instructions (`AGENTS.md`). Both checks replace only the text of the project's note.
  `ProjectInstructionsStore.ts` compares and saves the instructions with code of its own, which
  `tests/features/goal/project-update-confirm.test.ts` covers.
- Child goals, log lines and the sections of a goal. The unit tests in `tests/features/goal/` cover them.
- Two plugin bundles at once (`proposal-reload.test.ts`), and the shell after the AI's CLI ended
  (`session-proposal-shell.test.ts`).
- A revised proposal that arrives between the last read of the file and its removal.
- Two devices on one vault, phones, and a real AI.
