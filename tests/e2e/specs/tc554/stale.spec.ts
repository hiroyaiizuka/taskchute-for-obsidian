import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { add, choice, closeSettings, day, disk, input, posts, preferences,
  regression, reopenDay, saved, seed, settings, start } from "./common"
import { held, install, release } from "./gates"
import { step } from "./trace"

test.use({ seedVault: seed })
test.describe.configure({ timeout: 120000 })

// A real second workspace window lets us post with a modal covering the main
// window. No forced clicks through overlays, no direct calls to comment APIs.
async function anotherView(p: Page) {
  const opening = p.context().waitForEvent("page", { timeout: 10000 })
  await p.evaluate(async () => {
    const ws = window.app.workspace as unknown as {
      getLeaf(kind: "window"): { setViewState(state: { type: string; active: boolean }): Promise<void> }
    }
    await ws.getLeaf("window").setViewState({ type: "taskchute-view", active: true })
  })
  const popup = await opening
  await expect(popup.locator(".taskchute-view-root")).toBeVisible()
  await p.bringToFront()
  return popup
}
async function logChoice(p: Page) {
  await p.locator(".taskchute-view-root .drawer-toggle").click()
  await p.locator('.navigation-nav-item[data-section="log"]').click()
  await expect(choice(p, "Log")).toBeVisible()
}
async function dismissLog(p: Page) {
  await expect(p.locator(".taskchute-log-modal")).toBeVisible()
  await p.keyboard.press("Escape")
  await expect(p.locator(".taskchute-log-modal")).toHaveCount(0)
}

// C4 on 0f080324: the stale modal changes data.json to Logs.
// C5 on 0f080324: the stale settings dropdown changes data.json to Logs.
for (const tag of ["C4", "C5"]) {
  const modal = tag === "C4"
  test(tag + " ignore stale " + (modal ? "modal" : "settings") + " during a comment write", async ({ obsidian: s }) => {
    const date = await start(s)
    const p = s.page
    const writer = modal ? await anotherView(p) : p
    if (modal) await logChoice(p)
    const { prefs, select } = await preferences(p)
    if (modal) {
      await select.selectOption("Log")
    } else {
      await logChoice(p)
      await choice(p, "Log").click()
      await dismissLog(p)
    }
    await settings(s, "Log")
    await writer.bringToFront()
    const panel = await day(writer)
    const first = "Already saved"
    const second = "During the save"
    const third = "After the stale choice"
    await input(panel).fill(first)
    await add(panel).click()
    const [original] = await disk(s, date, "Log", [first])
    await install(p, "comment")
    await input(panel).fill(second)
    await add(panel).click()
    await held(p)
    await disk(s, date, "Log", [first])
    step("try Logs")
    if (modal) {
      await p.bringToFront()
      await choice(p, "Logs").click()
    } else {
      await prefs.bringToFront()
      await select.selectOption("Logs")
    }
    // Match the case-sensitive name as a whole word, not "Logs" or "log".
    const notified = async () => {
      for (const page of new Set([p, prefs, writer])) {
        if (await page.locator(".notice:visible").filter({ hasText: /\bLog\b/ }).count()) return true
      }
      return false
    }
    await expect.poll(async () => await saved(s) === "Logs" || await notified()).toBe(true)
    if (await saved(s) === "Logs") regression(tag, "stale choice persisted")
    expect(await notified()).toBe(true)
    await expect.poll(async () => await select.isVisible() ? await select.inputValue() : "hidden").toMatch(/^(Log|hidden)$/)
    await settings(s, "Log")
    await held(p)
    await release(p)
    const [kept] = await disk(s, date, "Log", [first, second])
    expect(kept).toEqual(original)
    if (modal) await dismissLog(p)
    await closeSettings(p, prefs)
    await settings(s, "Log")
    await input(panel).fill(third)
    await add(panel).click()
    const texts = [first, second, third]
    await expect(posts(panel)).toHaveText(texts)
    expect((await disk(s, date, "Log", texts))[0]).toEqual(original)
    if (modal) {
      await writer.close()
      await expect.poll(() => writer.isClosed()).toBe(true)
    }
    await reopenDay(s, date, "Log", texts)
  })
}
