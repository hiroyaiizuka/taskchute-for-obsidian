---
name: verify
description: Drive TaskChute Plus in Linux Obsidian on Actions after changes to tasks, goal sessions, project sessions or AI proposals.
---

# TaskChute Plus

## Launch

Read [the map](features/README.md). Use Proposal verification on the PR's test merge. On its disposable Linux runner with Node 22, run `npm ci` then `scripts/verification/drive.sh` from product/. Never start Obsidian on a personal machine. The existing fixture downloads Obsidian 1.13.7, installs the build into a fresh vault and launches a separate profile per case under Xvfb with one worker.

## Doctor

Check build.txt against the product SHA in the job. [doctor](../../../tests/e2e/helpers/proposalProof.ts) checks installed bytes and the visible Add button after the fixture identifies the window by vault path. Inspect 00-ready.json for the app version. Stop on a mismatch.

## Drive

Use the [entry points](features/README.md) in order. Pro licensing and the external CLI are synthetic. The tests feed the file named in the actual CLI prompt. Do not enable real agents or reuse an open window.

## Evidence

Read the list reporter and download proposal-current from the matching run. Match each numbered PNG to its JSON, screen, note and execution or write record. Record the profile, failed action and missing prerequisite for every unreachable entry. Report these targeted cases separately from a full `npm run test:e2e` pass.

## Cleanup

The fixture closes its browser and process group. The driver removes its scratch profile and vault even on failure. Check the surviving proof directories and HTML report in the artifact before reporting. Artifacts expire after 14 days.

## Maintenance

[Scope](../../../scripts/verification/scope.mjs) selects the four regression runs for changes to these features, their shared dependencies or verification files. Check both paths of a move. Changing the PR base recalculates the scope. Editing the title or description repeats every maintenance check without a device run, so it cannot hide an earlier failure. A release pull request into main needs no images of its own, and neither does a file that only moved. A skipped matrix supplies no device result.

Run `node scripts/verification/maintenance.mjs` on a full checkout outside a PR event. Main pushes, the weekly run and verification changes check the full proposal manifest against the recorded control, review or selection stage. A normal feature PR runs regression on its test merge without a manual Sync step. Use /maintain-verification-skill for changed entries and [proposal-inbox](../proposal-inbox/SKILL.md) for save semantics. Update the map, scope and cases together.

| Rule | Check |
| --- | --- |
| New UI needs before and after images. Show interactive changes in motion. | maintenance.mjs checks distinct embedded images and motion links. Review ambiguous links, visibility and actual frame content by hand. |
| Keep task and proposal evidence after teardown | drive.sh checks final readbacks. |
| Keep verification current | The maintenance job compares the product with Sync independently of feature PRs. |
