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
- AI tasks (Pro): hand off work to Claude Code, Codex, Cursor, or Antigravity and talk with it in a chat (desktop only).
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

Hand a task off to an AI agent (Claude Code / Codex / Cursor / Antigravity) and talk with it in a chat in the right sidebar. The task's instructions are sent automatically; you can write more at any time, answer what the agent asks for permission to do, and stop a reply.

See the official docs for details: [AI tasks and the Pro license](https://obsidian.levers.co.jp/howto/pro-license)

- Needs an activated **Pro license**. Enter your activation code in `TaskChute settings` → `Pro settings` and turn on `Enable AI tasks`. The same page lists the devices currently holding a seat and lets you release one. The activation code is stored per device and is not synced. See [Network use](#network-use) for what activation sends.
- Works on Windows, macOS, and Linux. It does not work on mobile.
- The plugin talks to the agents over the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) and only launches programs you installed and signed in to yourself: **Claude Code (`claude`), Node.js 22 or later and `@agentclientprotocol/claude-agent-acp` for Claude; Node.js and `@agentclientprotocol/codex-acp` for Codex; the CLI alone for Cursor (`cursor-agent`) and Antigravity (`agy`).** When something is missing, the chat says so, and its setup window shows what it is and the command that installs it on your OS. The plugin never installs anything itself. It handles no API keys. The agent talks to its provider under the account you signed in with.
- The programs are found automatically. Only if a CLI is not found, set its absolute path under `Model and path` in `Pro settings`. `Check` there tells whether an agent is ready to use.

### Network use

The plugin makes network requests for exactly one purpose: verifying a Pro license against the license API at `https://taskchute-license.levers.workers.dev`, over HTTPS.

- **When** — when you activate a code or release a device seat, when the `Pro settings` page lists the seats in use (throttled to at most one check a minute), and when the signed token stored on this device is close to expiring (checked every 12 hours; tokens are valid for 7 days). Between refreshes the token is verified offline, so a vault without a connection keeps working.
- **What is sent** — the license code, a random device id generated by this plugin, a device label (your machine's hostname, or its platform name, together with the vault name) so seats are distinguishable in the device list, the platform name, and the plugin version.
- **What is never sent** — no task, note, log or prompt content, and no telemetry or analytics of any kind. Nothing else in the plugin contacts the network.

### Files outside the vault

AI tasks need a few files on this device that are not in your vault. None of this happens on mobile or without a Pro license. It happens only while AI tasks are turned on. None of these files is sent anywhere: the license check above is the plugin's only network use.

- **The CLIs' session files** — to list, search, and go on with past chats, the plugin reads the files each CLI keeps in your home folder: `~/.claude/projects/` (Claude Code), `~/.codex/sessions/` and `~/.codex/session_index.jsonl` (Codex), `~/.cursor/chats/` (Cursor), and `~/.gemini/antigravity-cli/` (Antigravity). It only reads them. Cursor and Antigravity keep part of this in SQLite databases, which the plugin opens read-only. SQLite itself may then create `-shm` and `-wal` helper files next to a database. The conversations are not changed. The text the plugin extracts for search is kept in Obsidian's own storage on this device, not in the vault.
- **The CLIs' settings files** — to show which model a CLI uses by default, the plugin reads `~/.claude/settings.json`, `~/.codex/config.toml`, `~/.cursor/cli-config.json`, or `~/.gemini/antigravity-cli/settings.json`. Read only.
- **Finding the CLIs, the ACP adapters, and Node.js** — the plugin looks for them in the usual install folders: Homebrew, `/usr/local/bin`, Node.js version managers in your home folder, and on Windows `%LOCALAPPDATA%`, `%APPDATA%`, `%ProgramFiles%`, `%USERPROFILE%`, and the like. In those folders it only checks that a file exists and can run. On macOS and Linux it runs your login shell to read its `PATH` and look the programs up. To list their models, it also runs Codex, Cursor, and Antigravity, which may ask their own services for the list. When you press `Check` in the settings, the setup window is open, or an agent did not start, it runs them to read their version and whether you are signed in.
- **The working directory** — an AI task runs its agent in its working directory, which can be a folder outside the vault once you allow it on this device. What the agent reads and writes there is up to the agent, your instructions, and what you allow in the chat.
- **The run ledger** — while AI tasks are enabled, the plugin keeps a small run ledger in `~/.taskchute/runtime/`, so that other programs on this device can tell which AI runs are at work and how the recent ones ended. It is outside the vault so that it is never synced to another device. On macOS and Linux only your user account can read it; on Windows it has the permissions of your user folder, which we have not checked. It is never sent anywhere.
  - **The files** — three per vault, named after a hash of the vault's path: `<hash>.json` is the ledger, `<hash>.json.tmp` is the ledger while it is being written, and `<hash>.lock` says which Obsidian writes it when the vault is open in two.
  - **What is in the ledger** — for each AI run of a task: its random run id, the task's id, the mode (`chat`, `terminal`, or `headless`), the status, when it started and ended, and whether its log note was saved. A chat that belongs to no task is not in it. A chat that is not over also has `activity`, which is `working` (the AI is replying), `waiting` (it waits for you: a permission, a sign-in, something to install, or an AI that ended by itself), or `idle` (it waits for the next message), and `activityAt`, the time since when. While a run is not over, `updatedAt` at the top of the file is renewed every 30 seconds: if it is older than 180 seconds, read what such a run is doing as not known. A goal or project AI session in a terminal also has `endsWithProcess: true` and, once its AI CLI has exited, the time of that in `cliEndedAt`. Its terminal can stay open as a shell, so its status can still be `running` after the CLI has ended: `cliEndedAt` tells the two apart. Runs that ended more than 7 days ago are removed. The lock holds a random id and a process id.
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
- "Skip permissions," and a working directory outside the vault, need to be allowed on this device. The first ▶ run asks for confirmation, and the allowance is stored on this device only (not synced).

### Running

- Starting a task row with ▶ opens its chat in the right sidebar. The chat stays open after a reply, so that you can go on; ■ on the task, or × on the chat's tab or in the list, ends both. `New chat` starts one that belongs to no task.
- Each run of a task saves a log note under `TaskChute/AI/Logs/YYYY-MM/`, and log notes older than `Run log retention (days)` (default 30) are moved to the trash automatically. The conversation itself stays in the agent's own files.
- **Past chats**: the list shows and searches the Claude Code / Codex / Cursor / Antigravity conversations that ran in a vault folder (command `Open AI chats`). Open one to read it; send a message to go on with it.
- **Automatic start**: an AI task that is a routine starts automatically at its scheduled time (checked once a minute, once a day). A chat left open since an earlier day ends as of its last reply for that. If you used it today, or it is still working or waiting for you, it goes on, a notice says so, and the task starts within a minute of the chat being closed. Because an automatic start cannot ask for confirmation, "Skip permissions" runs in auto mode unless it has already been allowed, and the task will not start in a working directory that has not been allowed.
- **Linking to a human task**: in the routine settings' "Obsidian integration" section, you can make an AI task start whenever a human task with a chosen name starts. Stopping, resetting, and moving the date stay linked too. When you delete one of the two, a checkbox in the confirmation dialog decides whether the linked one goes too. It starts checked, except when you delete the AI task and the human task is not a routine, because the human task's note would go to the trash.
- **Recipes**: assign a recipe to an AI task and its definition of done, steps, quality checks, and constraints are attached to the first instructions sent to it.

### When a chat stops

- **Something is missing, or you are signed out**: the chat shows a card with `Open setup` or `Sign in`. Once it is solved, the message you sent goes out by itself.
- **The agent ended, or Obsidian was closed or reloaded**: the conversation so far is kept, and `Continue` goes on from there. The task's timer keeps running meanwhile, as that of any other task does: end it with ■, or with × on the chat.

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
