import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// Throwaway evidence: Obsidian is opened again between the task notes and the record of them.
const NAME = "proposal-1790000000000-abcde"
for (const count of [3, 40]) {
  test(`Obsidian opens again while ${count} tasks are saved`, async ({ obsidian, home }) => {
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const cli = writeFakeAgent(home!).cli
    const apply = async () => {
      await enableAiTasks(page, cli)
      await page.evaluate((id) => {
        const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
        Object.assign(plugin.settings, { goalFeatureEnabled: true, goalsFolder: "Goals", projectsFolder: "Projects" })
      }, PLUGIN_ID)
    }
    await apply()
    await createNotes(page, { "Projects/Site.md": "---\nstatus: in-progress\n---\n\nMy body\n" })
    const inbox = path.join(vaultDir, ".taskchute", "inbox")
    fs.mkdirSync(inbox, { recursive: true })
    const names = Array.from({ length: count }, (_, i) => `Task ${String(i + 1).padStart(2, "0")}`)
    const folder = path.join(vaultDir, TASK_FOLDER)
    const made = () => (fs.existsSync(folder) ? fs.readdirSync(folder) : []).filter((name) => name.startsWith("Task ")).sort()
    const record = path.join(inbox, `${NAME}.written.json`)
    fs.writeFileSync(path.join(inbox, `${NAME}.json`), JSON.stringify({
      version: 1, target: { kind: "project", name: "Site" }, tasks: names.map((name) => ({ name })),
    }))
    const offer = page.locator(".taskchute-proposal-review").last()
    const list = page.locator(".taskchute-proposal-import")
    await offer.click({ timeout: 45_000 })
    for (const input of await list.locator("input").all()) await input.check()
    await list.locator("button.mod-cta").click()
    if (count === 3) {
      await expect.poll(() => fs.existsSync(record)).toBe(true)
      const first = fs.statSync(path.join(folder, `${names[0]}.md`)).birthtimeMs
      console.log(`EVIDENCE ${count} tasks: ${Math.round(fs.statSync(record).mtimeMs - first)} ms from the first note to the record`)
      return
    }
    while (made().length === 0) await new Promise((resolve) => setTimeout(resolve, 1))
    await page.reload()
    await page.waitForFunction((id) => window.app?.workspace?.layoutReady === true && !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
    await apply()
    const before = made()
    const recorded = fs.existsSync(record) ? fs.readFileSync(record, "utf8") : null
    await offer.click({ timeout: 45_000 })
    const said = (await list.innerText()).split("\n").slice(0, 8).join(" / ")
    const offered = await list.locator("input:enabled").count()
    await page.screenshot({ path: test.info().outputPath("offered-again.png") })
    console.log(`EVIDENCE after opening again: ${before.length} notes made, record ${String(recorded)}, ${offered} of ${count} still offered; list says: ${said}`)
    for (const input of await list.locator("input:enabled").all()) await input.check()
    await list.locator("button.mod-cta").click()
    await expect.poll(() => fs.existsSync(path.join(inbox, `${NAME}.json`)), { timeout: 60_000 }).toBe(false)
    console.log(`EVIDENCE after saving again: ${made().length} notes, first ones ${made().slice(0, 4).join(", ")}`)
  })
}
