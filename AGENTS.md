# TaskChute Plus — Obsidian community plugin

## Project overview

- Target: Obsidian community plugin (TypeScript → bundled JavaScript).
- Entry point: `main.ts`, bundled to `main.js` and loaded by Obsidian.
- Release artifacts: `main.js`, `manifest.json`, and `styles.css`.

## Working agreements

- Ask when something is unclear. Use `AskUserQuestion` for questions, and give every
  option a recommendation level (⭐, 1–5) with the reason behind it.
- After changing code, run `npm run test:unit`, `npm run lint`, and `npm run build`, and
  confirm they pass. Run `npm run test:integration` separately when the change touches
  the terminal broker or anything else that spawns real processes — the two suites are
  kept apart on purpose, because running them together starves the integration suites of
  processes and makes them fail spuriously.
  Some suites start your real `$SHELL` as an interactive login shell, which writes its
  history and startup files under HOME. `jest.config.js` keeps both suites off your home
  on every run: it points HOME and USERPROFILE at a temp folder and unsets ZDOTDIR,
  HISTFILE and XDG_*_HOME, and `tests/setup/isolated-home.ts` stops a run that still has the real home.
  You can also do it by hand, to be safe or on a checkout older than that, e.g.
  `env -u ZDOTDIR -u HISTFILE -u XDG_DATA_HOME -u XDG_CONFIG_HOME -u XDG_STATE_HOME -u XDG_CACHE_HOME HOME="$(mktemp -d)" npm run test:unit`.
- After any change to TaskChute Plus, run the on-device E2E pass with the
  `obsidian-e2e-tester` skill (`.claude/skills/obsidian-e2e-tester/`, which runs
  `npm run test:e2e`) and confirm PASS before reporting the work as done.
- Where documents go:
  - Requirements and specs → `.kiro/steering/`
  - Scratch notes and implementation checklists → `tmp/`
  - Memory notes → `memory/`

## Memory workflow

Reading, writing, searching, and the structure of memory are owned by the
**memory-manager skill**. At the start of a session, read `memory/corrections/lessons.md`.

```
memory/
├── schemas/           # Schema definitions (do not edit)
├── events/            # Implementation logs, feature work
├── bugfixes/          # Bug investigation and fixes
├── investigations/    # Architecture exploration, root-cause analysis
├── designs/           # Design decisions, ADRs
├── corrections/       # Mistakes, distilled into lessons
│   ├── inbox.md       # Write mistakes down immediately
│   ├── lessons.md     # Distilled lessons
│   └── graduated.md   # Lessons already built into process
├── reviews/           # Code-review findings
└── archive/           # Old notes
```

| What happened | Category | Destination | type |
|---|---|---|---|
| Feature work, refactoring | event | `events/` | event |
| Bug fix | bugfix | `bugfixes/` | bugfix |
| Code investigation, analysis | investigation | `investigations/` | investigation |
| Design decision, tech selection | design | `designs/` | design |
| Code review | review | `reviews/` | review |
| Mistake, failure | correction | append to `corrections/inbox.md` | correction |

Search:

```bash
bm tool search-notes "{query}" --project taskchute-plus-memory
```

## Environment & tooling

- Node.js: current LTS (18+).
- Package manager: **npm** — the scripts and dependencies in `package.json` assume it.
- Bundler: **esbuild** via `esbuild.config.mjs` (`--bundle --format=cjs`); `obsidian` and
  friends stay external, everything else is bundled so there are no runtime deps.
- Types: the `obsidian` type definitions.
- `tsconfig.json` drives the main build; `tsconfig.test.json` extends it for tests.

### Testing on a mobile device without cutting a release

`npm run dev` writes `main.js` at the repo root by default. Point the output at a vault's
plugin folder on iCloud Drive instead and every save reaches iPhone / iPad — no Obsidian
Sync subscription needed.

1. Create a test vault under iCloud; iOS Obsidian opens a vault at this path directly:

   ```
   ~/Library/Mobile Documents/iCloud~md~obsidian/Documents/<vault>
   ```

2. Put the destination in `.env` at the repo root (already gitignored):

   ```
   OBSIDIAN_PLUGIN_DIR=/Users/<you>/Library/Mobile Documents/iCloud~md~obsidian/Documents/<vault>/.obsidian/plugins/taskchute-plus
   ```

   Spaces in the value need no quotes — Node's `--env-file` reads to end of line.
3. Leave `npm run dev` running while you edit. Each save writes `main.js`,
   `manifest.json`, and `styles.css` into the vault (CSS-only changes included).
