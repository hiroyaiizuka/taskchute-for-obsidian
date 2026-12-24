import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"

// LEV-414: a long project name filled the project box with the name alone and
// pushed the link icon out of it, under the start time beside it. Clicking the
// icon then picked the start time.

async function createNote(page: Page, file: string, data: string): Promise<void> {
  await page.evaluate(
    async ([target, body]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(p: string): unknown
        createFolder(p: string): Promise<unknown>
        create(p: string, d: string): Promise<unknown>
      }
      const folder = target.slice(0, target.lastIndexOf("/"))
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(target, body)
    },
    [file, data] as const,
  )
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

test("a long project name leaves the link icon clear of the start time", async ({ obsidian }) => {
  const { page } = obsidian
  await page.setViewportSize({ width: 1300, height: 800 }).catch(() => undefined)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.projectsFolder = "Projects"
  }, PLUGIN_ID)
  const project = "マーケAI全自動化、10X集客の仕組みを作る大きなプロジェクト"
  await createNote(page, `Projects/Project - ${project}.md`, "---\nstatus: todo\n---\n")
  const taskPath = `${TASK_FOLDER}/10X戦略をAddnessで組む.md`
  await createNote(
    page,
    taskPath,
    `---\ntags:\n  - task\ntarget_date: "${await todayKey(page)}"\nproject: "[[Project - ${project}]]"\n---\n`,
  )
  await openTaskChute(page)

  const row = taskRow(page, taskPath)
  await row.locator(".play-stop-button").click()
  await expect(row.locator(".task-time-start")).toHaveText(/\d{2}:\d{2}/)

  const layout = await row.evaluate((el) => {
    const rect = (sel: string) => el.querySelector(sel)!.getBoundingClientRect()
    const link = rect(".taskchute-external-link")
    const box = rect(".taskchute-project-display")
    const time = rect(".task-time-range")
    const name = el.querySelector(".taskchute-project-name") as HTMLElement
    const hit = document.elementFromPoint(link.left + link.width / 2, link.top + link.height / 2)
    return {
      linkInsideBox: link.right <= box.right + 0.5,
      linkBeforeTime: link.right <= time.left,
      hitIsLink: !!hit?.closest(".taskchute-external-link"),
      nameEllipsised: name.scrollWidth > name.clientWidth,
    }
  })
  expect(layout).toEqual({ linkInsideBox: true, linkBeforeTime: true, hitIsLink: true, nameEllipsised: true })
})

// LEV-658: on a foldable's inner screen held sideways the list is about 840px
// wide, and the row dropped the project at 900px and under. Which of its two
// mobile layouts Obsidian picks there is not documented, so 840px runs in both;
// the window's height decides.
for (const { width, height, layout, shown } of [
  { width: 440, height: 900, layout: "", shown: false },
  { width: 600, height: 900, layout: "", shown: false },
  { width: 760, height: 900, layout: "", shown: true },
  { width: 840, height: 504, layout: "is-phone", shown: true },
  { width: 840, height: 900, layout: "is-tablet", shown: true },
  { width: 899, height: 900, layout: "", shown: true },
  { width: 1100, height: 900, layout: "", shown: true },
]) {
  const where = `on a touch screen with a ${width}px list${layout && ` (${layout})`}`
  test(`${where} ${shown ? "the project shows and its note opens" : "the project is left out"}`, async ({ obsidian }) => {
    const { page } = obsidian
    const cdp = await page.context().newCDPSession(page)
    const resize = (viewport: number) =>
      cdp.send("Emulation.setDeviceMetricsOverride", { width: viewport, height, deviceScaleFactor: 1, mobile: false })
    await resize(width)
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
    await page.evaluate(() => (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true))
    // Turning the emulation on reloads the plugins.
    await page.waitForFunction(
      (id) =>
        document.body.classList.contains("is-mobile") &&
        window.app.workspace.layoutReady &&
        !!(window.app.plugins.plugins[id] as { settings?: unknown } | undefined)?.settings,
      PLUGIN_ID,
    )
    await page.evaluate((id) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = "Projects"
    }, PLUGIN_ID)
    const project = "Project - 架空の講座サイトを作り直す、とても長い名前の大きなプロジェクト"
    const projectPath = `Projects/${project}.md`
    await createNote(page, projectPath, "---\nstatus: todo\n---\n")
    const due = `tags:\n  - task\ntarget_date: "${await todayKey(page)}"\n`
    const assigned = `${TASK_FOLDER}/資料を読む.md`
    const unassigned = `${TASK_FOLDER}/机を片付ける.md`
    await createNote(page, assigned, `---\n${due}project: "[[${project}]]"\n---\n`)
    await createNote(page, unassigned, `---\n${due}---\n`)
    await openTaskChute(page)
    await expect(taskRow(page, assigned)).toBeVisible()
    await expect(taskRow(page, unassigned)).toBeVisible()

    // The list, not the window, is what has to be this wide.
    const list = page.locator(".taskchute-view-root .task-list")
    let viewport = width
    await expect(async () => {
      const now = await list.evaluate((el) => el.clientWidth)
      viewport += width - now
      if (now !== width) await resize(viewport)
      expect(now).toBe(width)
    }).toPass({ timeout: 15_000 })
    if (layout) await expect(page.locator("body")).toHaveClass(new RegExp(layout))
    expect(await page.evaluate(() => window.matchMedia("(hover: none)").matches)).toBe(true)

    const row = taskRow(page, assigned)
    await expect(row.locator(".taskchute-project-button")).toBeVisible({ visible: shown })
    await expect(row.locator(".taskchute-external-link")).toBeVisible({ visible: shown })

    const tap = async (at: { x: number; y: number }) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
    }
    const activeFile = () =>
      page.evaluate(
        () =>
          (window.app.workspace as unknown as { getActiveFile(): { path: string } | null }).getActiveFile()?.path ?? null,
      )

    // Wider than 900px the unseen "Set project" can still be tapped here.
    if (width <= 900) {
      const before = await activeFile()
      const spot = await taskRow(page, unassigned).evaluate((el) => {
        const rect = (sel: string) => el.querySelector(sel)!.getBoundingClientRect()
        const name = rect(".task-name")
        const time = rect(".task-time-range")
        const end = time.top < name.bottom ? time.left : rect(".task-item__main").right
        return { x: end - 40, y: name.top + name.height / 2, blank: end - 40 > name.right }
      })
      expect(spot.blank).toBe(true)
      await tap(spot)
      await page.waitForTimeout(500)
      await expect(page.locator(".modal, .menu")).toHaveCount(0)
      expect(await activeFile()).toBe(before)
    }
    if (!shown) return

    const link = await row.evaluate((el) => {
      const rect = (sel: string) => el.querySelector(sel)!.getBoundingClientRect()
      const icon = rect(".taskchute-external-link")
      const at = { x: icon.left + icon.width / 2, y: icon.top + icon.height / 2 }
      return {
        at,
        insideBox: icon.right <= rect(".taskchute-project-display").right + 0.5,
        beforeTime: icon.right <= rect(".task-time-range").left,
        onTop: !!document.elementFromPoint(at.x, at.y)?.closest(".taskchute-external-link"),
      }
    })
    expect(link).toMatchObject({ insideBox: true, beforeTime: true, onTop: true })
    await tap(link.at)
    await expect.poll(activeFile).toBe(projectPath)
  })
}
