---
name: proposal-inbox
description: Check TaskChute proposal delivery, approval and retries when a watcher, queue or save path changes.
---

# Proposal inbox

An interrupted handoff must leave the file or deliver the proposal. Dropping both loses the user's work. Interrupting a review must keep pending items. Replacing an unapproved revision or repeating a successful write can erase manual edits.

## Run

From the repository root in the disposable Linux job with Node 22, Java 17+, curl and `npm ci`, run `scripts/verification/check.sh current`. See [the workflow](../../../.github/workflows/proposals.yml) for the other three exact checkouts and test overlay. TLC from TLA+ tools v1.8.0 explores every interleaving of the finite [model](Inbox.tla) with [this configuration](Inbox.cfg). Use /statechart to read each result. The log and all concrete counterexamples are in verification.log.

The command first requires both counterexamples with early removal, then checks deferred removal. [Replay](../../../scripts/verification/replay.mjs) runs the [real functions](../../../tests/features/goal/proposal.model.cjs) through the locked Jest installation. Use `node scripts/verification/replay.mjs` for strict mode. A green profile means its exact findings matched. A new or missing finding fails the comparison.

## Correspondence

Sync: d7d5667d4c1add243d8ed1067fc0c520849c55ba

Paths below start at src/features/goal/. [Maintenance](../../../scripts/verification/maintenance.mjs) tracks the proposal directory, goalSession.ts and the project instruction store.

| Transition | Source boundary |
| --- | --- |
| Exists, Read, Stop | proposal/ProposalInbox.ts watchProposal awaits exists and read. The returned stop sets stopped synchronously. |
| Early Remove | The check starts adapter.remove, unload stops the watch, remove resolves, then onProposal is skipped. The disk and queue are both empty. |
| Deferred Read, LeavePending | Integrated watchProposal delivers before removal. goalSession.ts watchSessionProposals queues receiveProposal, with interrupted confirmation distinct from explicit cancellation. |
| SaveOrCancel, Compare, Remove | The integrated queue calls consume after successful handling or explicit rejection. It checks previous and awaits a disk read before removal. The model collapses the queue result to handled or pending. Stop only ends polling. |

| Product | Findings expected from the actual functions |
| --- | --- |
| current at Sync | Early removal loses the handoff and has no pending review retention. Terminal agreement is assumed. No extra project prompt. An identical successful update after a manual edit overwrites it. |
| review e4d34cc7186b39f0d03e60229334b8b0d1970ee1 | Early removal remains. The approval and repeat checks pass. |
| selection b8db85050f9856f4a90b5fd187ccbeb03f555929 | Same live watcher as review in this respect. Unattended selection is a separate path. |
| integrated ed974f9215e3871994f1b9dec1ff74bd10b0b51b | Deferred removal. The job injects early removal, drops checkProjectContent and disables update filtering in an isolated source copy. Expect three detections and a clean original rerun. |

## Bounds and interpretation

TLC covers one complete file, one poll, one optional stop and one handling result. It checks safety only. It assumes successful adapter calls and no competing replacement. In particular a rewrite between comparison and removal is outside the model.

Replay stops at the adapter boundaries and tests an unconsumed delivery. For project review it varies consent and injects an edit and deactivation independently at the decision, verification read, vault.process callback or never. These are samples of proposal/receiveProposal.ts projectChanges and AiProposalApplier.ts, separate from the TLC result. The live check reproduces plugin deactivation, not every CLI exit. It also replays a field via openWrittenNotes.ts proposalRevisions and enumerates eight success masks for three serial task deliveries. Failures precede creation. Concurrent writers, partial creation, disk corruption and recovery after a failed record write followed by restart have no guarantee here.

For a mismatch, replay the shortest trace and compare the awaited steps with the actual callback. Report a reproduced loss with the note and queue outcome. Correct a model mismatch at its transition. At weekly review use /maintain-formal-verification-skill. Advance Sync and update the profile only after comparing code and traces, rerunning controls and checking [the user paths](../verify/SKILL.md).
