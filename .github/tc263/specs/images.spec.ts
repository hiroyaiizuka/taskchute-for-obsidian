import path from "node:path"
import fs from "node:fs"
import { test, expect } from "../../fixtures"
import { project, note, openProject, button, change, projectLabel, dayLabel, rowLabel, row } from "./common"
import { step } from "./trace"

test.use({ seedVault: { [project]: note } })
test("three screenshots of project comments", async ({ obsidian }) => {
  const page = obsidian.page
  const out = process.env.TC_EVIDENCE!
  const screen = page.locator(".project-screen-frame")
  const options = { animations: "disabled", caret: "hide" } as const
  const save = (name: string, bytes: Buffer, text: string) => {
    fs.writeFileSync(path.join(out, name + ".png"), bytes, { flag: "wx" })
    fs.appendFileSync(path.join(process.env.HOME!, "image-text"), text + "\n")
  }
  await openProject(page)
  await expect(page.locator(button)).toHaveCount(1)
  await expect(page.locator(button)).toBeHidden()
  await page.mouse.move(1, 1)
  step("hidden")
  save("hidden", await screen.screenshot(options), await screen.innerText())
  await change(page, "projectCommentsEnabled", true, async prefs => {
    const rows = [dayLabel, rowLabel, projectLabel].map(name => row(prefs, name))
    await prefs.setViewportSize({ width: 1150, height: 960 })
    await rows[1].evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }))
    await prefs.mouse.move(1,1)
    for (const item of rows) await expect(item).toBeInViewport({ ratio: 0.99 })
    const boxes = await Promise.all(rows.map(item => item.boundingBox()))
    if (!boxes.every(b => b !== null)) throw Error("missing row")
    const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y))
    const width = Math.max(...boxes.map(b => b.x + b.width)) - x
    const height = Math.max(...boxes.map(b => b.y + b.height)) - y
    save("settings", await prefs.screenshot({ ...options, clip: { x, y, width, height } }),
      (await Promise.all(rows.map(item => item.innerText()))).join("\n"))
  })
  step("shown")
  await expect(page.locator(button)).toBeVisible()
  save("shown", await screen.screenshot(options), await screen.innerText())
})
