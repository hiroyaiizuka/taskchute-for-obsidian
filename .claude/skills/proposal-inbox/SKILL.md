---
name: proposal-inbox
description: Check that a proposal from the AI is neither lost nor written twice, whatever interrupts its save. Use when changing how a proposal is taken, reviewed, saved, recorded or removed (src/features/goal/proposal/, goalSession.ts, resumeSessionTask.ts, ProjectInstructionsStore.ts), or how a task note is created and matched to its project, goal or link (TaskCreationService.ts, taskProject.ts, roomFolder.ts, ProjectInstructionsConfig.ts, vaultFiles.ts, wikilink.ts).
---

# Saving what the AI proposes

The AI leaves a proposal as a file in `.taskchute/inbox`. The plugin makes the tasks, asks before
it replaces text, notes what it wrote in `.written.json`, and removes the file.

| Rule | In plain words | What breaks otherwise |
| --- | --- | --- |
| `Kept` | What is not saved yet is still in the file. | The person loses what they agreed on. |
| `Once` | A task is made once. | The same task is in the list twice. |
| `OnceUnlessSentAgain` | Each undated task gets at most one new note per proposal write. Only an unrecorded task can repeat after a rewrite. | Another restart can duplicate a task even without another resend. |
| `ByHand` | Text edited after the approval is not replaced. | The person's own words are gone. |

## Run

```bash
node .claude/skills/proposal-inbox/check.mjs --code                  # the code, one to two minutes
TLA2TOOLS=<tla2tools.jar> node .claude/skills/proposal-inbox/check.mjs   # and the model, with Java 11+
npm run test:e2e -- specs/goals/review-ai-proposal.spec.ts           # in Obsidian
```

`.github/workflows/proposals.yml` runs the second command on pull requests that touch the
listed paths for saving proposals, matching notes or running these checks. It pins TLC and its checksum.

- [The replay](../../../tests/features/goal/proposal-save.replay.ts) runs the real code on a vault in
  memory. It uses `TaskCreationService.createTaskFile` to write the task notes. Each time it
  interrupts one step later at the disk hooks in [proposalDisk](../../../tests/features/goal/proposalDisk.ts). The
  plugin stops, Obsidian quits, or a revised proposal arrives. The edit by hand comes one promise
  later each time. The person then saves what is still offered, and the notes are compared.
- [The model](./SaveProposal.tla) gives [TLC](./SaveProposal.cfg) one task, a text change and up to
  three saves. One revision can add a task. One edit by hand can arrive at any step. A later save
  can start from the list or from a conversation that sends the proposal again.
- [check.mjs](./check.mjs) puts six faults in, one at a time, in both checks. Each must break its
  rule. From either starting point, `noMatch` skips the list's task check and duplicates a task
  without a resend. `rejectNewMatch` rejects a single match if an older note exists and makes a
  third note after a resend and a second quit.

With `Quits` set to `"never"` or `"recorded"` (no quit with an unrecorded task in progress), expect
all four rules to hold. With `"any"`, expect only `Once` to fail. Run `noMatch` and `rejectNewMatch`
with `"any"` and omit `Once` to check that `OnceUnlessSentAgain` fails. The other faults use
`"never"`. Expect `removeFirst` and `noCompare` to break `Kept`, `noRecord` to break `Once`,
and `noCheck` to break `ByHand`.

## Resume an interrupted save

