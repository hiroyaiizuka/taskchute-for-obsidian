import fs from "node:fs"
import path from "node:path"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { printed, realClaudePath, runIdOf, tabOf, terminalOf } from "../aiTerminal"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// LEV-433: "ゴールを作る ▼ → AI と壁打ちして作る". The goal note is made, then
// the AI task "ゴールを練る：<名前>" starts with its terminal under the task
// list, and what was agreed is written into the goal note. Real Claude Code.

const GOALS = "Goals"
const PARENT = "講座をローンチする"
const GOAL = "講座を売る"
const GOAL_PATH = `${GOALS}/${GOAL}.md`
const TASK_PATH = `TaskChute/Tasks/ゴールを練る：${GOAL}.md`

test("goal-brainstorm", async ({ obsidian, recorder }) => {
  test.setTimeout(600_000)
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, await realClaudePath(), "terminal")
  await page.evaluate(
    ([id, goals]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = true
      plugin.settings.goalsFolder = goals
    },
    [PLUGIN_ID, GOALS] as const,
  )
  await createNotes(page, {
    [`${GOALS}/${PARENT}.md`]: ["---", "status: in-progress", "---", "", "## 目的", "", "冬の講座を出す", ""].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="goals"]').click()
  await expect(page.locator(".goal-tree-view")).toBeVisible()

  await recorder.start("ゴールを、AI と壁打ちして作る", {
    sub: "AI は本物の Claude Code。録画した人のアカウントで動いている",
    say: "ゴールを、AI と壁打ちして作ります。AI は本物の Claude Code です。",
  })

  await recorder.chapter("① 「ゴールを作る ▼」を押す", { sub: "「自分で作る」と「AI と壁打ちして作る」を選べる" })
  await recorder.click(page.locator(".goal-tree-view__create"))
  const items = page.locator(".menu .menu-item")
  await expect(items).toHaveText(["自分で作る", "AI と壁打ちして作る"])
  await recorder.hover(items.nth(1))
  await recorder.pause(800)

  await recorder.chapter("② 「AI と壁打ちして作る」で、名前と親のゴールを決める", {
    sub: "ゴールのノートは、自分で作るときと同じ形でできる",
  })
  await recorder.click(items.nth(1))
  const modal = page.locator(".modal.goal-form-modal")
  await expect(modal).toBeVisible()
  await modal.locator(".goal-form-name").pressSequentially(GOAL, { delay: 60 })
  await modal.locator(".goal-form-parent").selectOption({ label: PARENT })
  await recorder.click(modal.getByRole("button", { name: "作る" }))
  await expect(modal).toHaveCount(0)
  await expect.poll(() => fs.existsSync(path.join(vaultDir, GOAL_PATH))).toBe(true)

  await recorder.chapter("③ タスク「ゴールを練る：講座を売る」が始まり、下にターミナルが開く", {
    sub: "AI はまず質問する。書いてよいのはこのゴールのノートだけ、と伝えてある",
    say: "タスク「ゴールを練る、講座を売る」が始まり、下にターミナルが開きます。AI はまず質問します。書いてよいのは、このゴールのノートだけです。",
  })
  await expect.poll(() => runIdOf(page, TASK_PATH), { timeout: 30_000 }).not.toBeNull()
  const runId = (await runIdOf(page, TASK_PATH))!
  await expect(page.locator(".ai-run-pane:not(.is-hidden)")).toBeVisible()
  // Its first question, in Japanese ("？"; Claude's own footer has only the ASCII "?").
  // On the way: the fresh vault's "trust this folder", and any notice Claude
  // Code shows over its screen ("… Esc to close").
  const questionDeadline = Date.now() + 180_000
  let trusted = false
  for (;;) {
    const text = await printed(page, runId)
    if (!trusted && text.includes("trustthisfolder")) {
      trusted = true
      await tabOf(page, runId).click()
      await terminalOf(page, runId).click()
      await page.keyboard.press("Enter")
    }
    if (text.includes("？")) break
    if (Date.now() > questionDeadline) throw new Error(`Claude Code asked nothing. Printed: ${text.slice(-600)}`)
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  const tail = (await printed(page, runId)).slice(-400)
  if (tail.includes("Esctoclose")) {
    await terminalOf(page, runId).click()
    await page.keyboard.press("Escape")
  }
  await recorder.pause(2500)

  await recorder.chapter("④ 答えて OK を出す", { sub: "目的・達成ライン・期限を答える" })
  await page.locator(".ai-run-pane:not(.is-hidden) .xterm").last().click()
  await page.keyboard.type(
    "目的は、冬の講座を 30 人に届けること。達成ラインは、有料の申し込み 30 件。期限は 2026-12-23。これで決まりなので、もう質問せずにノートに書いてください。",
    { delay: 20 },
  )
  await page.keyboard.press("Enter")

  await recorder.chapter("⑤ 書く前に確認が出る。ゴールのノートなので OK する", {
    sub: "AI はどのファイルを書くかを見せて待つ。ほかのファイルには書かない",
  })
  const terminal = page.locator(".ai-run-pane:not(.is-hidden) .xterm").last()
  const goalFile = `${GOAL}.md`
  const deadline = Date.now() + 300_000
  let approved = 0
  while (!/## 達成ライン[\s\S]*30/.test(fs.readFileSync(path.join(vaultDir, GOAL_PATH), "utf8"))) {
    if (Date.now() > deadline) throw new Error(`The goal note was not written. Printed: ${(await printed(page, runId)).slice(-800)}`)
    const text = await printed(page, runId)
    // The replay buffer is capped, so look at its end: an open question sits there.
    const fresh = text.slice(-700)
    if (/Doyouwantto(make|create|write|overwrite)/.test(fresh)) {
      expect(fresh).toContain(goalFile)
      await recorder.pause(2500)
      await terminal.click()
      await page.keyboard.press("Enter")
      approved += 1
      // Let the answered question leave the screen before looking again.
      await new Promise((resolve) => setTimeout(resolve, 4000))
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  expect(approved).toBeGreaterThan(0)
  await recorder.pause(4000)

  await recorder.chapter("⑥ ゴールのノートを開く", { sub: "話して決めた目的と達成ラインが入っている" })
  await page.evaluate(async (p) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      workspace: { getLeaf(kind: string): { openFile(file: unknown): Promise<void> } }
    }
    await app.workspace.getLeaf("split").openFile(app.vault.getAbstractFileByPath(p))
  }, GOAL_PATH)
  await expect(page.locator(".workspace-leaf.mod-active .view-header-title")).toContainText(GOAL)
  const note = fs.readFileSync(path.join(vaultDir, GOAL_PATH), "utf8")
  expect(note).toMatch(/## 目的[\s\S]*30/)
  await recorder.pause(3500)
})
