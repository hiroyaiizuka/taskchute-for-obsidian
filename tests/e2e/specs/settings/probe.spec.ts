import fs from "node:fs"
import { test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"

test("probe the settings search", async ({ obsidian }) => {
  const { page } = obsidian
  const out: string[] = []
  const versions = await page.evaluate(() => {
    const p = (window as unknown as { process: NodeJS.Process }).process
    let changed = "no"
    const describe = JSON.stringify(Object.getOwnPropertyDescriptor(p, "versions"))
    try {
      Object.defineProperty(p, "versions", { value: { ...p.versions, electron: "99.0.0" }, configurable: true })
      changed = p.versions.electron
    } catch (error) {
      changed = String(error)
    }
    return { describe, changed }
  })
  out.push(JSON.stringify(versions))
  await enableAiTasks(page, "")
  const popout = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null)
  await page.evaluate((id) => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
  }, PLUGIN_ID)
  const settings = (await popout) ?? page
  await settings.waitForLoadState()
  out.push(`popout: ${settings !== page}`)
  const inputs = await settings.locator("input").evaluateAll((all) => all.map((el) => el.outerHTML.slice(0, 200) + " << " + el.parentElement?.className + " << " + el.parentElement?.parentElement?.className))
  out.push(...inputs)
  const search = settings.locator('input[type="search"]').first()
  for (const query of ["installer", "Enable AI tasks"]) {
    await search.fill(query)
    await settings.waitForTimeout(1500)
    out.push(`== ${query}`, await settings.locator("body").evaluate((el) => el.innerHTML.replace(/<svg.*?<\/svg>/g, "").slice(0, 9000)))
    await settings.screenshot({ path: `${process.env.PROBE_DIR}/search-${query.replaceAll(" ", "-")}.png` })
  }
  fs.writeFileSync(`${process.env.PROBE_DIR}/probe.txt`, out.join("\n"))
})
