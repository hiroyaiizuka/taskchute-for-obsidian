# E2E specs

One folder per screen, one file per use case. A spec checks that a use case a person
goes through on that screen works from start to end and survives a reload; branches and
calculations belong in unit tests.

## Folders

| Folder | Screen |
| --- | --- |
| `today/` | The today list (TaskChute view) |
| `ai-pane/` | The AI pane: chats, the list of past ones, and what starts them |
| `goals/` | The goals screen |
| `issues/` | The issue screen |
| `tree/` | The goal tree |
| `projects/` | The project board and project notes |
| `routine/` | The routine screen |
| `review/` | The review screen |
| `log/` | The log screen (heatmap and day detail) |
| `recipes/` | The recipes screen |
| `settings/` | The settings tab |
| `app/` | Things that cross screens: loading the plugin, CSS scope, the ribbon |
| `real-ai/` | Runs the real Claude Code. Skipped unless `TASKCHUTE_E2E_REAL_CLAUDE=1`. Every test has an empty home folder, so the CLI does not find your sign-in there |
| `upgrade/` | Updating the plugin from an older release with terminals running |
| `docs/` | Screenshots for the documentation. Not a test; skipped unless its env vars are set |

`routine/`, `review/` and `recipes/` are created with their first spec.

## Names

1. File: `verb-object.spec.ts`, one use case each (`today/add-and-complete-task.spec.ts`).
2. One `test.describe` per file, the use case as a sentence (`Add a task and complete it`).
3. Each `test` says what a person sees after doing something, in one sentence. No issue
   numbers (put `LEV-…` in the comment at the top of the file) and no symbols such as
   ☰ 🎯 ⚙.
4. The phone layout goes in the same file, as `… on a phone`.

The specs moved here from the flat `specs/` folder keep their old describe and test
names for now; they are brought in line one screen at a time.

## Running

```bash
npm run test:e2e                         # every screen
npm run test:e2e -- specs/today          # one screen
npm run test:e2e -- specs/goals/edit-goal.spec.ts
```

## Errors while a test runs

A `console.error` line or an uncaught error in Obsidian's window fails the test, whatever
its steps found. One error is counted instead: the "illegal access" Obsidian itself throws
on Linux as its settings window closes, with no plugin installed as well. It is counted
only when it

- is an uncaught error, on Linux, whose whole message is `illegal access`, with no name, no
  stack and no origin (file, line and column);
- comes 0 to 100 ms after a settings window closed in the same start of Obsidian. Another
  window, such as one with a note, does not count.

A promise rejected with `illegal access` always fails the test. When it meets these conditions
too, it is also in the count, so the count of a failed test can be too high by it.

Every run ends with how often that was and in which tests, whatever `--reporter` is, and
adds it to `GITHUB_STEP_SUMMARY` where that is set:

```
illegal access（設定の窓を閉じた直後、Linux）：4件
- projects/project-comments.spec.ts › project comments › …：4件
```

The conditions are in `tests/e2e/obsidian/illegalAccess.ts`.
