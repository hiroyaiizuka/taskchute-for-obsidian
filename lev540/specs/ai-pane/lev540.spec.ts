import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  TASK_FOLDER,
  enableAiTasks,
  openTaskChute,
  rowState,
  showBoard,
  taskRow,
  todayKey,
} from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"
import { readJsonFile } from "../../helpers/readJsonFile"

// LEV-540: pictures of today's lists before and after Obsidian goes away, with
// made-up tasks and a made-up AI, and a file of what was timed then.

const OUT = process.env.LEV540_OUT ?? "."
const PIECE = process.env.PIECE ?? "local"
const IS_FIX = PIECE === "fix"
const HUMAN = `${TASK_FOLDER}/週報を書く.md`
const AI = `${TASK_FOLDER}/週報の下調べ.md`

test.use({ language: "ja" })

type Way = "reload" | "closed" | "killed"
type Session = Parameters<Parameters<typeof test>[2]>[0]["obsidian"]

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(700)
  await page.screenshot({ path: path.join(OUT, `${PIECE}-${name}.png`) })
}

async function bothLists(page: Page, name: string): Promise<void> {
  await showBoard(page, "human")
  await shot(page, `${name}-my-tasks`)
  await showBoard(page, "ai")
  await shot(page, `${name}-ai-tasks`)
}

/** What each row says, whichever list it is on. */
async function states(page: Page): Promise<Record<string, string>> {
  await showBoard(page, "human")
  await taskRow(page, HUMAN).waitFor()
  const human = await rowState(taskRow(page, HUMAN))
  await showBoard(page, "ai")
  await taskRow(page, AI).waitFor()
  return { human, ai: await rowState(taskRow(page, AI)) }
}

async function timers(vaultDir: string): Promise<Record<string, string>> {
  const file = path.join(vaultDir, "TaskChute", "Logs", "running-task.json")
  if (!fs.existsSync(file)) return {}
  const saved = await readJsonFile<{ taskPath: string; startTime: string }[]>(file)
  return Object.fromEntries(saved.map(({ taskPath, startTime }) => [taskPath, startTime]))
}

async function start(obsidian: Session, home: string): Promise<string> {
  const { page } = obsidian
  await page.setViewportSize({ width: 1360, height: 820 })
  const agent = writeFakeAgent(home, {
    turns: [[reply("先週の記録を読んでいます。"), "until-stopped"], [reply("続きから始めました。下書きの材料は3つあります。")]],
  })
  await enableAiTasks(page, agent.cli)
  const today = await todayKey(page)
  await createNotes(page, {
    [HUMAN]: ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""].join("\n"),
    [AI]: [
      "---", "tags:", "  - task", "isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true",
      `routine_start: "${today}"`, "ai_task: true", "ai_task_host: claude",
      "obsidian_sync:", "  enabled: true", '  taskTitle: "週報を書く"', "  matchType: exact",
      "---", "", "## Prompt", "", "週報の材料を集めてください。", "",
    ].join("\n"),
  })
  await openTaskChute(page)
  await showBoard(page, "human")
  await taskRow(page, HUMAN).locator(".play-stop-button").click()
  await expect(page.locator(".ai-chat__reply")).toContainText("先週の記録", { timeout: 20_000 })
  await expect.poll(async () => Object.keys(await timers(obsidian.vaultDir)).length).toBe(2)
  // The screen shows minutes: something is to be seen of the time that went by.
  await page.waitForTimeout(3_000)
  return agent.cli
}

async function away(obsidian: Session, how: Way, cli: string): Promise<Page> {
  if (how === "reload") {
    await obsidian.page.reload()
    await obsidian.page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  } else await obsidian.reopen({ killed: how === "killed" })
  const { page } = obsidian
  await page.setViewportSize({ width: 1360, height: 820 })
  await enableAiTasks(page, cli)
  await openTaskChute(page)
  // The version without the change clears the timers a moment after this.
  await page.waitForTimeout(4_000)
  return page
}

for (const how of ["reload", "closed", "killed"] as const) {
  test(`list ${how}`, async ({ obsidian, home }) => {
    test.setTimeout(240_000)
    const cli = await start(obsidian, home!)
    await bothLists(obsidian.page, `${how}-1-before`)
    const before = { states: await states(obsidian.page), timers: await timers(obsidian.vaultDir) }

    const page = await away(obsidian, how, cli)
    await bothLists(page, `${how}-2-after`)
    const after = { states: await states(page), timers: await timers(obsidian.vaultDir) }
    fs.writeFileSync(path.join(OUT, `${PIECE}-${how}.json`), JSON.stringify({ piece: PIECE, how, before, after }, null, 2))

    expect(before.states).toEqual({ human: "running", ai: "running" })
    if (IS_FIX) expect(after).toEqual(before)
    else expect(after.states).not.toEqual(before.states)
  })
}

test("owner", async ({ obsidian, home }) => {
  test.skip(!IS_FIX, "only the changed version goes on")
  test.setTimeout(240_000)
  const cli = await start(obsidian, home!)
  await showBoard(obsidian.page, "ai")
  await shot(obsidian.page, "owner-1-before-closing")

  const page = await away(obsidian, "closed", cli)
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await page.locator(".ai-chat__row[data-run]", { hasText: "週報の下調べ" }).click()
  const goOn = page.locator(".ai-chat__card.is-interrupted").getByRole("button", { name: "続ける", exact: true })
  await expect(goOn).toBeVisible()
  await shot(page, "owner-2-opened-again")

  const kept = await timers(obsidian.vaultDir)
  await goOn.click()
  await expect(page.locator(".ai-chat__reply").last()).toContainText("続きから始めました", { timeout: 20_000 })
  expect(await timers(obsidian.vaultDir)).toEqual(kept)
  await shot(page, "owner-3-gone-on-with")

  await page.locator(".ai-chat__open-tab", { hasText: "週報の下調べ" }).locator(".ai-chat__open-tab-close").click()
  const question = page.locator(".taskchute-confirm-modal")
  await expect(question).toBeVisible()
  await shot(page, "owner-4-asks-before-closing")
  await question.getByRole("button", { name: "止めて閉じる" }).click()
  await expect.poll(() => states(page)).toEqual({ human: "done", ai: "done" })
  await expect(page.locator(".ai-chat__open-tab")).toHaveCount(0)
  await shot(page, "owner-5-closed")
  expect(await timers(obsidian.vaultDir)).toEqual({})
})
