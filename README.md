# TaskChute for Obsidian (TaskChute Plus)

[English](./README.md) | [日本語](./README.ja.md)

📖 **Documentation:** https://obsidian.levers.co.jp/

**Execute tasks, don't just organize them.**

TaskChute for Obsidian (TaskChute Plus) is the official TaskChute plugin for Obsidian.
TaskChute is a task management method created by Etsuo Ohashi, and this plugin is endorsed by
the TaskChute Association (一般社団法人タスクシュート協会), where he serves as representative director.

It is built for execution-first task management: you decide what to do now, run it,
and keep a reliable log of what actually happened.

## What You Can Do

- Manage daily tasks in one TaskChute view with date navigation.
- Start/stop tasks and track actual execution time.
- Group tasks by configurable time slots plus a `No time` section.
- Create and run routines (daily, weekly, monthly patterns).
- Move, duplicate, reset, and delete task instances with day-state persistence.
- Link tasks to projects and open project board views.
- Review history from execution logs and yearly heatmap data.
- Set reminder times per task.
- Comment on a running task, and leave comments for the day (today's comments).
- Assign a recipe to a task — a reusable way of working: definition of done, steps, quality checks, and constraints.
- Export tasks to Google Calendar URL scheme.
- AI tasks (Pro): hand off work to Claude Code, Codex, or Cursor and run it in a terminal (desktop only).
- Japanese/English UI (follows Obsidian's language setting).

## Commands

Available from Obsidian Command Palette:

- `Open TaskChute`
- `TaskChute settings`
- `Show today's tasks`
- `Reorganize idle tasks to current slot`
- `Duplicate selected task` (when TaskChute view is active)
- `Delete selected task` (when TaskChute view is active)
- `Reset selected task` (when TaskChute view is active)

## Getting Started

### Install in Obsidian

1. Open `Settings -> Community plugins`.
2. Install/enable `TaskChute Plus`.
3. Run the command `Open TaskChute`.

### First Task

You can create tasks from the TaskChute UI, or manually create a note in your task folder.

Minimal manual example:

```md
---
tags:
  - task
target_date: "2026-04-16"
scheduled_time: "09:00"
---

# Online consultation
```

`#task` in note body is also supported for legacy compatibility.

## Settings Overview

Open `TaskChute settings` to configure:

- Storage location mode (`vaultRoot` or `specifiedFolder`)
- Project folder path (optional, independent path)
- Review template path and filename pattern
- Day comments (off by default), recipe feature (off by default)
- Reminder default minutes
- Backup interval/retention for execution snapshots
- Custom time-slot boundaries and collapsible slot UI
- Google Calendar export defaults
- Pro settings: license activation, device seats, and the AI task options they unlock (desktop only)

Current default values in code:

- `backupIntervalHours: 2`
- `backupRetentionDays: 1`
- `defaultReminderMinutes: 5`
- `locationMode: vaultRoot`

## Default Paths

With default `vaultRoot` mode, TaskChute-managed folders are:

- `TaskChute/Tasks`
- `TaskChute/Logs`
- `TaskChute/Reviews`
- `TaskChute/Projects` — the project folder, unless you choose another one (`projectsFolder`). It is created when you make your first project.

A vault an earlier version set up keeps its singular folders (`Task`, `Log`, `Review`, `Project`): TaskChute uses whichever spelling the vault already has and never moves your files.

## AI tasks (Pro, desktop only)

Hand a task off to an AI agent (Claude Code / Codex / Cursor) and run it in a real terminal embedded in the "AI runs" pane below the task list. The interactive TUI renders there, the task's instructions are submitted automatically, and you can type into the session directly at any time — exactly as if you had launched the CLI in your own terminal.

See the official docs for details: [AI tasks and the Pro license](https://obsidian.levers.co.jp/howto/pro-license)

- Needs an activated **Pro license**. Enter your activation code in `TaskChute settings` → `Pro settings` and turn on `Enable AI tasks`. The same page lists the devices currently holding a seat and lets you release one. The activation code is stored per device and is not synced. See [Network use](#network-use) for what activation sends.
- Works on Windows (Windows 10 version 1809 or later), macOS, and Linux. It does not work on mobile. On macOS and Linux, the terminal runs on Node.js.
- The plugin only launches the CLI you already have: **Claude Code (`claude`), Codex (`codex`), and Cursor (`cursor-agent`) must be installed and authenticated separately by you.** The plugin itself handles no API keys. The CLI talks to its provider under the account you authenticated it with.
- The CLI is auto-detected. Only if detection fails, set the absolute path in the matching CLI path (advanced fallback) field in `Pro settings`.

### Network use

The plugin makes network requests for exactly one purpose: verifying a Pro license against the license API at `https://taskchute-license.levers.workers.dev`, over HTTPS.

- **When** — when you activate a code or release a device seat, when the `Pro settings` page lists the seats in use (throttled to at most one check a minute), and when the signed token stored on this device is close to expiring (checked every 12 hours; tokens are valid for 7 days). Between refreshes the token is verified offline, so a vault without a connection keeps working.
- **What is sent** — the license code, a random device id generated by this plugin, a device label (your machine's hostname, or its platform name, together with the vault name) so seats are distinguishable in the device list, the platform name, and the plugin version.
- **What is never sent** — no task, note, log or prompt content, and no telemetry or analytics of any kind. Nothing else in the plugin contacts the network.

### Files outside the vault

AI tasks need a few files on this device that are not in your vault. None of this happens on mobile or without a Pro license. Apart from finding the CLIs, which the `Pro settings` page also does, it happens only while AI tasks are turned on. None of these files is sent anywhere: the license check above is the plugin's only network use.

- **The CLIs' session files** — to list, search, and resume past conversations (session history), the plugin reads the files each CLI keeps in your home folder: `~/.claude/projects/` (Claude Code), `~/.codex/sessions/` and `~/.codex/session_index.jsonl` (Codex), `~/.cursor/chats/` (Cursor), and `~/.gemini/antigravity-cli/` (Antigravity). It only reads them. Cursor and Antigravity keep part of this in SQLite databases, which the plugin opens read-only. SQLite itself may then create `-shm` and `-wal` helper files next to a database. The conversations are not changed. The text the plugin extracts for search is kept in Obsidian's own storage on this device, not in the vault.
- **The CLIs' settings files** — to show which model a CLI uses by default, the plugin reads `~/.claude/settings.json`, `~/.codex/config.toml`, `~/.cursor/cli-config.json`, or `~/.gemini/antigravity-cli/settings.json`. Read only.
- **Finding the CLIs and Node.js** — so that it can start the CLIs and the terminal, the plugin looks for the CLIs and for the Node.js the terminal runs on in the usual install folders: Homebrew, `/usr/local/bin`, Node.js version managers in your home folder, and on Windows `%LOCALAPPDATA%`, `%APPDATA%`, `%ProgramFiles%`, `%USERPROFILE%`, and the like. In those folders it only checks that a file exists and can run. On macOS and Linux it runs your login shell to read its `PATH` and look the CLIs up. To list their models, it also runs Codex, Cursor, and Antigravity, which may ask their own services for the list.
- **Terminal broker files** — terminals run in a separate process, the broker, so that they keep running when Obsidian reloads. The broker keeps small files in the system's temporary folder (`$TMPDIR` on macOS, usually `/tmp` on Linux, `%TEMP%` on Windows), named `taskchute-plus-ai-broker-<hash>.json` and similar, where the hash comes from the vault's path. They hold the broker's local address and access token, the terminals it still has to stop, a record of the processes each terminal started (their ids and command names), and small Node.js and Python start-up hooks that let it stop every one of those processes. Node.js and Python programs that run in a terminal load these hooks (through `NODE_OPTIONS` and `PYTHONPATH`). The plugin creates and deletes these files. On macOS and Linux only your user account can read them. The broker accepts connections only from this device (`127.0.0.1`).
- **Terminal transcripts** — while a terminal is running, whether for an AI run or a plain terminal (+), its output is recorded in a transcript file in the same temporary folder. Small helper files sit next to it. On macOS and Linux, `.tty` and `.tty.pid` hold the terminal's device name and a process id. On Windows, `.fg` holds the process id, start time, and full command line (arguments included) of the newest program the terminal started. On macOS and Linux only your user account can read the transcript itself. An AI run's log note is made from what the terminal shows; the transcript is used only when that cannot be read. A plain terminal's transcript is not saved anywhere. When the terminal ends, the plugin deletes all of these files.
- **CLI exit markers** — for goal and project AI sessions (whose task ends when the AI CLI exits even if the terminal stays open as a shell), the plugin creates a small file named `taskchute-<runId>.cli-exit` in the same temporary folder. When the CLI exits, the terminal writes only the CLI's exit code and exit time (in Unix seconds) to it. On macOS and Linux only your user account can read it. The plugin deletes the file once read, or when the terminal ends.
- **The working directory** — an AI task runs its CLI in its working directory, which can be a folder outside the vault once you allow it on this device. What the CLI reads and writes there is up to the CLI and your instructions. The pane's file list reads that folder when you browse it, and writes a file only when you save an edit to it. It does not follow links that lead out of the folder. A plain terminal (+) opens your shell in that folder.
- **The run ledger** — while AI tasks are enabled, the plugin keeps a small run ledger in `~/.taskchute/runtime/`, so that other programs on this device can tell which AI runs are at work and how the recent ones ended. It is outside the vault so that it is never synced to another device. On macOS and Linux only your user account can read it; on Windows it has the permissions of your user folder, which we have not checked. It is never sent anywhere.
  - **The files** — three per vault, named after a hash of the vault's path: `<hash>.json` is the ledger, `<hash>.json.tmp` is the ledger while it is being written, and `<hash>.lock` says which Obsidian writes it when the vault is open in two.
  - **What is in the ledger** — for each AI run: its random run id, the task's id, the mode (conversation or terminal), the status, when it started and ended, and whether its log note was saved. A goal or project AI session also has `endsWithProcess: true` and, once its AI CLI has exited, the time of that in `cliEndedAt`. Its terminal can stay open as a shell, so its status can still be `running` after the CLI has ended: `cliEndedAt` tells the two apart. Runs that ended more than 7 days ago are removed. The lock holds a random id and a process id.
  - **What is never in it** — the task's name, the vault's path, the instructions, and what the AI answered.
  - The ledger starts once Obsidian has been closed and opened again after the update. Reloading the plugin alone is not enough.
  - If the ledger cannot be written, AI tasks run as usual and a notice says so once.
  - If you turn AI tasks off, or go back to an older version, the files stay and are no longer updated. You can delete them while Obsidian is closed.

### Creating AI tasks

AI tasks are created from the task creation screen by choosing `Task type` → `AI task` (for an existing task, use … → `🔁 Change task type`). The screen lets you choose the agent, the instructions (prompt), the execution mode (Manual / Auto mode / Skip permissions), the model, the reasoning mode, the working directory, and a recipe. These settings are saved to the task note's frontmatter and its `## Prompt` section.

```markdown
---
ai_task: true
ai_task_host: claude        # claude (default) / codex / cursor
ai_task_cwd: Projects/demo  # optional: working directory (vault-relative or absolute)
ai_task_args:               # execution mode, model, etc. chosen on screen
  - --permission-mode
  - auto
---

## Prompt

Summarize the open questions in this project and propose next steps.
```

- Of `ai_task_args`, only the arguments the creation screen can set are passed to the CLI. Any others are not used, and a notice is shown instead (so a synced or shared note cannot change what the CLI does on its own).
- "Skip permissions," and a working directory outside the vault (and, for Cursor, "Trust this folder"), need to be allowed on this device. The first ▶ run asks for confirmation, and the allowance is stored on this device only (not synced).

### Running

- Starting a task row with ▶ opens a terminal tab in the "AI runs" pane. + opens a plain terminal, ◫ splits the pane, and the file list lets you open files in the working directory.
- Each run saves a log note (the terminal transcript, colors stripped) under `TaskChute/AI/Logs/YYYY-MM/`, and log notes older than `Run log retention (days)` (default 30) are moved to the trash automatically. In conversation mode, every follow-up gets a log note of its own that links to the one before it; an earlier note past the retention period goes to the trash even while the conversation goes on, and the link to it then leads nowhere. `cost_usd` in a log note is the cost of that turn alone, and is left out when it cannot be told for sure. The pane shows the cost and the number of turns that Claude reports only for the first turn; for a follow-up, see `cost_usd` and `num_turns` in its log note.
- **Session history**: list and full-text search past Claude Code / Codex / Cursor conversations that ran in a vault folder, and resume one (command `Open AI session history`).
- **Automatic start**: an AI task that is a routine starts automatically at its scheduled time (checked once a minute, once a day). Because an automatic start cannot ask for confirmation, "Skip permissions" runs in auto mode unless it has already been allowed, and the task will not start in a working directory that has not been allowed.
- **Linking to a human task**: in the routine settings' "Obsidian integration" section, you can make an AI task start whenever a human task with a chosen name starts. Stopping, resetting, deleting, and moving the date stay linked too.
- **Recipes**: assign a recipe to an AI task and its definition of done, steps, quality checks, and constraints are attached to the first instructions sent to it.

### When the terminal is unavailable

- The terminal is used everywhere by default. Where it isn't available, the run uses conversation mode instead — the CLI runs non-interactively, events render as text in the pane, and follow-up instructions are sent from the pane's input box — and a notice says why.
- **Windows** runs the terminal inside a Windows pseudo console (ConPTY) hosted by the built-in Windows PowerShell, so nothing extra has to be installed. It needs Windows 10 version 1809 or later. The first terminal run checks that the pseudo console works on the machine; where it cannot (an older build, or PowerShell locked down by policy), it runs in conversation mode instead. On Windows the pane does not offer plain shell sessions (+ or split), and a terminal session ends when the CLI exits.
- **When a terminal will not start**: terminals run in a separate process (the broker) that keeps running across Obsidian reloads and updates. If the broker can no longer start terminals — after a Node.js upgrade, for example — and no other terminal is running, TaskChute starts a new broker and tries once more by itself. While terminals are running, use the "Restart terminals" button on the failure notice or the command `Restart AI terminals` (running terminals end).

## Development

### Requirements

- Node.js 18+
- npm

### Setup

```bash
npm install
```

### Scripts

```bash
npm run dev       # esbuild watch
npm run build     # production bundle
npm run lint      # eslint for src/tests
npm run test:unit        # jest (unit suites)
npm run test:integration # jest (*.integration.test.ts; spawns real processes)
```

### Release Artifacts

Obsidian loads these files from the plugin root:

- `main.js`
- `manifest.json`
- `styles.css`

## License

MIT

## Author

Hiroya Iizuka
