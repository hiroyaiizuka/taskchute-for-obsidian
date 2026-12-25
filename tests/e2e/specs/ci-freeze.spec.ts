import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../helpers/aiTask"
import { writeFakeAgent } from "../helpers/fakeAgent"
import { createNotes } from "../helpers/vault"

// Measuring only, for LEV-753. How long does the vault window stand still when the settings close?

const TIMES = 12
type SettingsApp = { setting: { open(): void; close(): void } }

/** The longest time the window did nothing else in the second after the closing began. */
async function closeAndWatch(page: Page): Promise<{ frozen: number; closeTook: number; before: number }> {
  const opened = page.context().waitForEvent("page", { timeout: 2_000 }).catch(() => null)
  await page.evaluate(() => (window.app as unknown as SettingsApp).setting.open())
  await opened
  await page.waitForTimeout(700)
  return page.evaluate(() => new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    let last = performance.now()
    let longest = 0
    let before = 0
    let closed = 0
    let closeTook = 0
    port1.onmessage = () => {
      const now = performance.now()
      longest = Math.max(longest, now - last)
      last = now
      if (closed > 0 && now - closed > 1_000) {
        resolve({ frozen: Math.round(longest), closeTook: Math.round(closeTook), before: Math.round(before) })
        return
      }
      port2.postMessage(0)
    }
    port2.postMessage(0)
    setTimeout(() => {
      before = longest
      longest = 0
      closed = performance.now()
      ;(window.app as unknown as SettingsApp).setting.close()
      closeTook = performance.now() - closed
    }, 500)
  }))
}

async function measure(page: Page, name: string): Promise<void> {
  const results: { frozen: number; closeTook: number; before: number }[] = []
  for (let i = 0; i < TIMES; i++) results.push(await closeAndWatch(page))
  const sorted = results.map(({ frozen }) => frozen).sort((a, b) => a - b)
  fs.appendFileSync(path.join(process.env.PROOF!, "freeze.jsonl"), `${JSON.stringify({
    os: process.platform, cell: process.env.LEV749_CELL, name, times: TIMES,
    median: sorted[sorted.length >> 1], max: sorted.at(-1), over80: sorted.filter((ms) => ms > 80).length, results,
  })}\n`)
}

const many = Object.fromEntries(Array.from({ length: 4_000 }, (_, i) => [
  `Notes/${i % 40}/Note ${i}.md`,
  `---\ntags: [made-up]\nnumber: ${i}\n---\n\n# Note ${i}\n\n${`Some words about number ${i}, with a link to [[Note ${(i * 7) % 4_000}]].\n`.repeat(12)}`,
]))

for (const [size, seed] of [["few notes", undefined], ["4000 notes", many]] as const) {
  test.describe(size, () => {
    test.use({ seedVault: seed })
    test(`freeze: ${size}`, async ({ obsidian, home }) => {
      test.setTimeout(300_000)
      const { page, errors } = obsidian
      const agent = writeFakeAgent(home!, { turns: [[{ stream: { ms: 120_000, every: 50 } }]] })
      const task = `${TASK_FOLDER}/Draft.md`
      await enableAiTasks(page, agent.cli)
      await createNotes(page, { [task]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n") })
      await openTaskChute(page)
      await page.waitForTimeout(seed ? 20_000 : 3_000)
      await measure(page, `${size}, nothing runs`)
      await taskRow(page, task).locator(".play-stop-button").click()
      await expect(page.locator(".ai-chat").first()).toContainText("w5w", { timeout: 20_000 })
      await measure(page, `${size}, an answer comes in`)
      errors.length = 0
    })
  })
}