Use only a throwaway vault as described under [Launch in verify](../verify/SKILL.md#launch).
These steps check `Kept`, `Once` and `OnceUnlessSentAgain` and leave `ByHand` untested.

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
   15-second notice. It counts the differences or warns when the comparison is uncertain.
   A repeat scan alone will not show it again for unchanged text. If everything matches, no notice
   appears and the proposal file can remain on disk.
3. Reread the notes and `.written.json` from disk. Each task needs one note and one matching
   entry after a successful save. Each saved text change needs one entry too. The list records
   matches when it writes another item. A comparison alone writes no record. Count notes as well
   as entries to catch duplicates.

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
  step 3 does not find in the notes. Always fail if the list repeats a task with a unique,
  unchanged match. Also fail if a saved task still lacks its entry when the conversation opens
  the review or the list reports a successful save.
- **Known gap.** Obsidian quit or reloaded between creating a task and recording it, and
  that task repeated or still lacks its entry. Count a repeat here only if the AI resent the
  proposal after restart (including a dated task), that task caused a warning, or the list showed
  an ordinary difference because you renamed the file, moved it out of the task folder, or
  removed or redirected its project or goal link before resuming.
- **Unverified.** You skipped the case, stopped before the first save wrote anything, let it
  save everything, or got no proposal with a new task from the AI when the list went first.
- **Pass.** The second save wrote everything left and the checks in steps 1 and 3 passed.

The replay selects all offered items. After a list save, it checks that the conversation
writes a second note only in the two-quit test, which adds a task to trigger a retry.
Other resends use the same proposal. After a restart the replay does not compare the final
record. A pass proves nothing under "Not covered".

## When it fails

1. `code as it is` failed: the list in the output has one entry for each step, in order. An entry
   that differs is a step where the save can be disturbed with harm. Follow it in the code. If the
   promise was changed on purpose, change the replay and say so in the pull request.
2. `point the fault … at the same step again`: the line a fault replaces was edited. Update `from`
   and `to` in `check.mjs` so that the fault does the same harm to the new code.
3. `The replay no longer finds …`: the replay lost its use. Fix it before trusting a pass.
   If `The known gap is gone` appears or `repeated` is 0 after a resend, check whether the gap
   below has closed before requiring `Once` everywhere.
4. The model failed: read the path with `/statechart` and repeat it on the code before calling it a bug.

## Which code a step stands for

Synced with `f1718791`. Paths are under `src/features/goal/`.

| Step | Code |
| --- | --- |
| `Make` | `applyAiProposal` in `proposal/AiProposalApplier.ts`. Stops at the next item once the plugin stopped. |
| `Approve`, `Close` | `reviewed` in `proposal/receiveProposal.ts`, and `proposal/UnappliedProposalModal.ts` for the list. |
| `Replace` | `checkProjectContent` inside `vault.process`, which compares the text with the one shown. |
| `Note` | `recordWrites` in `goalSession.ts` and `UnappliedProposalImporter.apply`. After a write, the list also records `preview.matched`. Recording can finish after a plugin stop. |
| `Remove` | `consume` in `proposal/ProposalInbox.ts`, and the end of `UnappliedProposalImporter.apply`. |
| `SaveLeftovers` | `proposal/UnappliedProposalWatcher.ts` waits for the claims in `ProposalInbox.ts`. The list opens a fresh preview and excludes recorded and matched items. |
| `Matches` | `inspectNotes` in `proposal/UnappliedProposalImporter.ts` uses `proposal/proposalNoteMatch.ts`. When the list is opened with an unrecorded task while `Task` and `Tasks` both hold notes and none was chosen, `preview` asks for the folder before it calls `inspectNotes`. The scan every 30 seconds does not ask. For an undated task it needs one matching note with the right link and heading and a creation time at or after the proposal's modification time. |
| `SendAgain`, `SendRevised` | `resumeSessionTask.ts` reuses the proposal path, even when starting again from the first message without a session ID. `watchProposal` in `proposal/ProposalInbox.ts` detects a rewrite. The conversation uses records and retry choices in `goalSession.ts` without matching notes. |

After a change here, confirm each row, then move the commit above forward.

## Known gap

If Obsidian quits or reloads between creating a task and writing `.written.json`, the list can
still recognize the task. Without a resend, the replay requires exactly one note per task,
whether the first save began in the conversation or in the list.

If the AI resends the proposal after restart, the conversation can create an unrecorded task
again. A resend or revision makes the proposal newer than the old note. For an undated task,
the list warns if it finds only that older note with the same name and project or goal link.

The list skips a note if you rename it so it no longer matches, move it out of the task folder,
or remove or redirect its project or goal link before resuming. It shows the task as an
ordinary difference without warning. Applying it creates a second note. Check the notes
before selecting the task, even if the list shows no warning.

The replay allows only the first numbered copy of a task that lacked a record at the quit,
and only after a resend. It must still find a repeat from each starting point.
For each undated task the model allows at most one new note per proposal write. It counts
the notes already present for each unrecorded task at that write (`older`). If a resend creates
a second note and Obsidian quits again, only that new note meets `created >= proposed`.
The list matches it. Without another rewrite, a third note breaks `OnceUnlessSentAgain`.
For a dated task, both notes can match if Obsidian quits again before recording the second.
The list warns and can create a third.

## Not covered

- A failed write of `.written.json`: both checks take it to succeed. The save then goes on, and
  after a restart a task may be made twice.
- A proposal the person turns down: "Discard" in the list, or a review in the conversation saved with
  nothing chosen, removes the file with what is not saved.
- A project's AI instructions (`AGENTS.md`). Both checks replace only the text of the project's note.
  `ProjectInstructionsStore.ts` compares and saves the instructions with code of its own, which
  `tests/features/goal/project-update-confirm.test.ts` covers.
- Neither check covers dated tasks or child goals, which the list matches without using creation time.
- The replay matches undated tasks without memos and a project's text. It does not check
  matching by memo, log lines, goal sections or ambiguous links. The model
  assumes matching names, headings and links and represents time by the order of writes.
- The model groups task creation into one step. It omits the retry files and individual
  selections. A resend can retry any item missing from the record. The replay uses the real
  retry logic and interrupts the first save or, after a quit just before `Later`, the resend.
- Two plugin bundles at once (`proposal-reload.test.ts`), and the shell after the AI's CLI ended
  (`session-proposal-shell.test.ts`).
- A revised proposal that arrives between the last read of the file and its removal.
- Two devices on one vault, phones, and a real AI.
