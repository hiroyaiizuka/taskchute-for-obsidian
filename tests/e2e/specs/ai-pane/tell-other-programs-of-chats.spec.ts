import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-563: other programs read from the run ledger, outside the vault, what the
// chat of a task is doing.

const TASK = `${TASK_FOLDER}/Draft the page.md`

interface LedgerRow {
  mode: string
  status: string
  endedAt: string | null
  log: string | null
  activity?: string
  activityAt?: string
}

async function ledgerRows(home: string): Promise<LedgerRow[]> {
  const folder = path.join(home, ".taskchute", "runtime")
  const names = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.endsWith(".json")) : []
  if (names.length === 0) return []
  return (await readJsonFile<{ runs: LedgerRow[] }>(path.join(folder, names[0]))).runs
}

test.describe("Tell other programs what a chat is doing", () => {
  test("The run ledger says when the AI replies, when it is done, and nothing of it once the chat is closed", async ({ obsidian, home }) => {
    const { page } = obsidian
    const agent = writeFakeAgent(home!, { turns: [[reply("Working on it."), "until-stopped"]] })
    await enableAiTasks(page, agent.cli)
    await createNotes(page, {
      [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n"),
    })
    await openTaskChute(page)
    await taskRow(page, TASK).locator(".play-stop-button").click()

    await expect(page.locator(".ai-chat__reply")).toHaveText("Working on it.", { timeout: 20_000 })
    const [working] = await ledgerRows(home!)
    expect(working).toMatchObject({ mode: "chat", status: "running", endedAt: null, log: null, activity: "working" })

    await page.locator(".ai-chat__send").click()
    await expect.poll(async () => (await ledgerRows(home!)).map(({ status, activity }) => `${status} ${activity}`)).toEqual(["running idle"])
    const [idle] = await ledgerRows(home!)
    expect(Date.parse(idle.activityAt!)).toBeGreaterThan(Date.parse(working.activityAt!))

    await taskRow(page, TASK).locator(".play-stop-button").click()
    await expect.poll(async () => (await ledgerRows(home!)).map(({ status, log }) => `${status} ${log}`)).toEqual(["stopped saved"])
    const [closed] = await ledgerRows(home!)
    expect(closed).not.toHaveProperty("activity")
    expect(closed).not.toHaveProperty("activityAt")
  })
})
