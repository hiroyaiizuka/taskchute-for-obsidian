import type { Locator } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { createNotes, setListWidth, useFinger } from "../../helpers/taskRows"

// LEV-414: a long project name filled the project box with the name alone and
// pushed the link icon out of it, under the start time beside it. Clicking the
// icon then picked the start time.

test("a long project name leaves the link icon clear of the start time", async ({ obsidian }) => {
  const { page } = obsidian
  await page.setViewportSize({ width: 1300, height: 800 }).catch(() => undefined)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.projectsFolder = "Projects"
  }, PLUGIN_ID)
  const project = "マーケAI全自動化、10X集客の仕組みを作る大きなプロジェクト"
  const taskPath = `${TASK_FOLDER}/10X戦略をAddnessで組む.md`
  await createNotes(page, {
    [`Projects/Project - ${project}.md`]: ["---", "status: todo", "---", ""],
    [taskPath]: ["---", "tags:", "  - task", `target_date: "${await todayKey(page)}"`, `project: "[[Project - ${project}]]"`, "---", ""],
  })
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

const PROJECT = "Project - 架空の講座サイトを作り直す、とても長い名前の大きなプロジェクト"

/** Where the row's link icon is, and whether all of it can be seen and pressed. */
function linkIcon(row: Locator) {
  return row.evaluate((el) => {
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
}

// LEV-658: on a foldable's inner screen held sideways the list is about 840px
// wide, and the row dropped the project at 900px and under. Which of its two
// mobile layouts Obsidian picks there is not documented, so 840px runs in both;
// the window's height decides.
for (const { width, height, layout, shown } of [
  { width: 440, height: 900, layout: "", shown: false },
  { width: 600, height: 900, layout: "", shown: false },
  { width: 760, height: 900, layout: "", shown: true },
  { width: 800, height: 900, layout: "", shown: true },
  { width: 840, height: 504, layout: "is-phone", shown: true },
  { width: 840, height: 900, layout: "is-tablet", shown: true },
  { width: 899, height: 900, layout: "", shown: true },
  { width: 900, height: 900, layout: "", shown: true },
  { width: 1100, height: 900, layout: "", shown: true },
]) {
  const where = `on a touch screen with a ${width}px list${layout && ` (${layout})`}`
  test(`${where} ${shown ? "the project shows and its note opens" : "the project is left out"}`, async ({ obsidian }) => {
    const { page } = obsidian
    const assigned = `${TASK_FOLDER}/資料を読む.md`
    const unassigned = `${TASK_FOLDER}/机を片付ける.md`
    const cdp = await useFinger(page, { width, height })
    await page.evaluate((id) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = "Projects"
    }, PLUGIN_ID)
    const task = ["---", "tags:", "  - task", `target_date: "${await todayKey(page)}"`]
    await createNotes(page, {
      [`Projects/${PROJECT}.md`]: ["---", "status: todo", "---", ""],
      [assigned]: [...task, `project: "[[${PROJECT}]]"`, "---", ""],
      [unassigned]: [...task, "---", ""],
    })
    await openTaskChute(page)
    await expect(taskRow(page, unassigned)).toBeVisible()
    await setListWidth(page, cdp, width, height)
    expect(await page.evaluate(() => window.matchMedia("(hover: none)").matches)).toBe(true)
    if (layout) await expect(page.locator("body")).toHaveClass(new RegExp(layout))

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

    await expect(row.locator(".taskchute-project-name")).toBeVisible({ visible: width >= 800 })

    // The invisible "Set project" can sit well to the left of the clock.
    if (width <= 900) {
      const before = await activeFile()
      const empty = taskRow(page, unassigned)
      const spot = await empty.evaluate((el) => {
        const rect = (sel: string) => el.querySelector(sel)!.getBoundingClientRect()
        const name = rect(".task-name")
        const time = rect(".task-time-range")
        const end = time.top < name.bottom ? time.left : rect(".task-item__main").right
        return { x: end - 40, y: name.top + name.height / 2, blank: end - 40 > name.right }
      })
      expect(spot.blank).toBe(true)
      const points: Array<{ x: number; y: number }> = [spot]
      const offer = empty.locator(".taskchute-project-placeholder")
      if (width >= 800) {
        await expect(offer).toHaveCSS("opacity", "0")
        // Measure the space reserved for the hidden offer.
        const center = await offer.evaluate((el) => {
          const box = el.getBoundingClientRect()
          if (!box.width || !box.height) throw new Error("Expected space for Set project")
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        })
        points.push(center)
      }
      for (const point of points) {
        await tap(point)
        await page.waitForTimeout(500)
        await expect(offer).toBeHidden()
        await expect(page.locator(".modal, .menu, .taskchute-project-picker")).toHaveCount(0)
        expect(await activeFile()).toBe(before)
      }
    }
    if (!shown) return

    const link = await linkIcon(row)
    expect(link).toMatchObject({ insideBox: true, beforeTime: true, onTop: true })
    await tap(link.at)
    await expect.poll(activeFile).toBe(`Projects/${PROJECT}.md`)
  })
}
