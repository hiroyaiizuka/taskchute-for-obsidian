import fs from "node:fs"
import type { Page } from "@playwright/test"
import { test } from "../fixtures"

// Measuring only. Where do the settings open in a fresh Obsidian, is there a setting for it, and
// does "illegal access" come when they open inside the vault window?

type SettingsApp = { setting: { open(): void; close(): void; openTabById(id: string): void; settingTabs?: { id: string }[]; activeTab?: { containerEl?: HTMLElement } } }

async function openWhere(page: Page): Promise<string> {
  const opened = page.context().waitForEvent("page", { timeout: 2_000 }).catch(() => null)
  await page.evaluate(() => (window.app as unknown as SettingsApp).setting.open())
  return (await opened) ? "own window" : "vault window"
}
const close = async (page: Page) => {
  await page.evaluate(() => (window.app as unknown as SettingsApp).setting.close())
  await page.waitForTimeout(500)
}

test("place: the settings", async ({ obsidian }) => {
  test.setTimeout(180_000)
  const { page, errors } = obsidian
  const keep = (result: Record<string, unknown>) =>
    fs.appendFileSync(`${process.env.PROOF}/place.jsonl`, `${JSON.stringify({ os: process.platform, obsidian: process.env.TASKCHUTE_E2E_OBSIDIAN_VERSION ?? "1.13.7", ...result })}\n`)
  const first = await openWhere(page)
  // What the settings say themselves of windows.
  const rows = await page.evaluate(async () => {
    const { setting } = window.app as unknown as SettingsApp
    const found: { tab: string; name: string; text: string; control: string }[] = []
    for (const { id } of setting.settingTabs ?? []) {
      setting.openTabById(id)
      await new Promise((resolve) => setTimeout(resolve, 150))
      for (const row of Array.from(setting.activeTab?.containerEl?.querySelectorAll<HTMLElement>(".setting-item") ?? [])) {
        const text = row.textContent ?? ""
        if (!/window/i.test(text)) continue
        const toggle = row.querySelector(".checkbox-container")
        const select = row.querySelector("select")
        found.push({
          tab: id, name: row.querySelector(".setting-item-name")?.textContent ?? "", text: text.slice(0, 300),
          control: toggle ? `toggle ${toggle.classList.contains("is-enabled")}` : select ? `select ${select.value} of ${Array.from(select.options, (o) => o.value).join("|")}` : "none",
        })
      }
    }
    return found
  })
  await close(page)
  keep({ first, rows })
  const candidate = rows.find((row) => /setting/i.test(row.text) && /window/i.test(row.text) && row.control !== "none")
  if (!candidate) {
    errors.length = 0
    return
  }
  await openWhere(page)
  await page.evaluate(async ({ tab, name }) => {
    const { setting } = window.app as unknown as SettingsApp
    setting.openTabById(tab)
    await new Promise((resolve) => setTimeout(resolve, 200))
    const row = Array.from(setting.activeTab?.containerEl?.querySelectorAll<HTMLElement>(".setting-item") ?? []).find((each) => each.querySelector(".setting-item-name")?.textContent === name)
    const toggle = row?.querySelector<HTMLElement>(".checkbox-container")
    const select = row?.querySelector("select")
    if (toggle) toggle.click()
    else if (select) {
      select.value = Array.from(select.options, (o) => o.value).find((value) => value !== select.value) ?? select.value
      select.dispatchEvent(new Event("change", { bubbles: true }))
    }
  }, candidate)
  await page.waitForTimeout(500)
  await close(page)
  await page.evaluate((node) => {
    interface Child { stdout: { on(name: "data", cb: (data: unknown) => void): void }; kill(): void }
    const { spawn } = (window as unknown as { require(id: string): { spawn(cmd: string, args: string[]): Child } }).require("child_process")
    const child = spawn(node, ["-e", "let i = 0; setInterval(() => process.stdout.write(++i + '\\n'), 3)"])
    const counter = { text: "", stop: () => child.kill() }
    child.stdout.on("data", (data) => { counter.text += String(data) })
    ;(window as unknown as { lev749Place: typeof counter }).lev749Place = counter
  }, process.execPath)
  await page.waitForTimeout(500)
  errors.length = 0
  const where = new Set<string>()
  for (let i = 0; i < 25; i++) {
    where.add(await openWhere(page))
    await close(page)
  }
  const text = await page.evaluate(() => {
    const { lev749Place } = window as unknown as { lev749Place: { text: string; stop(): void } }
    lev749Place.stop()
    return lev749Place.text
  })
  const numbers = text.split("\n").slice(0, -1).map(Number)
  let missing = 0
  for (let i = 1; i < numbers.length; i++) missing += Math.max(0, numbers[i] - numbers[i - 1] - 1)
  keep({ changed: candidate.name, where: [...where], times: 25, last: numbers.at(-1), missing, illegalAccess: errors.filter((e) => e.includes("illegal access")).length })
  errors.length = 0
})