4. On the device, toggle the plugin off and on under Settings → Community plugins to
   reload it.

Notes:
- Vault-targeted builds drop the inline sourcemap, so a 10MB bundle isn't synced every time.
- Only `npm run dev` reads `.env` (`--env-file-if-exists=.env`). `npm run build` does not,
  so release artifacts always land at the repo root.
- If iCloud is slow to propagate, opening the folder in Finder nudges the transfer.

### Beta releases for BRAT testers

`.github/workflows/release-beta.yml` (Actions → "Beta Release (manual)") publishes a
GitHub **prerelease** that only BRAT users receive. Obsidian's own updater reads
`manifest.json` at `main`'s HEAD, and the workflow writes to no branch, so regular users
are not offered it.

- Run it from a `release/x.y.z` branch ("Use workflow from"); any other branch is
  refused. It runs the same gates as the stable release.
- The version is the branch's version plus `-beta.N`: `release/2.2.17` gives
  `2.2.17-beta.1`, then `-beta.2`, … It must be newer than `main`'s `manifest.json`.
  The tag points at the dispatched commit; the beta version exists only in the
  attached `manifest.json`.
- The release notes name the branch, commit, build number, and open PR.

Installing on a device (BRAT v1.1.0 or later):

1. Install **BRAT** from Community plugins and enable it.
2. BRAT → "Add beta plugin" → `hiroyaiizuka/taskchute-for-obsidian`, and pick the beta
   version (or "Latest version", which includes prereleases).
3. Settings → TaskChute Plus → Version shows e.g. `2.2.17-beta.1 (620)` — that is the
   tag and build number in the release notes.

Once the stable `2.2.17` ships it supersedes every `2.2.17-beta.N`; until then, betas
update only through BRAT.

## Build & test

```bash
npm install
npm run dev    # esbuild --watch
npm run build  # production bundle
npm run test:unit        # Jest (ts-jest, jsdom)
npm run test:integration # Jest, *.integration.test.ts only (real processes, PTYs, sockets)
npm run test:e2e         # Playwright against a real Obsidian desktop app (tests/e2e/; Linux x64, macOS, Windows)
```

- The Husky pre-commit hook runs only `eslint` on staged files via `lint-staged`.
  `HUSKY=0` disables it temporarily (not recommended).
- Type checking and the test suite are CI's job (`.github/workflows/test.yml`). Locally,
  `npm run typecheck` and `npm run test:unit` are optional.
- E2E specs live in `tests/e2e/specs/<screen>/`, one file per use case; folders and
  naming rules are in `tests/e2e/specs/README.md`. `npm run test:e2e -- specs/<screen>`
  runs one screen.
- Feature PRs add the tests they need and do not prune the suite. Redundant unit tests
  are found periodically instead (once per minor release, one feature area per run) with
  `npm run test:redundancy:coverage` / `npm run test:redundancy:mutation`; procedure and
  how to read the result: `scripts/test-redundancy/README.md`. Removing tests goes in its
  own PR, with the candidates and the reasons listed.
- Jest roots: `tests/`
  - `tests/task-sort/…` – slot persistence & ordering
  - `tests/task-display/…` – display / deletion / `target_date` logic
  - `tests/routine/…` – `RoutineService.isDue` semantics
  - `tests/execution/…` – `ExecutionLogService` daily summary counts
  - Shared helpers: `tests/utils/taskViewTestUtils.ts`

## Linting & release review

- `eslint.config.mjs` combines `eslint-plugin-obsidianmd` with `typescript-eslint` as the
  shared config; run it with `npm run lint`.
- `eslint.review.config.mjs` is a separate thing: it *is* Obsidian's automated review
  standard. It **spreads** `eslint-plugin-obsidianmd`'s `configs.recommended` rather than
  transcribing it, and also covers `manifest.json`, `LICENSE`, and `package.json`. Run it
  with `npm run review:obsidian`; the release workflow runs the same check before the
  version bump. Errors fail the release; warnings are reported only — the same way
  Obsidian itself judges it.
- The dashboard's malware and dependency-vulnerability scans have no public API and can't
  be reproduced locally, so passing here is not a guarantee of approval — only the
  converse holds: if it fails here, it will be flagged there.

## File & folder conventions

- Split functionality across modules instead of piling it into `main.ts`.
- Source lives in `src/`. Keep `main.ts` to plugin lifecycle only — load, unload, command
  registration — and delegate feature logic to modules.
- Never commit build artifacts (`node_modules/`, `main.js`, other generated files).
- Keep the plugin small. Avoid large dependencies; prefer browser-compatible packages.
- Release artifacts must end up at the top level of the plugin folder in the vault
  (`main.js`, `manifest.json`, `styles.css`).

