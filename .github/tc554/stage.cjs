// Only the disposable test harness is instrumented. Fail closed on harness drift.
const fs = require("node:fs")
const path = require("node:path")
const dir = path.resolve(process.argv[2], "tests/e2e")
if (dir === path.resolve(__dirname, "../../tests/e2e")) throw Error("Need disposable checkout")
fs.cpSync(path.resolve(__dirname, "../../tests/e2e/specs/tc554"), path.join(dir,"specs/tc554"), {recursive:true})
if (process.env.TC_GROUP.startsWith("moves-")) {
  fs.cpSync(path.resolve(__dirname, "../../tests/e2e/specs/tc554-moves"), path.join(dir,"specs/tc554-moves"), {recursive:true})
}
if (process.env.TC_GROUP.startsWith("two-tabs-")) {
  const spec = process.env.PART + ".spec.ts"
  fs.cpSync(path.resolve(__dirname, "../../tests/e2e/specs/two-tabs"), path.join(dir,"specs/two-tabs"), {
    recursive: true,
    filter: file => !file.endsWith(".spec.ts") || path.basename(file) === spec,
  })
}
function patch(name, edits) {
  const file = path.join(dir, name)
  let data = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")
  for (const [before, after] of edits) {
    if (data.split(before).length !== 2) throw Error("Harness changed: " + name)
    data = data.replace(before, () => after)
  }
  fs.writeFileSync(file, data)
}
patch("obsidian/launch.ts", [
  ["import net from", 'import { watch } from "../specs/tc554/trace"\nimport net from'],
  // A real key press before the harness reload satisfies Chromium's user-activation requirement.
  ["await page.reload()", 'watch(page)\n    await page.keyboard.press("Shift")\n    await page.reload()'],
  [`  try {
    return await launchOnce(options, opened)
  } catch (error) {
    if (!windowWasClosed(error)) throw error
    return launchOnce(options, opened)
  }`, "  return launchOnce(options, opened)"],
])
patch("fixtures.ts", [
  ["import fs from", 'import { begin, finish, record, expectedConsole } from "./specs/tc554/trace"\nimport fs from'],
  ["const session = await launchObsidian", "begin(testInfo.title, testInfo.testId)\n    const session = await launchObsidian"],
  ["await use(session)", 'await use(session)\n      record("operations", { ok: testInfo.errors.length === 0 })'],
  ['"console errors / uncaught exceptions in Obsidian").toEqual([])', '"console errors / uncaught exceptions in Obsidian").toEqual(expectedConsole())'],
  ["await session.close()", 'await session.close()\n      expect(finish(), "all windows").toBe(0)'],
])
patch("helpers/tc554.ts", [["errors.splice(i, 1)", "// Preserve every Chromium error for the gate."]])
