# Backups

While a person works, the plugin copies the month's log and day state (comments, order, what was deleted for a day) into a backup by itself. A person can put a month back to one of those moments.

## Sub-features

- Take a backup of both files before a change, at most once per interval.
- Delete old backups, but keep one that can still be restored.
- Pick a backup, look at its records day by day, and restore it.
- Refuse a backup that cannot be read.

## How to get to it (user POV)

- Taking a backup needs no action. The backups are in `TaskChute/Logs/backups/<month>/`.
- To restore, open the list, press the menu button at the top left (`Open navigation`), then `Log`, then `🔄 Restore data`. Pick a line, press `Restore this version`, then `Restore` in `Confirm restore`. No command opens this dialog.
- Settings → TaskChute Plus, under `Log`: `Backup interval (hours)` (2 by default) and `Backup retention (days)` (1 by default).

## Driving it with Playwright

Preconditions: the specs turn day comments on where they need them. `keep-restorable-backup.spec.ts` puts backups with an old file date into the vault. In `restore-backup.spec.ts` the plugin takes them itself.

- **Take a backup and restore it.** Write two [day comments](./comments.md), delete the first, write a third, then restore the only backup. Run `npm run test:e2e -- specs/settings/restore-backup.spec.ts -g "comments back to that moment"`. The first comment makes no backup. The second makes one pair, `<time>.json` and `<time>.state.json`. After the restore a notice says `Log data restored successfully`, and only the first comment is in the window and in `<month>-state.json`. The window still shows it alone after the list opens again.
- **Bring back a routine deleted for today.** Restore a backup from before the deletion. Run `npm run test:e2e -- specs/settings/restore-backup.spec.ts -g "before a routine was deleted for today"`. Deleting inside the interval makes no second backup. After the restore the [routine](./routines.md) is one row again.
- **Keep a routine deleted for today.** Delete it, let a backup be taken, add it again, then restore that backup. Run `npm run test:e2e -- specs/settings/restore-backup.spec.ts -g "after a routine was deleted for today"`. The row is gone, also after the list opens again. The comment written after the deletion is gone too.
- **Restore when the day state file is broken.** The file breaks and both backups are older than the retention. Run `npm run test:e2e -- specs/settings/keep-restorable-backup.spec.ts -g "that broke while Obsidian was closed"`. Opening the list deletes the older backup and keeps the newer one. Restoring it brings its comment back to the window and the file. The spec breaks the file while Obsidian is open but the list is not.
- **Refuse a backup with a broken day state.** Pick the newest of two backups, whose `.state.json` is broken, and confirm. Run `npm run test:e2e -- specs/settings/keep-restorable-backup.spec.ts -g "whose day state cannot be read"`. Both lines are still in the dialog, the log does not get the task of that backup, and the day state file is unchanged.
- **Delete old backups.** Open the list with a backup of three days ago and one of an hour ago. Run `npm run test:e2e -- specs/settings/keep-restorable-backup.spec.ts -g "loses its backups older than the retention"`. Only the pair of an hour ago is left in the folder.
- **Keep the only backup, even a broken one.** Run `npm run test:e2e -- specs/settings/keep-restorable-backup.spec.ts -g "whose only backup cannot be read"`. The pair stays, while another month loses its older one.
- **Keep a whole backup over a newer broken one.** The newer pair has a broken log. Run `npm run test:e2e -- specs/settings/keep-restorable-backup.spec.ts -g "whose execution log cannot be read"`. The newer pair is deleted and the older one stays.
- **Do not read the backups again.** Close and open the list. Run `npm run test:e2e -- specs/settings/keep-restorable-backup.spec.ts -g "reads no backups again"`. The plugin reads no backup file in the three seconds after the second opening.
- **Not covered yet: finished tasks in a backup.** No spec takes a backup by stopping a task, or checks that a restore brings [log](./log.md) records back. No backup the specs restore holds a finished task.
- **Not covered yet: the preview.** Every spec goes through `Confirm restore`, but none checks `Execution records for …`, `Previous day` or `Next day`.
- **Not covered yet: messages and ways out of the dialog.** No spec checks `No backups found.`, `Select the version you want to restore.`, `Could not restore this backup. Try an older one.` or `Cancel`.
- **Not covered yet: the two settings.** No spec types in them. One spec sets a short interval directly in the plugin settings, and no spec changes the retention.

## Gotchas

- The first write of a month creates the file and backs up nothing. The next one saves the state from before it, so a backup never holds the change that caused it.
- The log and the day state share one interval per month. To get a second backup in a test, set the interval to a part of an hour in the plugin settings. The settings screen takes 1 hour or more.
- Old backups are deleted when the list opens, at most once an hour while Obsidian runs. Put the test files in place before the first opening.
- Age is the date of the file, not the time in its name. A copy written now with an old name is not deleted.
- A backup of the log alone, from a month with no day state file, is never the one that is kept.
- A restore replaces the whole month, not one day. Other months and the task notes are left alone.
- A broken file logs errors on purpose. Every spec fails on console errors, so a new one must take out the ones it expects.
