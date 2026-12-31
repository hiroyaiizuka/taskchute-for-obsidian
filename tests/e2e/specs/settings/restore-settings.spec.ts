import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import type { ObsidianSession } from "../../obsidian/launch"

// LEV-715: closed or reloaded in the middle of a save, Obsidian leaves the plugin's data.json empty.

const settingsFolder = `.obsidian/plugins/${PLUGIN_ID}`
const SETTINGS = JSON.stringify({ backupRetentionDays: 30, defaultReminderMinutes: 15 })
type Settings = { backupRetentionDays?: number }

async function startAgain(page: Page): Promise<void> {
  await page.reload()
  await page.waitForFunction((id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id], PLUGIN_ID)
}

/** Obsidian logs that it could not read the file, which is what these tests are about. Anything else still fails them. */
function forgetUnreadableFile({ errors }: ObsidianSession): void {
  errors.splice(0, errors.length, ...errors.filter((line) => !line.includes("failed to read JSON")))
}

test.describe("Get the settings back after their file was cut short", () => {
  test.use({ seedVault: { [`${settingsFolder}/data.json`]: SETTINGS } })

  test("the settings are those of before, and a notice says so", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const file = path.join(vaultDir, settingsFolder, "data.json")
    const copy = path.join(vaultDir, settingsFolder, "data-backup.json")
    await expect.poll(async () => fs.existsSync(copy) && (await readJsonFile<Settings>(copy)).backupRetentionDays).toBe(30)

    fs.writeFileSync(file, "")
    await startAgain(page)

    await expect(page.locator(".notice", { hasText: "restored from the saved copy" })).toBeVisible()
    await expect.poll(async () => (await readJsonFile<Settings>(file)).backupRetentionDays).toBe(30)
    await openTaskChute(page)
    forgetUnreadableFile(obsidian)
  })
})

test.describe("Choose to start with the defaults when the settings cannot be read and there is no copy", () => {
  test.use({ seedVault: { [`${settingsFolder}/data.json`]: '{"backupRetentionDays": 3' } })

  test("nothing is written until the button is pressed, and then TaskChute starts", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const folder = path.join(vaultDir, settingsFolder)
    const files = () => fs.readdirSync(folder).filter((name) => name.endsWith(".json") && name !== "manifest.json").sort()
    const command = `${PLUGIN_ID}:open-taskchute-view`
    const notice = page.locator(".notice", { hasText: "TaskChute has not started" })
    await expect(notice).toBeVisible()

    // Longer than the second after which a started plugin saves the folder names.
    await page.waitForTimeout(2_000)
    expect(files()).toEqual(["data.json"])
    expect(fs.readFileSync(path.join(folder, "data.json"), "utf8")).toBe('{"backupRetentionDays": 3')
    expect(await page.evaluate((id) => id in window.app.commands.commands, command)).toBe(false)

    await notice.getByRole("button").click()
    await page.waitForFunction((id) => id in window.app.commands.commands, command)
    await openTaskChute(page)

    await expect.poll(files).toEqual(["data-backup.json", expect.stringMatching(/^data-unreadable-\d+\.json$/), "data.json"])
    expect((await readJsonFile<Settings>(path.join(folder, "data.json"))).backupRetentionDays).toBe(1)
    forgetUnreadableFile(obsidian)
  })
})
