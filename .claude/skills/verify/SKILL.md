---
name: verify
description: Look up how to check a TaskChute Plus feature on its real screens in Obsidian - where it is, how to drive it, what proves it works. Use after changing anything a person sees or does in the plugin, and when asked which test covers a feature.
---

# Verify TaskChute Plus

The [feature map](features/README.md) has one file per feature. Each says how a person
reaches the feature, which end-to-end test drives it, and what must be on the screen or
in the vault for it to pass. The harness itself (requirements, artifacts, writing specs)
is described in [obsidian-e2e-tester](../obsidian-e2e-tester/SKILL.md) and not repeated here.

## Launch

There is no app to keep running. Each test starts its own Obsidian on a throwaway vault
and home folder with the build installed, and closes it afterwards.

```bash
npm ci
```

- Read the operator's rules before you start Obsidian on a personal machine. Where that is
  not allowed, run the same commands on a disposable Linux runner under `xvfb-run -a`.
- Every command in the map builds the plugin first. For the next ones you may set
  `TASKCHUTE_E2E_SKIP_BUILD=1`, but only until you change `src/`, `styles.css`, a
  dependency or the build settings, committed or not. Nothing warns you that an old `main.js` is being tested. Unset it after an edit.

## Doctor

Run this first, and again whenever a result looks odd. It passes when the plugin loads,
its commands are registered, and the today list and the settings tab open:

```bash
npm run test:e2e -- specs/app/load-plugin.spec.ts
```

If it fails, fix the setup before you judge any feature.

## Drive

1. Find the changed feature in the [index](features/README.md) and open its file.
2. Run the command of every behavior the change can reach, not only the nearest one.
3. Compare what happened with the result written next to the command.
4. For a line marked `Not covered yet`, no test proves the behavior. Say so in your report,
   or add the spec. Never count it as passed.

These commands are for looking at one feature. They do not replace the full
`npm run test:e2e` that the repository asks for before a change is reported as done.

## Evidence

- Report the passed, failed and skipped counts of the `list` reporter for each command. A
  skipped test proves nothing.
- A failed test leaves a screenshot, the console and the vault under `e2e-results/output/`.
- A change to a screen also needs a picture of it. Take one in the spec with
  `page.screenshot({ path: testInfo.outputPath("name.png") })`. It lands in the same folder.
- The proof is what a person would see after doing the thing by hand: the row, the dialog,
  the note. Where a file is the result, read it back from the vault too.
- If the version under test lacks a screen or entry point, look for another way a person can
  make the same save on screen. Report what you tried and what you read back after the save.
  If there is no such action, mark the save as unverified.
- Report the missing screen or entry point separately, even if the other action passed.
  If the map for that version or the change says it should be there, report a failure.
  Otherwise mark it as unverified. A direct call to the plugin counts as **Partly by code**
  in the map. It cannot prove that a person can take that step.

## Cleanup

Each test closes the Obsidian it started, with its process group. Nothing else needs
stopping, so never kill Obsidian by name: it may be the one a person is working in.
The next run replaces `e2e-results/`. Copy what you want to keep before that.

## Helper

`check-map.mjs` compares the map with the repository. It fails when a feature file is not in
the index (or the reverse), a section is missing, a relative link or a `specs/` path the text names is gone, a spec
has no place in the map, or a command names a spec or title that does not exist. It starts no Obsidian. It looks at whole
spec files, so it does not notice a new test in a spec that the map already runs.

```bash
node .claude/skills/verify/check-map.mjs              # check the map
node .claude/skills/verify/check-map.mjs --commands   # list each file's commands
node .claude/skills/verify/check-map.mjs --gaps       # list what no test covers yet
```

Run it after you add, rename or remove a test, move a spec or edit the map.
