---
name: proposal-inbox
description: Check TaskChute proposal delivery, approval and retries when a watcher, queue or save path changes.
---

# Proposal inbox

An interrupted handoff must leave the file or deliver the proposal. Dropping both loses the user's work. Interrupting a review must keep pending items. Replacing an unapproved revision or repeating a successful write can erase manual edits.

## Run

Run `scripts/verification/check.sh current` from the full Git checkout root after `npm ci` in the disposable Linux job. Use Node 22, curl, OpenSSL and tar. [The script](../../../scripts/verification/check.sh) downloads TLA-ts (`tla@0.0.24`) and its pinned dependencies to a temporary directory and checks each SHA-512 before extraction. Routine checks need no Java. See [the workflow](../../../.github/workflows/proposals.yml) for the other three checkouts and test overlay. Read the traces and replay results in `verification.log`.

[The model check](../../../scripts/verification/check-inbox.mjs) requires both counterexamples with early removal, then checks deferred removal. [Replay](../../../scripts/verification/replay.mjs) runs the [real functions](../../../tests/features/goal/proposal.model.cjs) through the locked Jest installation. Use `node scripts/verification/replay.mjs` for strict mode. Every finding fails strict mode. All ten original cases must pass on review, selection, integrated and the actual merged product. The [live queue](../../../tests/features/goal/proposal.saves.cjs) adds six cases on review and selection. The [selective importer](../../../tests/features/goal/proposal.selection.cjs) adds ten on selection. A direct replay omits the state comparison. The pinned control requires the four findings below. Replay it alone with `node scripts/verification/replay.mjs control` on a checkout of that commit.

Before the feature lands, a current checkout is accepted only while the proposal files in the stage manifest match the control and no first-parent commit has changed them since. It then replays its own ten cases, all to the end, and must show exactly the same four findings for the same reasons. Any other pre-review product fails. The current device job always builds the actual checkout. A fault in a shared part that neither the ten cases nor the seven device cases reach, such as child goal creation, goes unnoticed here.

Product PRs run the regression checks without advancing Sync. A mismatch fails maintenance on main pushes, weekly runs and PRs that change the verification files. Inspect those failures even when the regression jobs pass.

## Recheck the model or tool versions

Before changing the [model](Inbox.tla), [configuration](Inbox.cfg) or tool versions, compare the candidate with TLC from TLA+ tools v1.8.0. Verify `tla2tools.jar` against SHA-256 `b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7`. Use separate temporary directories for each checker and case. Run `java -cp tla2tools.jar tlc2.TLC` and `node node_modules/tla/dist/cli.js` with the same arguments.

1. Run `-workers 1 -config Inbox.cfg -dump normal.dump Inbox.tla`. Require completion with an empty queue. Compare all five assignments in every reachable state, ignoring state and variable order.
2. For each invariant alone, copy Inbox.cfg to Early.cfg, set EarlyRemove to TRUE and keep only that invariant. Run `-workers 1 -config Early.cfg Inbox.tla`. Compare the violation name, action order and all five assignments at each step.
3. Repeat step 1 with [Receipts.tla](Receipts.tla) and [Receipts.cfg](Receipts.cfg). Compare all eleven assignments. Then set Fault in separate configuration copies to each fault in check-inbox.mjs. Keep all four invariants. Compare each counterexample as in step 2.
4. Compare generated, distinct and queued counts for every run. Keep the raw dumps and logs. Resolve differences before updating expectations. For each SHA-256, sort assignment lines within states and sort only the normal states. Join lines with one LF and states with two, without a final LF.

## Correspondence

Sync control: 0edb7751a54a7ed994716b9c9e2fc229692d8968

Sync review: 03473db4d86a32400aa206b485c8b013ac7ea7c7

Sync selection: da8f8cc1d1d5fa049d54735c4b856260932ef6c4

Paths below start at src/features/goal/. [Maintenance](../../../scripts/verification/maintenance.mjs) checks the complete [stage manifest](../../../scripts/verification/profiles.mjs) for the proposal directory, goalSession.ts, resumeSessionTask.ts and the project instruction store. Hash the unmodified output of `git ls-tree -r HEAD --` with those paths using SHA-256. Review every changed path before recording a new manifest. Mixed stages fail even if each file individually matches a known version.

| Transition | Source boundary |
| --- | --- |
| Exists, Read, Stop | proposal/ProposalInbox.ts watchProposal awaits exists and read. The returned stop sets stopped synchronously. |
| Early Remove | The check starts adapter.remove, unload stops the watch, remove resolves, then onProposal is skipped. The disk and queue are both empty. |
| Early Remove, LeavePending | On the control, goalSession.ts queues receiveProposal after removal. The queue for this app and proposal path loads .written.json before applying changes. It records successful tasks, goals and log lines after application. An explicit resend retries failed tasks and repeats body updates. |
| Deferred Read, LeavePending | Review and selection watchProposal delivers before removal. goalSession.ts watchSessionProposals queues receiveProposal, with interrupted confirmation distinct from explicit cancellation. |
| SaveOrCancel, Compare, Remove | The review and selection queue calls consume after successful handling or explicit rejection. It checks previous and awaits a disk read before removal. The model collapses the queue result to handled or pending. Stop only ends polling. |

