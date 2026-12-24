import fs from "node:fs"
import path from "node:path"
import { test } from "../../fixtures"
import { mixedDayRow, openMixedDay, setEstimates, setListWidth } from "../../helpers/taskRows"
import { endWatch, startWatch } from "./lev694-grip-watch"

// LEV-694: once, a grip under a still mouse went back to unseen after about
// half a second. This rests the mouse on it again and again and notes what
// came before the hover was lost. It writes a table; it judges nothing.
const OUT = process.env.LEV694_OUT ?? ""
const TIMES = 10
const REST_MS = 2_500

test("a still mouse rests on a grip", async ({ obsidian }) => {
  test.setTimeout(8 * 60_000)
  const { page } = obsidian
  fs.mkdirSync(OUT, { recursive: true })
  await openMixedDay(page)
  await setEstimates(page, false)
  const cdp = await page.context().newCDPSession(page)
  const row = mixedDayRow(page, "shortWithGoal")
  const grip = row.locator(".drag-handle")
  const taskPath = (await row.getAttribute("data-task-path"))!
  const all: Record<string, Array<ReturnType<typeof endWatch>>> = {}
  for (const { name, resize, title } of [
    { name: "as in the test: the width changes first", resize: true, title: true },
    { name: "the width changes first, the grip has no title", resize: true, title: false },
    { name: "the width stays", resize: false, title: true },
  ]) {
    for (let i = 0; i < TIMES; i++) {
      if (resize) await setListWidth(page, cdp, 1100)
      await setListWidth(page, cdp, 901)
      await page.mouse.move(2, 2)
      await page.waitForTimeout(400)
      if (!title) await grip.evaluate((el) => el.removeAttribute("title"))
      await row.hover()
      await grip.hover()
      await page.evaluate(startWatch, taskPath)
      const box = (await grip.boundingBox())!
      await page.waitForTimeout(REST_MS)
      ;(all[name] ??= []).push(await page.evaluate(endWatch, { x: box.x + box.width / 2, y: box.y + box.height / 2 }))
    }
  }
  const lines = [`# the mouse rests on a grip for ${REST_MS}ms, ${TIMES} times each`]
  for (const [name, got] of Object.entries(all)) {
    lines.push("", `## ${name}: hover lost ${got.filter((g) => !g.hovered).length} of ${got.length}`)
    got.forEach((g, i) => {
      const { seen, ...rest } = g
      lines.push(`- ${i + 1}: ${JSON.stringify(rest)}`, ...seen.map((s) => `    ${s.ms}ms ${s.what}`))
    })
  }
  console.log(lines.join("\n"))
  fs.writeFileSync(path.join(OUT, "grip-watch.md"), `${lines.join("\n")}\n`)
  fs.writeFileSync(path.join(OUT, "grip-watch.json"), JSON.stringify(all, null, 1))
})
