import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// Pictures for the pull request of LEV-733, of either version. Only on ci/lev-733-stopped-messages.

const DIR = process.env.LEV733_PICTURES ?? ""
const TASK = `${TASK_FOLDER}/Draft the page.md`

test.skip(DIR === "", "only for the pictures")

async function say(page: Page, text: string): Promise<void> {
  const input = page.locator(".ai-chat__input")
  await input.fill(text)
  await input.press("Enter")
}

async function picture(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(500)
  await page.locator(".mod-right-split").screenshot({ path: path.join(DIR, `${name}.png`) })
}

for (const language of ["en", "ja"] as const) {
  test.describe(`in ${language}`, () => {
    test.use({ language })
    for (const how of ["row", "stop"] as const) {
      test(`pictures of ${how}`, async ({ obsidian, home }) => {
        const { page } = obsidian
        const texts = language === "en" ? ["Also add a table", "Make it shorter"] : ["表も付けて", "もっと短くして"]
        const agent = writeFakeAgent(home!, { turns: [[reply("Working on it."), "until-stopped"], [reply("Here is a shorter one.")], [reply("Added a table.")]] })
        await enableAiTasks(page, agent.cli)
        await createNotes(page, {
          [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n"),
        })
        await openTaskChute(page)
        await taskRow(page, TASK).locator(".play-stop-button").click()
        await expect(page.locator(".ai-chat__reply")).toHaveText("Working on it.", { timeout: 20_000 })
        await say(page, texts[0])
        await expect(page.locator(".ai-chat__queued-text")).toHaveCount(1)
        if (how === "stop") {
          await page.locator(".ai-chat__send").click()
          await expect(page.locator(".ai-chat__working")).toHaveCount(0)
        } else {
          await taskRow(page, TASK).locator(".play-stop-button").click()
          await expect.poll(() => rowState(taskRow(page, TASK))).toBe("done")
        }
        await picture(page, `${language}-${how}-1-stopped`)
        await say(page, texts[1])
        await expect(page.locator(".ai-chat__reply", { hasText: "Here is a shorter one." })).toBeVisible({ timeout: 20_000 })
        await page.waitForTimeout(2_000)
        await picture(page, `${language}-${how}-2-after-another`)
        console.log(JSON.stringify({ language, how, sent: agent.messages(), waiting: await page.locator(".ai-chat__queued-text").allTextContents() }))
      })
    }
  })
}
