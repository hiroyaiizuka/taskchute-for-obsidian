import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import type { ObsidianSession } from "../../obsidian/launch"
import { PLUGIN_ID } from "../../helpers/aiTask"

// A probe, not a test of behaviour: whether the folder of the goals is blank on
// the settings screen of Obsidian 1.16.2 once goals are turned on, and what
// becomes of the setting then. It writes `[probe]` lines and expects only its
// own setup.

test.setTimeout(120_000)

const ROW = "Goal files location"
type Setting = { open(): void; close(): void; openTabById(id: string): void; activeTab?: { containerEl: HTMLElement } | null }
type Watched = typeof window & { probeLog?: string[]; probeTimer?: number }

const say = (text: string): void => console.log(`[probe] ${process.platform} ${text}`)

const openSettings = (page: Page): Promise<void> =>
  page.evaluate((id) => {
    const setting = (window.app as unknown as { setting: Setting }).setting
    setting.open()
    setting.openTabById(id)
  }, PLUGIN_ID)

/** Every row of that name, shown or not. */
const rows = (page: Page) =>
  page.evaluate((name) => {
    const root = (window.app as unknown as { setting: Setting }).setting.activeTab?.containerEl
    return Array.from(root?.querySelectorAll<HTMLElement>(".setting-item") ?? [])
      .filter((el) => el.querySelector(".setting-item-name")?.textContent?.trim() === name)
      .map((el) => ({ shown: el.getClientRects().length > 0, control: Array.from(el.querySelectorAll("input, select"), (each) => `${each.tagName}="${(each as HTMLInputElement).value}"`).join(",") }))
  }, ROW)

const saved = ({ page, vaultDir }: ObsidianSession) => {
  const file = path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID, "data.json")
  const onDisk = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>) : {}
  return page.evaluate(
    ([id, disk]) => {
      const { settings } = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      return `now=${String(settings.goalFeatureEnabled)}/${String(settings.goalsFolder)} disk=${disk}`
    },
    [PLUGIN_ID, `${String(onDisk.goalFeatureEnabled)}/${String(onDisk.goalsFolder)}`] as const,
  )
}

/** Writes down each change of the row, and what the tab asks of the plugin. */
async function watch(page: Page): Promise<void> {
  await page.evaluate((name) => {
    const log: string[] = ((window as Watched).probeLog = [])
    const start = performance.now()
    const note = (what: string): void => void log.push(`+${Math.round(performance.now() - start)} ${what}`)
    const setting = (window.app as unknown as { setting: Setting }).setting
    const tab = setting.activeTab as unknown as Record<string, (...args: unknown[]) => unknown>
    for (const method of ["update", "refreshDomState", "getSettingDefinitions", "getControlValue", "setControlValue", "display", "hide"]) {
      if (Object.prototype.hasOwnProperty.call(tab, method)) continue
      const original = tab[method]
      if (typeof original !== "function") continue
      tab[method] = function (this: unknown, ...args: unknown[]) {
        const result = Reflect.apply(original, this, args)
        const isGoal = args.length === 0 || String(args[0]).startsWith("goal")
        if (isGoal) note(`${method}(${args.map(String).join(",")})${method === "getControlValue" ? ` -> ${String(result)}` : ""}`)
        return result
      }
    }
    let last = ""
    const read = (): void => {
      const root = setting.activeTab?.containerEl
      const now = Array.from(root?.querySelectorAll<HTMLElement>(".setting-item") ?? [])
        .filter((el) => el.querySelector(".setting-item-name")?.textContent?.trim() === name)
        .map((el) => `${el.getClientRects().length > 0 ? "shown" : "hidden"} ${Array.from(el.querySelectorAll("input, select"), (each) => `${each.tagName}="${(each as HTMLInputElement).value}"`).join(",")}`)
        .join(" ; ")
      if (now !== last) note(`rows: ${now || "none"}`)
      last = now
    }
    read()
    window.clearInterval((window as Watched).probeTimer)
    ;(window as Watched).probeTimer = window.setInterval(read, 10)
  }, ROW)
}

const printLog = async (page: Page, label: string): Promise<void> => {
  for (const line of await page.evaluate(() => (window as Watched).probeLog?.splice(0) ?? [])) say(`${label} | ${line}`)
}

async function shoot({ page }: ObsidianSession, name: string): Promise<void> {
  for (const [index, each] of page.context().pages().entries()) {
    await each.screenshot({ path: test.info().outputPath(`${name}-${index}.png`), timeout: 5_000 }).catch((error: unknown) => say(`no picture of window ${index}: ${String(error).slice(0, 120)}`))
  }
}

const isBlank = async (page: Page): Promise<boolean> =>
  !(await rows(page)).some(({ shown, control }) => shown && control.startsWith("INPUT=") && control !== 'INPUT=""')

for (let round = 1; round <= 12; round++) {
  const slow = round % 2 === 0
  test(`goals turned on, ${slow ? "a while after" : "right as"} the screen opens, ${round}`, async ({ obsidian }) => {
    const { page } = obsidian
    const label = `goals ${round}${slow ? " slow" : ""}`
    await openSettings(page)
    await page.waitForFunction(() => Array.from((window.app as unknown as { setting: Setting }).setting.activeTab?.containerEl.querySelectorAll(".setting-item-name") ?? []).some((el) => el.textContent?.trim() === "Enable goal feature"))
    if (slow) await page.waitForTimeout(2_000)
    await watch(page)
    await page.evaluate(() => {
      const root = (window.app as unknown as { setting: Setting }).setting.activeTab?.containerEl
      const row = Array.from(root?.querySelectorAll<HTMLElement>(".setting-item") ?? []).find((el) => el.querySelector(".setting-item-name")?.textContent?.trim() === "Enable goal feature")
      row?.querySelector<HTMLElement>(".checkbox-container")?.click()
    })
    await page.waitForTimeout(4_000)
    await printLog(page, label)
    const blank = await isBlank(page)
    say(`${label} => ${blank ? "BLANK" : "FILLED"} ${JSON.stringify(await rows(page))} ${await saved(obsidian)}`)
    if (blank || round <= 2) await shoot(obsidian, blank ? "blank" : "filled")
    if (!blank) return

    // Into the box and out of it again, as one does to look at it.
    await page.evaluate((name) => {
      const root = (window.app as unknown as { setting: Setting }).setting.activeTab?.containerEl
      const row = Array.from(root?.querySelectorAll<HTMLElement>(".setting-item") ?? []).find((el) => el.querySelector(".setting-item-name")?.textContent?.trim() === name && el.getClientRects().length > 0 && el.querySelector("input"))
      const box = row?.querySelector("input")
      box?.focus()
      box?.blur()
    }, ROW)
    await page.waitForTimeout(1_000)
    await printLog(page, label)
    say(`${label} after the box was entered and left: ${JSON.stringify(await rows(page))} ${await saved(obsidian)}`)
    await page.evaluate(() => (window.app as unknown as { setting: Setting }).setting.close())
    await page.waitForTimeout(1_000)
    say(`${label} closed: ${await saved(obsidian)}`)
    await openSettings(page)
    await page.waitForTimeout(1_500)
    say(`${label} opened again: ${JSON.stringify(await rows(page))} ${await saved(obsidian)}`)
    await shoot(obsidian, "opened-again")
    await expect.poll(() => isBlank(page)).toBe(false).catch(() => say(`${label} still BLANK when opened again`))
  })
}
