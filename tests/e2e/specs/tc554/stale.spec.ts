import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { add, choice, chooser, closeSettings, day, disk, input, posts, preferences,
  regression, reopenDay, saved, seed, settings, start } from "./common"
import { held, install, release } from "./gates"
import { record, step } from "./trace"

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
async function logChoice(p: Page, windows: Page[]) {
  await p.locator(".taskchute-view-root .drawer-toggle").click()
  await p.locator('.navigation-nav-item[data-section="log"]').click()
  const page = await modalWindow(windows, ".taskchute-confirm-modal [data-folder-choice=Log]")
  await expect(choice(page, "Log")).toBeVisible()
  return page
}
async function modalWindow(windows: Page[], selector: string) {
  const visible = () => Promise.all(windows.map(page => page.locator(selector).isVisible()))
  await expect.poll(async () => (await visible()).filter(Boolean)).toHaveLength(1)
  const index = (await visible()).indexOf(true)
  record("modal window", { index, selector })
  return windows[index]
}
async function dismissLog(windows: Page[]) {
  const p = await modalWindow(windows, ".taskchute-log-modal")
  await p.bringToFront()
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
    const originalDialog = modal ? await logChoice(p, [p, writer]) : null
    const { prefs, select } = await preferences(p)
    const windows = [...new Set([p, prefs, writer])]
    if (modal) {
      await select.selectOption("Log")
    } else {
      await p.bringToFront()
      const dialog = await logChoice(p, windows)
      await choice(dialog, "Log").click()
      await dismissLog(windows)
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
    const expected = "TaskChute/Log is already chosen and in use. Nothing was changed."
    for (const page of windows) {
      await page.evaluate(text => {
        const seen = new Set<Element>()
        const observe = () => {
          for (const el of Array.from(document.querySelectorAll(".notice"))) {
            if (el.textContent?.trim() === text) seen.add(el)
          }
          document.body.dataset.tc554Notices = String(seen.size)
        }
        new MutationObserver(observe).observe(document.body, { childList: true, subtree: true, characterData: true })
        observe()
      }, expected)
    }
    const occurrences = async () => (await Promise.all(windows.map(page =>
      page.evaluate(() => Number(document.body.dataset.tc554Notices))))).reduce((a, b) => a + b, 0)
    expect(await occurrences()).toBe(0)
    step("try Logs")
    if (originalDialog) {
      await originalDialog.bringToFront()
      await choice(originalDialog, "Logs").click()
    } else {
      await prefs.bringToFront()
      await select.selectOption("Logs")
    }
    await expect.poll(async () => await saved(s) === "Logs" || await occurrences() > 0).toBe(true)
    if (await saved(s) === "Logs") regression(tag, "stale choice persisted")
    const visible = async () => (await Promise.all(windows.map(page =>
      page.locator(".notice:visible").allInnerTexts()))).flat().map(text => text.trim())
    await expect.poll(async () => (await visible()).filter(text => text === expected)).toEqual([expected])
    for (const win of windows) await expect(chooser(win)).toHaveCount(0)
    // Once decided, the settings tab removes the conflict row. If it remains
    // visible, only the selected Log option is consistent with the notice.
    await expect.poll(async () => await select.isVisible() ? await select.inputValue() : "hidden").toMatch(/^(Log|hidden)$/)
    record("display", { selection: await select.isVisible() ? await select.inputValue() : "hidden", notice: expected })
    await settings(s, "Log")
    await held(p)
    await release(p)
    const [kept] = await disk(s, date, "Log", [first, second])
    expect(kept).toEqual(original)
    if (modal) await dismissLog(windows)
    expect(await occurrences()).toBe(1)
    record("notice count", { count: 1 })
    await closeSettings(p, prefs)
    await settings(s, "Log")
    await input(panel).fill(third)
    await add(panel).click()
    const texts = [first, second, third]
    await expect(posts(panel)).toHaveText(texts)
    expect((await disk(s, date, "Log", texts))[0]).toEqual(original)
    if (modal) {
      // Let Obsidian unload the popout and remove its workspace leaf before
      // closing the vault. A forced CDP page close strands a released context.
      step("close workspace window")
      const closed = writer.waitForEvent("close", { timeout: 10000 })
      await writer.evaluate(() => window.close())
      await closed
      await expect.poll(() => p.evaluate(() =>
        window.app.workspace.getLeavesOfType("taskchute-view").length)).toBe(1)
    }
    await reopenDay(s, date, "Log", texts)
  })
}
