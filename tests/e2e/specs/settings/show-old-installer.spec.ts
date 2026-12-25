import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"

// LEV-762: with an old installer, closing the settings can cost part of an AI's
// reply. Pro settings says so, and how to put it right.

const TEXT = {
  en: { pro: "Pro settings", ai: "Enable AI tasks", notice: "Your Obsidian installer is out of date", button: "Open the download page" },
  ja: { pro: "Pro 設定", ai: "AIタスクを有効化", notice: "Obsidian のインストーラーが古くなっています", button: "ダウンロードのページを開く" },
} as const

type WithProcess = Window & { process: { versions: { electron: string } } }

/** Whether this Obsidian comes from the old installer that the suite pins (1.13.7, on Electron 43.3). */
async function hasOldInstaller(page: Page): Promise<boolean> {
  const electron = await page.evaluate(() => (window as unknown as WithProcess).process.versions.electron)
  return /^43\.3\./.test(electron)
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

    test("Pro settings says so while AI is on, and opens the download page", async ({ obsidian }) => {
      const { page } = obsidian
      test.skip(!(await hasOldInstaller(page)), "This Obsidian has a newer installer")
      await enableAiTasks(page, "")
      const settings = await openSettings(page)
      await expect(await searchFor(settings, text.notice)).toContainText(text.notice)
      await searchFor(settings, "")
      await settings.locator(".setting-item", { hasText: text.pro }).first().click()

      const notice = settings.locator(".setting-item", { hasText: text.notice })
      await expect(notice).toBeVisible()
      // Right under the switch it belongs to.
      const aiSwitch = settings.locator(".setting-item", { hasText: text.ai })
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

      await aiSwitch.locator(".checkbox-container").click()
      await expect(notice).toBeHidden()
      await capture(settings, `ai-off-${language}`)
      await expect(await searchFor(settings, text.ai)).toContainText(text.ai)
      await expect(await searchFor(settings, text.notice)).not.toContainText(text.notice)
      await searchFor(settings, "")
      await aiSwitch.locator(".checkbox-container").click()
      await expect(notice).toBeVisible()
    })

    test("Pro settings says nothing with a new installer", async ({ obsidian }) => {
      const { page } = obsidian
      if (await hasOldInstaller(page)) {
        await page.evaluate(() => {
          const { process } = window as unknown as WithProcess
          Object.defineProperty(process, "versions", { value: { ...process.versions, electron: "45.3.4" } })
        })
      }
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
