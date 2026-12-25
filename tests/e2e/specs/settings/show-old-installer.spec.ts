import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, activateProLicense, enableAiTasks } from "../../helpers/aiTask"

// LEV-762: with an old installer, closing the settings can cost part of an AI's
// reply. Pro settings says so, and how to put it right.

const TEXT = {
  en: { pro: "Pro settings", ai: "Enable AI tasks", notice: "Your Obsidian installer is out of date", button: "Open the download page" },
  ja: { pro: "Pro 設定", ai: "AIタスクを有効化", notice: "Obsidian のインストーラーが古くなっています", button: "ダウンロードのページを開く" },
} as const

/** Tells the plugin which Electron it runs on, so the tests hold for whichever Obsidian drives them. */
async function runOnElectron(page: Page, electron: string): Promise<void> {
  await page.evaluate((version) => {
    const { process } = window as unknown as { process: { versions: { electron: string } } }
    Object.defineProperty(process, "versions", { value: { ...process.versions, electron: version } })
  }, electron)
}

/** The settings of TaskChute, in the window of their own where Obsidian opens one. */
async function openSettings(page: Page): Promise<Page> {
  const popout = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null)
  await page.evaluate((id) => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
    ;(window.app.setting.activeTab as { update?: () => void } | undefined)?.update?.()
  }, PLUGIN_ID)
  const settings = (await popout) ?? page
  await settings.waitForLoadState()
  return settings
}

async function searchFor(settings: Page, query: string) {
  await settings.locator('.setting-search-container input[type="search"]').fill(query)
  return settings.locator(".setting-search-results")
}

async function capture(settings: Page, name: string): Promise<void> {
  const dir = process.env.LEV762_SCREENSHOT_DIR
  if (!dir) return
  fs.mkdirSync(dir, { recursive: true })
  await settings.setViewportSize({ width: 1000, height: 760 })
  // The page slides in from the side.
  await settings.waitForTimeout(1_000)
  await settings.screenshot({ path: path.join(dir, `${name}.png`) })
}

for (const language of ["en", "ja"] as const) {
  const text = TEXT[language]
  test.describe(`Hear about an old installer, in ${language}`, () => {
    test.use({ language })

    test("Pro settings says so once AI is turned on, and opens the download page", async ({ obsidian }) => {
      const { page } = obsidian
      await runOnElectron(page, "43.3.0")
      await activateProLicense(page)
      const settings = await openSettings(page)
      await expect(await searchFor(settings, text.ai)).toContainText(text.ai)
      await expect(await searchFor(settings, text.notice)).not.toContainText(text.notice)
      await searchFor(settings, "")
      await settings.locator(".setting-item", { hasText: text.pro }).first().click()

      const notice = settings.locator(".setting-item", { hasText: text.notice })
      const aiSwitch = settings.locator(".setting-item", { hasText: text.ai })
      await expect(aiSwitch).toBeVisible()
      await expect(notice).toBeHidden()
      await expect(settings.locator(".setting-item:visible").filter({ hasText: /^\s*$/ })).toHaveCount(0)

      await aiSwitch.locator(".checkbox-container").click()
      await expect(notice).toBeVisible()
      // Right under the switch it belongs to.
      await expect(aiSwitch.locator("xpath=following-sibling::*[1]")).toContainText(text.notice)
      await capture(settings, `old-installer-${language}`)

      for (const target of new Set([page, settings])) {
        await target.evaluate(() => {
          window.open = (url) => {
            document.body.dataset.opened = String(url)
            return null
          }
        })
      }
      await notice.getByRole("button", { name: text.button }).click()
      const opened = () => Promise.all([page, settings].map((target) => target.evaluate(() => document.body.dataset.opened)))
      await expect.poll(opened).toContain("https://obsidian.md/download")

      await expect(await searchFor(settings, text.notice)).toContainText(text.notice)
      await searchFor(settings, "")
      await aiSwitch.locator(".checkbox-container").click()
      await expect(notice).toBeHidden()
    })

    test("Pro settings says nothing with a new installer", async ({ obsidian }) => {
      const { page } = obsidian
      await runOnElectron(page, "45.3.4")
      await enableAiTasks(page, "")
      const settings = await openSettings(page)
      await expect(await searchFor(settings, text.ai)).toContainText(text.ai)
      await expect(await searchFor(settings, text.notice)).not.toContainText(text.notice)
      await searchFor(settings, "")
      await settings.locator(".setting-item", { hasText: text.pro }).first().click()
      await expect(settings.locator(".setting-item", { hasText: text.ai })).toBeVisible()
      await expect(settings.locator(".setting-item:visible", { hasText: text.notice })).toHaveCount(0)
      await capture(settings, `new-installer-${language}`)
    })
  })
}
