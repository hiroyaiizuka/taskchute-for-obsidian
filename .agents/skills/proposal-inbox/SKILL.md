---
name: proposal-inbox
description: Check TaskChute proposal delivery, approval and retries when a watcher, queue or save path changes.
---

# Proposal inbox

An interrupted handoff must leave the file or deliver the proposal. Dropping both loses the user's work. Interrupting a review must keep pending items. Replacing an unapproved revision or repeating a successful write can erase manual edits.

## Run

Run `scripts/verification/check.sh current` from the repository root after `npm ci` in the disposable Linux job. Use Node 22, curl, OpenSSL and tar. [The script](../../../scripts/verification/check.sh) downloads TLA-ts (`tla@0.0.24`) and its pinned dependencies to a temporary directory and checks each SHA-512 before extraction. Routine checks need no Java. See [the workflow](../../../.github/workflows/proposals.yml) for the other three checkouts and test overlay. Read the traces and replay results in `verification.log`.

[The model check](../../../scripts/verification/check-inbox.mjs) requires both counterexamples with early removal, then checks deferred removal. [Replay](../../../scripts/verification/replay.mjs) runs the [real functions](../../../tests/features/goal/proposal.model.cjs) through the locked Jest installation. Use `node scripts/verification/replay.mjs` for strict mode. Every finding fails strict mode. All ten cases must pass on review, selection, integrated and the actual merged product. Only the pinned control requires the four findings below. Before the feature lands, a current checkout with an identical src tree and no intervening first-parent proposal changes replays that exact control once. The device job always builds the current checkout.

Product PRs run the regression checks without advancing Sync. A mismatch fails maintenance on main pushes, weekly runs and PRs that change the verification files. Inspect those failures even when the regression jobs pass.

## Recheck the model or tool versions

Before changing the [model](Inbox.tla), [configuration](Inbox.cfg) or tool versions, compare the candidate with TLC from TLA+ tools v1.8.0. Verify `tla2tools.jar` against SHA-256 `b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7`. Use separate temporary directories for each checker and case. Run `java -cp tla2tools.jar tlc2.TLC` and `node node_modules/tla/dist/cli.js` with the same arguments.

1. Run `-workers 1 -config Inbox.cfg -dump normal.dump Inbox.tla`. Require completion with an empty queue. Compare all five assignments in every reachable state, ignoring state and variable order.
2. For each invariant alone, copy Inbox.cfg to Early.cfg, set EarlyRemove to TRUE and keep only that invariant. Run `-workers 1 -config Early.cfg Inbox.tla`. Compare the violation name, action order and all five assignments at each step.
3. Compare generated, distinct and queued counts for all three runs. Keep the raw dumps and logs. Resolve differences before updating expectations. For each SHA-256, sort assignment lines within states and sort only the normal states. Join lines with one LF and states with two, without a final LF.

## Correspondence

Sync control: 0edb7751a54a7ed994716b9c9e2fc229692d8968

Sync review: 432ec36b705e612c2866e018d9455c1074702707

Sync selection: b3a3c3d7465c0a552f214354eb4138d11490598b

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
| integrated ed974f9215e3871994f1b9dec1ff74bd10b0b51b | Deferred removal. The job injects early removal, drops checkProjectContent and disables update filtering in an isolated source copy. Expect three detections and a clean original rerun. |

## Bounds and interpretation

The model covers one complete file, one poll, one optional stop and one handling result. It checks safety only. It assumes successful adapter calls and no competing replacement. In particular a rewrite between comparison and removal is outside the model.

Replay tests each stop separately, including a first poll with isAlive false. On the control, goalSession.ts checks run status. The terminal shell can keep running after the CLI exits. For a pending delivery the test withholds consume, creates Once and fails before creating Later. It explicitly resends the captured text through receiveProposal and openWrittenNotes.ts proposalRevisions. Only Later should retry. Where available, written() supplies the seed in memory. This omits the real queue and disk I/O. The other retry check enumerates eight success masks for three serial deliveries.

Project checks vary consent, edit and deactivation across 32 inputs. Only a reached callback injects an event. Terminal-only builds skip the decision and verification read. The process callback still exercises an edit or deactivation. Reviewed builds must preserve the note on refusal, change or interruption. These samples of receiveProposal.ts and AiProposalApplier.ts supplement the model. Concurrent writers, failures after creation and restart after a failed record write have no guarantee here.

At weekly review use /maintain-formal-verification-skill. Compare each changed await, queue handoff and success key with the shortest strict trace. Check [the user paths](../verify/SKILL.md), including partial save and explicit resend when recording changes. Report losses with the note, file and queue outcome. Confirm a fix with a passing case and a failing isolated control. Keep the control fixed. Advance only the inspected stage, rerun maintenance.mjs and compare strict and current again.
