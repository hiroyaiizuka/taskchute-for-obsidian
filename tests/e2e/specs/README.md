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

`routine/`, `review/`, `log/` and `recipes/` are created with their first spec.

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

## On pull requests

`.github/workflows/obsidian-e2e.yml` runs every screen on Linux for each pull request,
stacked ones included, and for each push to `main` and `release/**`. A change that touches
only documents (`*.md` outside `tests/e2e/fixtures/`, `LICENSE`) does not start it. The
checks are named `(not required)`: red means a test failed or the run was not complete, and
does not block the merge.

When it is red, open the run's **Summary** page from the check:

- The table names the failed tests, with the spec and line to run them again.
- "Screenshots of the failures on one page" opens in the browser: screenshot, console and
  `error-context.md` for each failure.
- `obsidian-e2e-results` (zip) holds the same as files, and `results.json`: every test with
  `spec`, `titlePath` and `outcome` (`passed`, `failed`, `flaky`, `skipped` or `notRun`).

The vault and home folder of a test are not kept. The real AI (`real-ai/`), the
documentation screenshots (`docs/`), and the Windows-only tests show as skipped there.

The Obsidian version is `PINNED_OBSIDIAN` in `tests/e2e/obsidian/paths.ts`. Raising it needs
the new version and the SHA-256 of its AppImage together.
