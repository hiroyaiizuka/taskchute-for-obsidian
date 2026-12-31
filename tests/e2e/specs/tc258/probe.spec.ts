import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { box, makeTask, pane, play, queued, say, stopTask, strictAgent } from "../../helpers/tc258"

// Two questions about what was seen before. Nothing here is a check of the change.

const write = (value: object) => {
  const file = process.env.TC258_PROBE
  if (file) fs.appendFileSync(file, `${JSON.stringify({ built: process.env.TASKCHUTE_E2E_PLUGIN_DIR?.split("/").pop(), ...value })}\n`)
}

for (const plugin of ["on", "off"]) {
  for (const touched of [false, true]) {
    test(`who asks before the window closes: the plugin is ${plugin}, ${touched ? "after a click" : "nobody clicked"}`, async ({ obsidian, home }) => {
      const { page } = obsidian
      const log = path.join(home!, "unload.jsonl")
      if (plugin === "off") await page.evaluate((id) => (window.app.plugins as unknown as { disablePlugin(id: string): Promise<void> }).disablePlugin(id), PLUGIN_ID)
      if (touched) await page.locator(".workspace-tab-header-container").first().click({ position: { x: 2, y: 2 } })
      await page.evaluate((file) => {
        const disk = (window as unknown as { require(name: string): typeof import("fs") }).require("fs")
        const put = (how: string) => disk.appendFileSync(file, `${JSON.stringify({ how, stack: new Error().stack })}\n`)
        const real = Object.getOwnPropertyDescriptor(Event.prototype, "preventDefault")!.value as () => void
        Event.prototype.preventDefault = function () {
          if (this.type === "beforeunload") put("preventDefault")
          real.call(this)
        }
        const value = Object.getOwnPropertyDescriptor(BeforeUnloadEvent.prototype, "returnValue")!
        Object.defineProperty(BeforeUnloadEvent.prototype, "returnValue", { ...value, set(this: BeforeUnloadEvent, to: unknown) { put(`returnValue = ${String(to)}`); value.set!.call(this, to) } })
      }, log)
      const seen = obsidian.errors.length
      await obsidian.reopen()
      const asked = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as object) : []
      write({ what: "unload", plugin, touched, asked, errors: obsidian.errors.slice(seen) })
      obsidian.errors.length = 0
    })
  }
}

test("what is on the screen right after Edit in a chat whose AI was stopped at its start", async ({ obsidian, home }) => {
  const agent = strictAgent(home!, { startsWith: path.join(home!, "never") })
  const { page } = obsidian
  await enableAiTasks(page, agent.cli)
  await makeTask(page, { prompt: "Draft it." })
  await openTaskChute(page)
  await play(page)
  await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
  await say(pane(page), "Keep it short.")
  await expect(queued(pane(page)).last()).toContainText("Keep it short.")
  await stopTask(page)
  await expect(queued(pane(page))).toHaveCount(2)
  await box(pane(page)).fill("Add a")
  const at = await page.evaluate(async () => {
    const rows = () => Array.from(document.querySelectorAll(".ai-chat__queued-text")).map(({ textContent }) => textContent)
    const start = performance.now()
    const found: { ms: number; rows: (string | null)[]; box?: string }[] = []
    const look = () => found.push({ ms: Math.round(performance.now() - start), rows: rows(), box: document.querySelector<HTMLTextAreaElement>(".ai-chat__input")?.value })
    const row = Array.from(document.querySelectorAll(".ai-chat__queued")).find(({ textContent }) => textContent?.includes("Keep it short."))!
    row.querySelector<HTMLElement>("[aria-label='Edit']")!.click()
    look()
    for (const wait of [10, 40, 50, 100, 300, 1000]) {
      await new Promise((resolve) => setTimeout(resolve, wait))
      look()
    }
    return found
  })
  write({ what: "edit", at })
})