### Import paths

- `@/*` maps to `src/*`, and `@tests/*` to `tests/*` in the test project. Declared as
  `paths` in `tsconfig.json` / `tsconfig.test.json` and mirrored in `jest.config.js`
  `moduleNameMapper`. esbuild reads the tsconfig itself, so there is nothing to configure
  in `esbuild.config.mjs`.
- Within one tree, `./sibling` and `../neighbour` stay relative; two levels up or more
  uses the alias. Crossing between `src/` and `tests/` always uses the alias. Keeping the
  one-level hop relative is what lets a whole feature folder be moved without editing its
  insides. `no-restricted-imports` enforces this for both trees.

### Source layout

- `features/core/views/TaskChuteView.ts` – main view lifecycle and UI orchestration
- `features/core/helpers/` – task loading, display predicates, and similar helpers
- `features/routine/services/RoutineService.ts` – routine frontmatter normalization and
  `isDue` logic
- `services/` – shared services such as DayState persistence and `PathService`
- `types/` – shared types (`TaskInstance`, `TaskChuteSettings`, …)

## Coding conventions

- Strict TypeScript (`"strict": true`) throughout `src/`.
- If a file grows past ~200–300 lines, consider splitting it.
- Give each file a single, well-defined responsibility.
- Avoid Node/Electron APIs when mobile compatibility matters; set `isDesktopOnly`
  accordingly.
- Prefer `async/await` over promise chains, and handle errors gracefully.

## Manifest rules (`manifest.json`)

- Required (non-exhaustive): `id` (matches the folder name for local dev), `name`,
  `version` (SemVer `x.y.z`), `minAppVersion`, `description`, `isDesktopOnly`.
  Optional: `author`, `authorUrl`, `fundingUrl` (string or map).
- Never change `id` after release — treat it as stable API.
- Keep `minAppVersion` accurate when adopting newer APIs.
- Canonical requirements: https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines
  (`obsidian-releases`' `validate-plugin-entry.yml` no longer exists; entry validation
  moved to the automated review on the developer dashboard.)
- The reproducible part of that review is `npm run review:obsidian` — it's also the first
  place `manifest.json` is actually validated.

## Agent do / don't

**Do**
- Add commands with stable IDs (don't rename once released).
- Provide defaults and validation in settings.
- Write idempotent code paths so reload/unload doesn't leak listeners or intervals.
- Use the `this.register*` helpers for anything needing cleanup.

**Don't**
- Introduce network calls without an obvious user-facing reason and documentation.
- Ship features requiring cloud services without clear disclosure and explicit opt-in.
- Store or transmit vault contents unless essential and consented.

## Scope of support

- Files the plugin itself breaks are bugs, and get fixed.
- Notes and data files (`*-state.json`, `*-tasks.json`, backups and the like) that the
  user edits by hand, or that something outside the plugin breaks (a sync tool's
  half-written or conflicting copy, an edit in another app, a crash mid-write), are out
  of scope. The plugin need not repair, restore or work around them, beyond not
  overwriting what it cannot read.
- Review findings that only happen with such files are resolved as out of scope.

## Domain notes

### Routine logic

- `RoutineService.parseFrontmatter` normalizes daily / weekly / monthly rules.
- `RoutineService.isDue(date, rule, movedTargetDate)` handles:
  - Daily intervals and the start anchor
  - Weekly intervals anchored to the start week's Monday
  - Monthly `week` (1..5 or `'last'`) combined with weekdays
  - `movedTargetDate`, which short-circuits to single-day visibility
  - Disabled rules, which return false
- Tests: `routine-service.test.ts`

### Execution logging & heatmap

- `ExecutionLogService.saveTaskLog(inst, durationSec)` writes to
  `<logDataPath>/YYYY-MM-tasks.json`:
  - Upserts `taskExecutions[date]`
  - Recomputes `dailySummary[date]` with a unique completed count (`completedTasks`)
  - Preserves `totalTasks` when already set from the UI count
  - Derives `procrastinatedTasks` and `completionRate`
- `TaskChuteView.updateTotalTasksCount()` saves the visible count.
- Tests: `execution-log-service.test.ts` covers unique counting and preservation.

### Deletion & duplication

- Routine duplicates live in `dayState.duplicatedInstances` with slot metadata.
- Non-routine duplicates track `instanceId`.
- Permanent deletion hides the base task for that day; temporary deletion hides only the
  instance.
- Specs: the `.kiro/steering/*` documents (slot, display, duplication, completed tasks).
