import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, openTaskChute, PLUGIN_ID } from "../../helpers/aiTask"
import { botView } from "../../helpers/bots"
import { writeFakeAgent } from "../../helpers/fakeAgent"

const orderKey = "taskchute-plus.project-order.v1"
const settingsFile = `.obsidian/plugins/${PLUGIN_ID}/data.json`
const legacy = "TaskChute/Project/Legacy.md"
const other = "TaskChute/Projects/Other.md"
const parentNote = "Work/Parent only.md"
const note = "---\nstatus: todo\n---\nProject body\n"

async function openCenter(page: Page, cli: string) {
  await page.reload()
  await page.waitForFunction((id) => window.app.workspace.layoutReady && !!window.app.plugins.plugins[id], PLUGIN_ID)
  await enableAiTasks(page, cli)
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await expect(botView(page).locator(".bot-view__rows .bot-view__heading").first()).toBeVisible()
}

async function openSettings(page: Page) {
  const popout = page.context().waitForEvent("page", { timeout: 5000 }).catch(() => null)
  await page.evaluate((id) => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
  }, PLUGIN_ID)
  const settings = (await popout) ?? page
  await settings.waitForLoadState()
  await settings.setViewportSize({ width: 1360, height: 820 })
  return settings
}

for (const folder of ["Studio", "Work/Projects"]) {
  test.describe(`Choose ${folder} with both default project folders present`, () => {
    const [pin, first, second, last] = ["Roadmap", "Zebra", "Atlas", "Bridge"].map(name => `${folder}/${name}.md`)
    const initial = [legacy, first, other, second, pin, last]
    const moved = [legacy, first, other, last, pin, second]
    const pins = [legacy, pin]
    const paths = [...initial, parentNote]
    const before = [pin, first, second, last]
    const after = [pin, first, last, second]
    const nested = folder.includes("/")
    test.use({
      isolatedHome: true,
      seedVault: {
        ...Object.fromEntries(paths.map(file => [file, note])),
        [settingsFile]: JSON.stringify({ projectTitlePrefix: "", pinnedProjects: pins }),
      },
    })

    test("Project files location, moving Bridge up and reopening the command center", async ({ obsidian, home }, info) => {
      test.setTimeout(120_000)
      const { page, vaultDir } = obsidian
      const base = process.env.CASE === "base"
      const cli = writeFakeAgent(home!).cli
      await page.setViewportSize({ width: 1360, height: 820 })
      await page.evaluate(([key, order]) => {
        const app = window.app as unknown as { saveLocalStorage(key: string, value: string[]): void }
        app.saveLocalStorage(key, order)
      }, [orderKey, initial] as const)
      await openCenter(page, cli)

      const rows = botView(page).locator(".bot-view__row[data-project]")
      const visible = () => rows.evaluateAll(els => els.map(el => el.getAttribute("data-project")))
      const disk = () => JSON.parse(fs.readFileSync(path.join(vaultDir, settingsFile), "utf8")) as {
        projectsFolder: string | null; pinnedProjects: string[]
      }
      const shot = (name: string, target = page) => target.screenshot({ path: info.outputPath(`${name}.png`) })
      const record = async (stage: string) => {
        const { projectsFolder, pinnedProjects } = disk()
        const order = await page.evaluate(key => window.app.loadLocalStorage(key), orderKey) as string[]
        const current = {
          stage, projectsFolder, pinnedProjects, order,
          extra: order.filter(file => !initial.includes(file)),
          visible: await visible(),
          pinnedRows: await rows.evaluateAll(els => els.filter(el => el.querySelector(".tc-project-pin-mark")).map(el => el.getAttribute("data-project"))),
          changedNotes: paths.filter(file => fs.readFileSync(path.join(vaultDir, file), "utf8") !== note),
        }
        fs.appendFileSync(info.outputPath("observations.jsonl"), JSON.stringify(current) + "\n")
        console.log(folder, JSON.stringify(current))
        expect.soft(current.pinnedProjects).toEqual(pins)
        return current
      }
      const checkOrder = (order: string[], expected: string[]) =>
        expect.soft(order.filter(file => file !== parentNote)).toEqual(expected)

      expect(await page.evaluate(id => (window.app.plugins.plugins[id] as {
        pathManager: { getProjectFolderPath(): string | null }
      }).pathManager.getProjectFolderPath(), PLUGIN_ID)).toBeNull()
      await expect(rows).toHaveCount(0)
      expect((await record("unresolved")).order).toEqual(initial)
      await shot("00-before")
      const settings = await openSettings(page)
      const input = settings.locator(".setting-item:visible", { hasText: "Project files location" }).locator("input:visible")
      await expect(input).toHaveValue("")
      await input.click()
      await shot("01-setting", settings)
      if (nested) {
        let typed = ""
        for (const char of folder) {
          typed += char
          await input.pressSequentially(char)
          await expect(input).toHaveValue(typed)
          await settings.waitForTimeout(typed === "Work" ? 1000 : 250)
          const partial = await record(`typed ${typed}`)
          expect.soft(partial.order).toEqual(initial)
          if (typed === "Work") await shot("02-parent", settings)
        }
      } else {
        await input.fill(folder)
      }
      await expect.poll(() => disk().projectsFolder).toBe(folder)
      await shot("03-filled", settings)
      await page.evaluate(() => window.app.setting.close())
      await page.bringToFront()
      await page.waitForTimeout(1000)
      const saved = await record("saved before any search or note edit")
      await shot("04-saved")
      expect(saved.order).toEqual(initial)
      if (base && saved.visible.length === 0) {
        // Redraw the list without touching a note, so the same shortcut can reach Bridge.
        const search = botView(page).locator(".bot-view__search input")
        await search.fill("Bridge")
        await search.fill("")
      }
      await expect.poll(visible).toEqual(before)
      const bridge = rows.filter({ hasText: "Bridge" }).locator(".bot-view__open")
      const move = async (step: string) => {
        await bridge.focus()
        await expect(bridge).toBeFocused()
        await shot(`${step}-focus`)
        await bridge.press("Alt+ArrowUp")
        await page.waitForTimeout(500)
        await shot(`${step}-result`)
        return record(`${step} Alt+ArrowUp`)
      }
      let result = await move("05")
      expect(result.changedNotes).toEqual([])
      if (base) {
        expect(result.visible).toEqual(before)
        expect(result.order).toEqual(initial)
        await page.evaluate(async file => {
          const vault = window.app.vault as unknown as {
            getFileByPath(file: string): unknown
            append(file: unknown, body: string): Promise<void>
          }
          await vault.append(vault.getFileByPath(file), "Control edit\n")
        }, first)
        await page.waitForTimeout(1000)
        result = await move("06-after-note-edit")
        expect(result.changedNotes).toEqual([first])
      }
      expect(result.visible).toEqual(after)
      expect(result.pinnedRows).toEqual([pin])
      checkOrder(result.order, moved)
      await openCenter(page, cli)
      await expect.poll(visible).toEqual(after)
      await shot("07-reopened")
      const reopened = await record("reopened")
      expect(reopened.projectsFolder).toBe(folder)
      expect(reopened.pinnedRows).toEqual([pin])
      expect(reopened.changedNotes).toEqual(base ? [first] : [])
      expect(reopened.order).toEqual(result.order)
      checkOrder(reopened.order, moved)
    })
  })
}
