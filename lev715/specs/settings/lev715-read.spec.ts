import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { type PluginData, PROBE, PROBE_DATA, PROBE_FILES, kindOf, putAway, readIfThere, save, takeErrors } from "./lev715-shared"

// LEV-715: what Obsidian's loadData() gives for a settings file in each state, seen from a plugin that does nothing else.

test.use({ seedVault: PROBE_FILES })

const WHOLE = JSON.stringify({ example: true, list: [1, 2, 3], text: "a made-up setting" }, null, 2)

test("read", async ({ obsidian }) => {
  test.setTimeout(120_000)
  const { page, vaultDir } = obsidian
  const file = path.join(vaultDir, PROBE_DATA)
  const states: Record<string, string | null> = {
    missing: null,
    empty: "",
    cut: WHOLE.slice(0, 30),
    null: "null",
    whole: WHOLE,
    "empty object": "{}",
    "no access": WHOLE,
  }
  const answers: Record<string, { loadData: string }> = {}
  takeErrors(obsidian)
  for (const [state, content] of Object.entries(states)) {
    if (content === null) putAway(file)
    else fs.writeFileSync(file, content)
    if (state === "no access") fs.chmodSync(file, 0)
    const answer = await page.evaluate(
      async ([id, dataPath]) => {
        const plugin = window.app.plugins.plugins[id] as PluginData
        const adapter = window.app.vault.adapter as unknown as {
          exists(p: string): Promise<boolean>
          read(p: string): Promise<string>
        }
        const tell = async (what: () => Promise<unknown>) => {
          try {
            const value = await what()
            return value === undefined ? "undefined" : value === null ? "null" : `${typeof value} ${JSON.stringify(value)}`
          } catch (error) {
            return `threw ${(error as Error).name}: ${(error as Error).message.replace(/'\/.*'/, "(path)")}`
          }
        }
        return {
          loadData: await tell(() => plugin.loadData()),
          exists: await tell(() => adapter.exists(dataPath)),
          read: await tell(() => adapter.read(dataPath)),
        }
      },
      [PROBE, PROBE_DATA] as const,
    )
    if (state === "no access") fs.chmodSync(file, 0o644)
    await page.waitForTimeout(100)
    // Reading alone leaves the file as it is.
    const entry = { ...answer, console: takeErrors(obsidian), after: kindOf(readIfThere(file), WHOLE) }
    answers[state] = entry
  }

  // Whether a read in the same window can fall into a save.
  const together = await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as PluginData
    const data = { rows: Array.from({ length: 2_000 }, (_, i) => `row ${i} of made-up settings`) }
    await plugin.saveData(data)
    const seen: Record<string, number> = {}
    for (let i = 0; i < 200; i += 1) {
      const saving = plugin.saveData(data)
      const value = (await plugin.loadData()) as { rows?: unknown[] } | null
      const kind = value === null || value === undefined ? "nothing" : value.rows?.length === 2_000 ? "whole" : "other"
      seen[kind] = (seen[kind] ?? 0) + 1
      await saving
    }
    return seen
  }, PROBE)

  // Whether Obsidian tells a plugin that the file was changed by something else.
  await page.evaluate((id) => {
    const probe = window.app.plugins.plugins[id] as PluginData & { told: number }
    probe.told = 0
    probe.onExternalSettingsChange = () => {
      probe.told += 1
    }
  }, PROBE)
  const told = () => page.evaluate((id) => (window.app.plugins.plugins[id] as { told: number }).told, PROBE)
  await page.waitForTimeout(1_500)
  const toldBefore = await told()
  fs.writeFileSync(file, WHOLE)
  await page.waitForTimeout(4_000)
  const toldAfter = await told()

  save("read", {
    answers,
    loadDataWhileSaving: together,
    onExternalSettingsChange: { before: toldBefore, afterChangeFromOutside: toldAfter },
    console: takeErrors(obsidian),
  })
  expect(answers.whole.loadData).toContain("a made-up setting")
})
