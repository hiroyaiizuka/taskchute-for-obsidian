import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, showBoard, writeFakeClaude } from "../../helpers/aiTask"
import { recordIfHidden, watchMouse } from "../../helpers/gripWatch"
import { mixedDayRow, openMixedDay, setListWidth } from "../../helpers/taskRows"

// Throwaway: how often a grip stays hidden under the mouse, and what a redraw under a still mouse does.
test.use({ language: "ja" })

test("point at the grips over and over", async ({ obsidian }, testInfo) => {
  test.setTimeout(9 * 60_000)
  const { page } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  await showBoard(page, "mixed")
  await openMixedDay(page)
  await page.addStyleTag({ content: ".drag-handle { transition: none !important; }" })
  await watchMouse(page)
  const cdp = await page.context().newCDPSession(page)
  const until = Date.now() + 7 * 60_000
  let tries = 0
  let hidden = 0
  while (Date.now() < until) {
    for (const width of [900, 840, 760, 640.5, 521, 480]) {
      await setListWidth(page, cdp, width)
      await page.mouse.move(2, 2)
      await page.waitForTimeout(400)
      for (const name of ["shortWithGoal", "running"] as const) {
        const row = mixedDayRow(page, name)
        const grip = row.locator(".drag-handle")
        await row.hover()
        await grip.hover()
        tries++
        const shown = await expect(grip).toHaveCSS("opacity", "1", { timeout: 2_000 }).then(() => true, () => false)
        if (!shown && (await recordIfHidden(page, grip, `in a ${width}px list`))) hidden++
      }
    }
  }
  console.log(`RESULT dense: ${hidden} hidden of ${tries}`)
})

test("redraw the list under a mouse that stays still", async ({ obsidian }, testInfo) => {
  test.setTimeout(4 * 60_000)
  const { page } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  await showBoard(page, "mixed")
  await openMixedDay(page)
  await page.addStyleTag({ content: ".drag-handle { transition: none !important; }" })
  await watchMouse(page)
  const cdp = await page.context().newCDPSession(page)
  await setListWidth(page, cdp, 840)
  const waits: Array<number | null> = []
  for (let i = 0; i < 40; i++) {
    const grip = mixedDayRow(page, i % 2 ? "running" : "shortWithGoal").locator(".drag-handle")
    await page.mouse.move(2, 2)
    await grip.hover()
    await expect(grip).toHaveCSS("opacity", "1")
    await grip.evaluate((el) => el.setAttribute("data-old", "1"))
    const redrawnAt = await page.evaluate((id) => {
      const plugin = window.app.plugins.plugins[id] as unknown as Record<string, unknown>
      const leaf = (window.app.workspace as unknown as { getLeavesOfType(t: string): Array<{ view: { renderTaskList?(): void } }> }).getLeavesOfType("taskchute-view")[0]
      if (!plugin || !leaf?.view.renderTaskList) throw new Error("no view to redraw")
      leaf.view.renderTaskList()
      return performance.now()
    }, PLUGIN_ID)
    await expect(page.locator("[data-old]"), "the old row is gone").toHaveCount(0)
    const wait = await grip.evaluate(
      (el, from) =>
        new Promise<number | null>((resolve) => {
          const check = () => {
            if (getComputedStyle(el).opacity === "1") resolve(Math.round(performance.now() - from))
            else if (performance.now() - from > 3_000) resolve(null)
            else requestAnimationFrame(check)
          }
          check()
        }),
      redrawnAt,
    )
    waits.push(wait)
    if (wait === null) await recordIfHidden(page, grip, "after a redraw under a still mouse")
  }
  fs.writeFileSync(path.join(process.env.PROBE_DIR!, "redraw.json"), JSON.stringify(waits))
  console.log(`RESULT redraw: ms until the new grip shows ${JSON.stringify(waits)}`)
})
