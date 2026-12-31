const fs = require("node:fs")
const path = require("node:path")
function trace(name, patches) {
  const file = path.join(process.argv[2], "src/services", name + ".ts")
  let source = fs.readFileSync(file, "utf8")
  for (const [anchor, msg] of patches) {
    if (!source.includes(anchor)) throw new Error(anchor)
    source = source.replace(anchor, ';(globalThis.tc554Probe ??= []).push({time:Date.now(),' + msg + '});\n  ' + anchor)
  }
  fs.writeFileSync(file, source)
}
trace("observedRename", [
  ["let names = taken.get(app.vault)", "stage:'taken', path:file.path, layout:app.workspace.layoutReady"],
  ["return !protectedPath(app, file.path)", "stage:'couldHaveStartedHere', path:file.path, start, taken:takenSince(app,file.path,file), removed:removed.get(app.vault)?.get(file.path), protected:protectedPath(app,file.path)"],
  ["let paths = disputes.get(app.vault)", "stage:'dispute', path, id, why:typeof why === 'string' ? why : 'other'"]
])
trace("runningTaskFile", [
  ["if (!base || paths.hasConflictingFolders?.('log'))", "stage:'base', base, conflict:paths.hasConflictingFolders?.('log')"],
  ["if (!folder || !timerFile)", "stage:'files', folder:!!folder, timer:!!timerFile"],
  ["if (!Array.isArray(entries) || !current())", "stage:'records', current:current(), n:entries.length"],
  ["if (!(file instanceof TFile) || file.basename", "stage:'candidate', taskPath, title:row.taskTitle, basename:file?.basename"],
  ["if (!stat || !(stat.ctime", "stage:'stat', start, ctime:stat?.ctime, mtime:stat?.mtime, parent:await adapter.stat(file.parent.path)"],
  ["if (!snapshots.size) return", "stage:'snapshots', n:snapshots.size"],
  ["if (current() && sameFile()) assigning.set", "stage:'assign', current:current(), id"],
  ["await adapter.process(path, raw =>", "stage:'process', current:current(), protected:protectedPath(app,taskPath)"],
  ["if (!matches.length) return raw", "stage:'matches', n:matches.length"]
])
