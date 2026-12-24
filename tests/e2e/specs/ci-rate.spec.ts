import fs from "node:fs"
import { expect, test } from "../fixtures"
import { TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../helpers/aiTask"
import { type FakeStep, reply, writeFakeAgent } from "../helpers/fakeAgent"
import { createNotes } from "../helpers/vault"

// Measuring only, on ci/lev-749-terminal-tabs. An answer comes in while the settings open and
// close: is all of it in the chat? Once without the settings, to compare.

const TASK = `${TASK_FOLDER}/Count.md`
const settings = true

for (const [every, LAST] of [[50, 400], [100, 300]]) {
  test(`rate: a piece of the answer every ${every} ms`, async ({ obsidian, home }) => {
    test.setTimeout(150_000)
    const { page, errors } = obsidian
    const steps: FakeStep[] = []
    for (let i = 1; i <= LAST; i++) steps.push(reply(`n${i},`), { waitMs: every })
    steps.push(reply("the end"))
    await enableAiTasks(page, writeFakeAgent(home!, { turns: [steps] }).cli)
    await createNotes(page, {
      [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Count.", ""].join("\n"),
    })
    await openTaskChute(page)
    await taskRow(page, TASK).locator(".play-stop-button").click()
    await expect(page.locator(".ai-chat")).toContainText("n5,", { timeout: 20_000 })
    let closes = 0
    const text = () => page.locator(".ai-chat").first().innerText()
    const until = Date.now() + 45_000
    while (settings && Date.now() < until && !(await text()).includes(`n${LAST},`)) {
      const opened = page.context().waitForEvent("page", { timeout: 3_000 }).catch(() => null)
      await page.evaluate(() => window.app.setting.open())
      const own = await opened
      await page.waitForTimeout(150)
      const closed = own?.waitForEvent("close", { timeout: 5_000 }).catch(() => undefined)
      await page.evaluate(() => window.app.setting.close())
      await closed
      closes++
    }
    await page.waitForTimeout(settings ? 6_000 : 14_000)
    const shown = (await text()).replace(/\s+/g, "")
    const lost: number[] = []
    for (let i = 1; i <= LAST; i++) if (!shown.includes(`n${i},`)) lost.push(i)
    const result = {
      every, times: LAST,
      sha: process.env.LEV749_SHA, settings, closes, lost, end: shown.includes("theend"),
      illegalAccess: errors.filter((e) => e.includes("illegal access")).length,
      otherErrors: [...new Set(errors.filter((e) => !e.includes("illegal access")))],
      tail: shown.slice(-160),
    }
    fs.appendFileSync(`${process.env.PROOF}/rate.jsonl`, `${JSON.stringify(result)}\n`)
    console.log(JSON.stringify(result))
    errors.length = 0
  })
}
