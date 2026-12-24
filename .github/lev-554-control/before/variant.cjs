// LEV-542: builds the fix with one of its steps taken out or moved, to compare
// how often the page crashes. Only the disposable checkout is changed.
const { execFileSync } = require("node:child_process")
const fs = require("node:fs")
const path = require("node:path")

const SAVES = "src/features/ai-task/finishObsidianConfigSaves.ts"
const LATE = "src/features/ai-task/reloadOnceEnabled.ts"
const MAIN = "src/main.ts"
const variants = {
  whole: [],
  // The files are swapped in as for the fix, but nothing waits: 3.1.4's behaviour.
  nowait: [[MAIN, "await finishObsidianConfigSaves(this.app, this.manifest.id)", "void finishObsidianConfigSaves"]],
  // late.patch: onload returns at once; saves, detach and reload follow once Obsidian has enabled the plugin.
  late: [],
  // sealed.patch: late, but it goes on until no save can have begun behind its last read.
  sealed: [],
  // The same, but it only lets 1.5 s pass and asks Obsidian for no save.
  timed: [[LATE, "if (isOn()) await finishObsidianConfigSaves(app)", "void finishObsidianConfigSaves\n    if (isOn()) await sleepWithStableTimer(1_500)"]],
  // The fix, but without any wait when the plugin is not in the list.
  skip: [[SAVES, "if (!plugins.enabledPlugins.has(pluginId)) saves[0].cancel()", "if (!plugins.enabledPlugins.has(pluginId)) {\n    saves[0].cancel()\n    return\n  }"]],
  // loop.patch: the fix, but it goes on until nothing is booked, and does not wait at all when the plugin is not in the list.
  loop: [],
  // The same, but when the plugin is not in the list it still waits for a write under way.
  loopwait: [[SAVES, "saves[0].cancel()\n    return\n", "saves[0].cancel()\n    return readBack(app)\n"]],
  // rest.patch: the fix, but it goes on until nothing is booked. A plugin not in the list has the list save cancelled in every round.
  looprest: [],
  // The booked list save stays booked instead of being cancelled.
  nocancel: [[SAVES, "saves[0].cancel()", "saves.shift()"]],
  noread: [[SAVES, "of ['app', 'appearance', 'core-plugins', 'community-plugins']", "of [] as string[]"]],
  nolimit: [
    [SAVES, /  const limit = .*\n/, ""],
    [SAVES, "[runAndReadBack(app, pluginId), limit]", "[runAndReadBack(app, pluginId)]"],
  ],
  // Touches nothing of Obsidian's, and only lets about as much time pass.
  sleep: [[SAVES, "await Promise.race([runAndReadBack(app, pluginId), limit])", "void limit.catch(() => undefined)\n  void runAndReadBack\n  await sleepWithStableTimer(8)"]],
  sleep500: [[SAVES, "await Promise.race([runAndReadBack(app, pluginId), limit])", "void limit.catch(() => undefined)\n  void runAndReadBack\n  await sleepWithStableTimer(500)"]],
  // The settings window is closed before the wait.
  closed: [[MAIN, "await finishObsidianConfigSaves(this.app, this.manifest.id)", "(this.app as unknown as { setting: { close(): void } }).setting.close()\n      await finishObsidianConfigSaves(this.app, this.manifest.id)"]],
}
const name = process.argv[2]
if (!variants[name]) throw new Error(`Unknown variant ${name}`)
const patch = { late: "late.patch", timed: "late.patch", sealed: "sealed.patch", loop: "loop.patch", loopwait: "loop.patch", looprest: "rest.patch" }[name]
if (patch) {
  if (!/^(loop|rest)/.test(patch)) fs.rmSync(LATE, { force: true })
  execFileSync("patch", ["-p1", "--no-backup-if-mismatch", "-i", path.join(__dirname, patch)], { stdio: "inherit" })
}
for (const [file, from, to] of variants[name]) {
  const text = fs.readFileSync(file, "utf8")
  const next = text.replace(from, to)
  if (next === text) throw new Error(`${name}: nothing to replace in ${file}`)
  fs.writeFileSync(file, next)
}
console.log(`Variant ${name}: ${variants[name].length} edits`)
