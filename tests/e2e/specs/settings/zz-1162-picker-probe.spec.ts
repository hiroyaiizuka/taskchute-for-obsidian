import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// A probe, not a test of behaviour: what the "Goal files location" row is made
// of on this Obsidian, what its chooser offers, and what is saved when a folder
// is chosen, when none of that name is there, and when the folder is taken out.

test.setTimeout(150_000)

const say = (text: string): void => console.log(`[probe] ${process.platform} ${text}`)
const POPUPS = ".suggestion-container, .menu, .prompt, .popover, .modal-container"

for (const end of ["taken out", "closed with Escape"] as const) {
  test(`the folder row: ${end}`, async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    // What is not there is written down soon, and the rest is still looked at.
    page.setDefaultTimeout(10_000)
    const saved = async (): Promise<string> => {
      const now = await page.evaluate((id) => {
        const { settings } = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
        return `${String(settings.goalFeatureEnabled)}/${String(settings.goalsFolder)}`
      }, PLUGIN_ID)
      const disk = JSON.parse(fs.readFileSync(path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID, "data.json"), "utf8")) as Record<string, unknown>
      return `now=${now} disk=${String(disk.goalFeatureEnabled)}/${String(disk.goalsFolder)}`
    }
    await createNotes(page, { "TaskChute/Goals/Get students.md": "---\nstatus: todo\n---\n", "Other/Note.md": "---\nkind: other\n---\n" })

    const popout = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null)
    await page.evaluate((id) => {
      window.app.setting.open()
      window.app.setting.openTabById(id)
    }, PLUGIN_ID)
    const settings: Page = (await popout) ?? page
    settings.setDefaultTimeout(10_000)
    await settings.waitForLoadState()
    say(`${end}: settings in ${settings === page ? "the main window" : "a window of its own"}`)
    const named = (name: string): Locator => settings.locator(".setting-item:visible").filter({ has: settings.getByText(name, { exact: true }) })
    await named("Enable goal feature").locator(".checkbox-container").click()
    const row = named("Goal files location")
    await expect(row).toBeVisible()
    await settings.waitForTimeout(1_500)

    const show = async (when: string): Promise<void> => {
      say(`${end} ${when}: ${await saved()}`)
      say(`${end} ${when}: row text "${(await row.innerText()).replace(/\n/g, " ⏎ ")}" inputs ${JSON.stringify(await row.locator("input").evaluateAll((all) => all.map((el) => (el as HTMLInputElement).value)))}`)
      for (const [name, each] of settings === page ? ([["main", page]] as const) : ([["settings", settings], ["main", page]] as const)) {
        const popups = await each.locator(POPUPS).evaluateAll((all) => all.map((el) => el.outerHTML.slice(0, 2_500)))
        const active = await each.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className} focused=${document.hasFocus()}`)
        const top = await each.evaluate(() => Array.from(document.body.children, (el) => `${el.tagName}.${el.className}`).join(" "))
        say(`${end} ${when}: ${name} has ${top}`)
        say(`${end} ${when}: ${name} active ${active}; popups ${popups.length} ${popups.join(" ||| ")}`)
      }
      await settings.screenshot({ path: test.info().outputPath(`${when.replace(/\W+/g, "-")}.png`) })
    }
    say(`${end}: row ${await row.evaluate((el) => el.outerHTML)}`)
    await show("1 goals on")

    const isField = (await row.locator("input").count()) > 0
    const open = async (): Promise<void> => {
      const control = row.locator(".setting-item-control")
      const inner = control.locator("> *").first()
      await ((await inner.count()) > 0 ? inner : control).click({ position: { x: 12, y: 10 } })
      await settings.waitForTimeout(800)
    }
    const write = async (text: string): Promise<void> => {
      if (isField) await row.locator("input").fill(text)
      else {
        await settings.keyboard.press("ControlOrMeta+a")
        await settings.keyboard.type(text, { delay: 20 })
      }
      await settings.waitForTimeout(800)
    }
    await open()
    await show("2 opened")
    await write("TaskChute/Go")
    await show("3 a name that is not there")
    await settings.keyboard.press("Enter")
    await settings.waitForTimeout(800)
    await show("4 Enter on it")
    if (!isField) {
      if ((await settings.locator(POPUPS).count()) === 0) await open()
      await write("No such folder")
      await show("5 nothing of that name")
      await settings.keyboard.press("Enter")
      await settings.waitForTimeout(800)
      await show("6 Enter on nothing")
      if ((await settings.locator(POPUPS).count()) === 0) await open()
    }
    await write("TaskChute/Tasks")
    await show("7 a folder that is there")
    await settings.keyboard.press("Enter")
    await settings.waitForTimeout(800)
    await show("8 Enter on it")
    if (end !== "taken out") {
      await settings.keyboard.press("Escape").catch(() => undefined)
      await page.waitForTimeout(800)
      say(`${end} 9 after Escape: settings closed=${settings.isClosed()} ${await saved()}`)
      return
    }
    if (isField) await row.locator("input").fill("")
    else {
      // Escape might close the settings as well: only for a chooser still open.
      if ((await settings.locator(POPUPS).count()) > 0) await settings.keyboard.press("Escape")
      const cross = row.locator('[class*="clear"], [aria-label*="lear"], [aria-label*="emove"], .lucide-x')
      say(`${end}: ${await cross.count()} crosses ${(await cross.evaluateAll((all) => all.map((el) => el.outerHTML.slice(0, 200)))).join(" | ")}`)
      await cross.first().click().catch((error: unknown) => say(`${end}: the cross was not pressed: ${String(error).slice(0, 200)}`))
    }
    await settings.waitForTimeout(1_000)
    await show("9 taken out")
    say(`${end}: the goal is there: ${fs.existsSync(path.join(vaultDir, "TaskChute/Goals/Get students.md"))}`)
    for (const command of await page.evaluate(() => Object.keys(window.app.commands.commands).filter((id) => /^taskchute-plus:open-goal/.test(id)))) {
      await page.evaluate((id) => window.app.commands.executeCommandById(id), command)
      await page.waitForTimeout(700)
      const text = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".workspace-leaf.mod-active .view-content, .notice"), (el) => el.innerText.replace(/\n/g, " ⏎ ").slice(0, 300)))
      say(`${end}: ${command} shows ${JSON.stringify(text)}`)
      await page.screenshot({ path: test.info().outputPath(`main-${command.replace(/\W+/g, "-")}.png`) })
    }
    // This one leads to the settings, which may be another window then.
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:create-goal`)
    await page.waitForTimeout(1_500)
    say(`${end}: create-goal says ${JSON.stringify(await page.locator(".notice").allInnerTexts())}, settings closed=${settings.isClosed()}, windows ${page.context().pages().length}`)
    await page.screenshot({ path: test.info().outputPath("main-create-goal.png") })
    if (settings.isClosed()) return
    // Off and on again gives it a folder.
    for (let i = 0; i < 2; i++) {
      await named("Enable goal feature").locator(".checkbox-container").click()
      await settings.waitForTimeout(1_000)
      say(`${end}: turned ${i ? "on" : "off"} ${await saved()}`)
    }
  })
}
