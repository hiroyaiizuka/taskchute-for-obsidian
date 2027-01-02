import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { reloadWindow, turnOnMobileLayout } from "../../helpers/reloadWindow"

// Checks how the other specs reload the window (helpers/reloadWindow.ts), not the plugin. LEV-864.
// Obsidian empties a settings file and then writes it. Here a second and a half passes in between,
// so the reload always falls in the middle of the save.

const WRITE_MS = 1_500

/** Starts a save of core-plugins.json and returns while the file is empty. */
async function startSlowSave(page: Page, file: string): Promise<void> {
  await page.evaluate(
    async ([name, ms]) => {
      const { internalPlugins, vault } = window.app as unknown as {
        internalPlugins: { requestSaveConfig: { (): void; run(): unknown } }
        vault: { adapter: { fsPromises: { writeFile: (target: string, text: string, ...rest: unknown[]) => Promise<void> } } }
      }
      const files = vault.adapter.fsPromises
      const write = files.writeFile.bind(files)
      await new Promise<void>((emptied) => {
        files.writeFile = async (target, text, ...rest) => {
          if (!target.endsWith(name)) return write(target, text, ...rest)
          await write(target, "", ...rest)
          emptied()
          await new Promise((next) => window.setTimeout(next, ms))
          await write(target, text, ...rest)
        }
        internalPlugins.requestSaveConfig()
        internalPlugins.requestSaveConfig.run()
      })
    },
    [path.basename(file), WRITE_MS] as const,
  )
  expect(fs.readFileSync(file, "utf8"), "the save is under way").toBe("")
}

test.describe("Reload the window while Obsidian saves its settings", () => {
  for (const [how, reload] of [
    ["reloaded", reloadWindow],
    ["turned to the mobile layout", turnOnMobileLayout],
  ] as const) {
    test(`${how} by the helper, the next window reads whole settings`, async ({ obsidian: { page, vaultDir, errors } }) => {
      const file = path.join(vaultDir, ".obsidian", "core-plugins.json")
      const old = await page.evaluate(() => performance.timeOrigin)
      await startSlowSave(page, file)

      await reload(page)

      await page.waitForFunction(
        ([before, id]) => performance.timeOrigin !== before && window.app?.workspace?.layoutReady === true && !!window.app.plugins?.plugins?.[id],
        [old, PLUGIN_ID] as const,
        { timeout: 30_000 },
      )
      expect(errors).toEqual([])
      await readJsonFile(file)
    })
  }

  test("reloaded without the helper, the next window cannot read them", async ({ obsidian: { page, vaultDir, errors } }) => {
    await startSlowSave(page, path.join(vaultDir, ".obsidian", "core-plugins.json"))

    await page.reload()

    await expect.poll(() => errors.join("\n"), { timeout: 30_000 }).toContain("Unexpected end of JSON input")
    // Whatever else that window complains of is not judged here, nor whether it gets ready.
    await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 15_000 }).catch(() => undefined)
    errors.splice(0)
  })
})
