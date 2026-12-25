import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"

// LEV-762: with an old installer, closing the settings can cost part of an AI's
// reply. Pro settings says so, and how to put it right.

const TEXT = {
  en: { pro: "Pro settings", ai: "Enable AI tasks", notice: "Your Obsidian installer is out of date", button: "Open the download page", query: "installer" },
  ja: { pro: "Pro 設定", ai: "AIタスクを有効化", notice: "Obsidian のインストーラーが古くなっています", button: "ダウンロードのページを開く", query: "インストーラー" },
} as const
type Language = keyof typeof TEXT

const electronMajorMinor = (page: Page) =>
  page.evaluate(() => (window as unknown as { process: NodeJS.Process }).process.versions.electron.split(".").map(Number))

/** The settings, in the window of their own where Obsidian opens one. */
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

async function capture(settings: Page, name: string): Promise<void> {
  const dir = process.env.LEV762_SCREENSHOT_DIR
  if (!dir) return
  fs.mkdirSync(dir, { recursive: true })
  await settings.setViewportSize({ width: 980, height: 760 })
  await settings.screenshot({ path: path.join(dir, `${name}.png`) })
}

for (const language of ["en", "ja"] as const satisfies readonly Language[]) {
  const text = TEXT[language]
  test.describe(`Hear about an old installer, in ${language}`, () => {
    test.use({ language })

    test("Pro settings says so while AI is on, and opens the download page", async ({ obsidian }) => {
      const { page } = obsidian
      const [major, minor] = await electronMajorMinor(page)
      test.skip(major > 43 || (major === 43 && minor > 3), "This Obsidian has a newer installer")
      await enableAiTasks(page, "")
      const settings = await openSettings(page)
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
      await aiSwitch.locator(".checkbox-container").click()
      await expect(notice).toBeVisible()
    })

    test("Pro settings says nothing with a new installer", async ({ obsidian }) => {
      const { page } = obsidian
      const [major, minor] = await electronMajorMinor(page)
      test.skip(major < 43 || (major === 43 && minor <= 3), "This Obsidian has the old installer")
      await enableAiTasks(page, "")
      const settings = await openSettings(page)
      await settings.locator(".setting-item", { hasText: text.pro }).first().click()
      await expect(settings.locator(".setting-item", { hasText: text.ai })).toBeVisible()
      await expect(settings.locator(".setting-item:visible", { hasText: text.notice })).toHaveCount(0)
      await capture(settings, `new-installer-${language}`)
    })
  })
}
