import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../../fixtures"
import { project, data, note, change } from "./common"
import { readJsonFile } from "../../helpers/readJsonFile"
import { record, step } from "./trace"

const old = "TaskChute/Project/Other.md"
test.use({seedVault: {
  [project]: note, [old]: note,
  [data]: JSON.stringify({ dayCommentsEnabled: false, defaultReminderMinutes: 37 }),
}})

// The folder check changes one setting, closes the window and restarts at once. Both versions repeat that here.
for (let launch = 1; launch <= 12; launch++) {
  test("close and restart " + launch, async ({obsidian}) => {
    await change(obsidian.page, "dayCommentsEnabled", true)
    step("restart")
    await obsidian.reopen()
    const saved = await readJsonFile<{dayCommentsEnabled: boolean, defaultReminderMinutes: number}>(path.join(obsidian.vaultDir, data))
    record("reread", {day:saved.dayCommentsEnabled, minutes:saved.defaultReminderMinutes})
    expect([saved.dayCommentsEnabled, saved.defaultReminderMinutes]).toEqual([true, 37])
    for (const file of [project, old]) expect(fs.readFileSync(path.join(obsidian.vaultDir, file), "utf8")).toBe(note)
  })
}