| Product | Findings expected from the actual functions |
| --- | --- |
| control at Sync | Stopping during removal loses delivery. After partial creation the original file is gone. The product assumes terminal agreement and writes Draft without another prompt, even on an edit or deactivation inside process. Repeating the update overwrites a later manual edit. |
| review | Deferred removal, decision and note snapshots, success keys and failed-item retry on an explicit rewrite. |
| selection | Review plus selective import, shared claims across reload and retries matched to the parsed proposal. |
| integrated ed974f9215e3871994f1b9dec1ff74bd10b0b51b | Only the branch ci/lev-647-648-3110-bff39e9c holds this commit. Keep the branch, or checkout can fail. Deferred removal. The job injects early removal, drops checkProjectContent and disables update filtering in an isolated source copy. Expect three detections and a clean original rerun. |

## Save and resend

Receipts explores two bounded paths in one vault. A single reload can overlap creation, recording or a later scan. A separate comparison can overlap one manual edit. The model checks safety and successful outcomes at the end of each path. It does not prove eventual progress.

| Transition | Implementation and observation |
| --- | --- |
| Live, Select, Create, Record | goalSession.ts watchSessionProposals or UnappliedProposalImporter.apply waits for TaskCreationService, then writes the success keys. Pause at ensureFolderExists or the record write. |
| Reload, Scan, ChooseRest | Restart the watcher with the same adapter and a new app. A second module must see ProposalInbox.ts claims until the queue or modal releases them. Read one Once file and one task key, then select Later. |
| FailLater, FailFormatted, RetryLater | Fail Later before creation once or twice. proposalRetry.ts matches the parsed revision across formatting changes. Read the retry marker before resending. Only Later retries. Deferred stays selectable until explicitly saved. UnappliedProposalImporter.apply writes .handled before the first save, so the file does not prove that anything was saved. |
| Gap, ResendFormatted | Start with the previous text and mtime captured by resumeSessionTask.ts. Poll with the file absent, then restore formatted JSON. Keep the manual goal edit and unselected task pending. |
| Preview, Decide, Edit, Apply | receiveProposal.ts waits for confirmation, verifies snapshots, then checks the original again inside vault.process. Refusal discards the offer. An interruption leaves it pending. |
| Reload, Replay, Changed, ApproveNew, SaveNew | Read .written.json into a fresh queue. A repeated body preserves a manual edit. A new value requires another approval and must reach disk. The record keeps only the latest text of each field. |

[The temporary vault](../../../tests/features/goal/proposal.vault.cjs) uses real files, a synthetic Obsidian adapter, controlled modification times and Jest timers. Inspect the Proposal readback lines for task files, exact keys, note, instructions, source and the item names in .retry. Receipts state lines match selected readbacks against the complete dump by phase, origin, file, retry, body, copy count, record and Later status. The model abstracts task names and failure tokens. The live-only partial save and independent instruction decisions have additional disk assertions. These samples do not execute every model order in Obsidian.

The model's retry stands only for a failed Later. The .retry file also names items not reached before a stop and review fields nobody has decided, which Receipts does not represent. Compare the exact names in every readback, and match retry only after Later was tried and is missing.

Report the module boundary for each race. In the live case a different module scans for selection while the original module still owns a queued save. In both selective cases the same module restarts its watcher. The model only distinguishes the source and the timing of the scan. It abstracts module identity and the shared window. During a second failed task retry the disk test also checks a manual edit to previously approved instructions. The model treats the instruction file and the actual retry token as opaque.

Interrupt represents no decision. Closing the comparison with × is an Obsidian interaction. Check the original file, unchanged note, one task and only its key after dismissal. Test the explicit Cancel button separately. The Jest interruption stops the watcher. Neither that test nor the model exercises Obsidian's window controls.

For negative controls, overlay only the verification files as in the workflow and run strict replay. At 6a1df92298ce8444ac8e5c9b2353c79f04ffb797 expect duplicates during reload, an unselected write after the gap and missing retry marks. At 3d4cccc5f05a1a300c8f19f7d1d4fe103332c1d1 expect a live duplicate and a missing task after two failures and a return to the original format. Both also fail the cases for the mark before a selective save, the undecided review and a rewrite during the save. Both commands must fail. Verify the failure details before accepting a clean candidate.

## Bounds and interpretation

Inbox covers one complete file, one poll, one optional stop and one handling result. It checks safety only. It assumes successful adapter calls and no competing replacement. In particular a rewrite between comparison and removal is outside the model.

The original ten cases test each stop separately, including a first poll with isAlive false. On the control, goalSession.ts checks run status. The terminal shell can keep running after the CLI exits. For a pending delivery the test withholds consume, creates Once and fails before creating Later. It explicitly resends the captured text through receiveProposal and openWrittenNotes.ts proposalRevisions. Only Later should retry. Where available, written() supplies the seed in memory. This omits the real queue and disk I/O. The other retry check enumerates eight success masks for three serial deliveries.

Project checks vary consent, edit and deactivation across 32 inputs. Only a reached callback injects an event. Terminal-only builds skip the decision and verification read. The process callback still exercises an edit or deactivation. Reviewed builds must preserve the note on refusal, change or interruption. These samples of receiveProposal.ts and AiProposalApplier.ts supplement the model. Independent processes, crashes after creation and restart after a failed record write have no guarantee here.

At weekly review use /maintain-formal-verification-skill. Compare each changed await, queue handoff and success key with the shortest strict trace. Check [the user paths](../verify/SKILL.md), including partial save and explicit resend when recording changes. Report losses with the note, file and queue outcome. Confirm a fix with a passing case and a failing isolated control. Keep the control fixed. Advance only the inspected stage, rerun maintenance.mjs and compare strict and current again.
