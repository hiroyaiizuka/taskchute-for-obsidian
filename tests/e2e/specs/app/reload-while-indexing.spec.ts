import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { LARGE_FOLDER, TODAY_TASKS, thousandNotes } from "../../helpers/largeVault"
import { watchIndex } from "../../helpers/noteIndex"

// LEV-863: once in six runs Obsidian's index did not get all of a thousand notes
// after the window was reloaded while it was at them, and never went on. This
// reloads again and again, with the plugin and without it, and says what there is
// to see whenever the index stops. It changes nothing in how long that may take.
//
// Skipped unless TASKCHUTE_E2E_RELOADS says how many times, such as 40. To compare
// with an older build, copy this file, helpers/largeVault.ts and helpers/noteIndex.ts
// there.

const RELOADS = Number(process.env.TASKCHUTE_E2E_RELOADS ?? 0)
/** The index took about a second for all of them; this long without one more note means that it stopped. */
const STILL_MS = 15_000
/** Enough to compare. Each takes a while. */
const MOST_STOPS = 5
const VIEW = "taskchute-view"

/** The window is up, and so is the plugin if it is on. */
async function waitUntilUp(page: Page, withPlugin: boolean): Promise<void> {
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  if (withPlugin) await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
}

/** Every note changed by another program: the index has to read them all again. */
function rewriteNotes(vaultDir: string, round: number): void {
  for (const [file, text] of Object.entries(thousandNotes(round))) {
    fs.writeFileSync(path.join(vaultDir, file), text)
  }
}

/** What a person would see: how many of today's tasks the list has while the index is stopped. */
async function openList(page: Page): Promise<string> {
  await page.evaluate((command) => window.app.commands.executeCommandById(command), `${PLUGIN_ID}:open-taskchute-view`)
  const rows = page.locator(".taskchute-view-root .task-item[data-task-path]")
  const started = Date.now()
  while ((await rows.count()) < TODAY_TASKS && Date.now() - started < 10_000) await page.waitForTimeout(50)
  const line = page.locator(".taskchute-view-root .tc-reading")
  const text = (await line.count()) > 0 ? await line.first().textContent() : "no line above it"
  const result = `The list, opened then: ${await rows.count()} of the ${TODAY_TASKS} tasks of today after ${Date.now() - started} ms, ${text}`
  await page.evaluate((view) => window.app.workspace.detachLeavesOfType(view), VIEW)
  return result
}

test.describe("Reload Obsidian while it indexes a thousand notes", () => {
  test.skip(RELOADS === 0, "a search for a rare stop; set TASKCHUTE_E2E_RELOADS to run it")
  test.use({ isolatedHome: true, seedVault: thousandNotes(0) })

  for (const withPlugin of [true, false]) {
    test(`the index has every note in the end, with the plugin ${withPlugin ? "on" : "off"}`, async ({ obsidian }) => {
      test.setTimeout(60_000 + RELOADS * 10_000 + MOST_STOPS * 40_000)
      const { page, vaultDir } = obsidian
      if (!withPlugin) {
        await page.evaluate(
          (id) => (window.app.plugins as unknown as { disablePluginAndSave(id: string): Promise<void> }).disablePluginAndSave(id),
          PLUGIN_ID,
        )
      }

      const took: number[] = []
      const stops: string[] = []
      for (let round = 0; round < RELOADS && stops.length < MOST_STOPS; round++) {
        if (round > 0) {
          rewriteNotes(vaultDir, round)
          await page.reload()
          await waitUntilUp(page, withPlugin)
        }
        // The run that stopped reloaded 200 ms after this; the others come at it sooner and later.
        const delay = round === 0 ? 200 : ((round * 7) % 12) * 50
        await page.waitForTimeout(delay)
        await page.reload()
        await waitUntilUp(page, withPlugin)

        const { ms, stopped } = await watchIndex(page, { ...LARGE_FOLDER, round }, STILL_MS)
        if (stopped === null) {
          took.push(ms)
          continue
        }
        const list = withPlugin ? `\n${await openList(page)}` : ""
        stops.push(`Reload ${round + 1}, ${delay} ms after the window was up:\n${stopped}${list}`)
        console.log(stops[stops.length - 1])
      }

      const sorted = [...took].sort((a, b) => a - b)
      console.log(
        `Plugin ${withPlugin ? "on" : "off"}: ${took.length + stops.length} reloads, the index stopped ${stops.length} times. ` +
          `Otherwise it had every note after ${sorted[Math.floor(sorted.length / 2)] ?? "-"} ms (${sorted[0] ?? "-"} to ${sorted[sorted.length - 1] ?? "-"}).`,
      )
      expect(stops, stops.join("\n\n")).toEqual([])
    })
  }
})
