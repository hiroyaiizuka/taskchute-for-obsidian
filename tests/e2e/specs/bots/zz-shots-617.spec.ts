// Pictures for #617, not a check of it: a reply in the middle of which the plan changed, in a chat with a Bot,
// as its turn ended and after Obsidian was opened again. It goes through on the version before the fix too, so how
// often the reply is there is only printed.
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, PLUGIN_ID } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true, language: "ja" })

const ASKED = "公開前の確認を進めて"
const FIRST = "リンクを3つ確かめました。"
const LAST = "料金の表も直しました。"
const PLAN = [
  { content: "リンクを確かめる", status: "completed" },
  { content: "料金の表を直す", status: "in_progress" },
] as const

const chat = (page: Page) => botView(page).locator(".ai-chat")

/** The turn as Claude Code keeps it. The fake writes neither the plan nor what it comes between. `message` is the line of the user. */
function asClaudeCodeKeepsIt(message: Record<string, unknown>, first: string, plan: readonly object[], last: string): string {
  const { cwd } = message
  const said = (id: string, block: object) => ({ type: "assistant", cwd, message: { id, role: "assistant", content: [block] } })
  const lines = [
    said("reply-1", { type: "text", text: first }),
    said("reply-1", { type: "tool_use", id: "plan-1", name: "TodoWrite", input: { todos: plan } }),
    { type: "user", cwd, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "plan-1", content: "Todos have been modified successfully." }] } },
    said("reply-2", { type: "text", text: last }),
  ]
  const linked = lines.map((line, index) => ({ ...line, uuid: `line-${index + 1}`, parentUuid: index ? `line-${index}` : message.uuid }))
  return [message, ...linked].map((line) => `${JSON.stringify(line)}\n`).join("")
}

async function shoot(page: Page, name: string): Promise<void> {
  await page.evaluate(() => {
    const app = window.app as unknown as { changeTheme(theme: string): void; workspace: { leftSplit: { collapse(): void } } }
    app.changeTheme("moonstone")
    app.workspace.leftSplit.collapse()
  })
  await expect(page.locator("body")).toHaveClass(/theme-light/)
  await page.setViewportSize({ width: 1280, height: 800 })
  // The text of a reply is drawn a moment after its place.
  const empty = chat(page).locator(".ai-chat__reply").filter({ hasNotText: /\S/u })
  await expect(empty).toHaveCount(0)
  await expect(chat(page).locator(".ai-chat__reply").last()).toBeInViewport()
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: "disabled" })
  const replies = await chat(page).locator(".ai-chat__reply").allInnerTexts()
  const times = replies.join("\n").split(LAST).length - 1
  console.log(`[shot] ${name} 返事の数=${times}（「${LAST}」が出た回数。吹き出しは${replies.length}個）`)
}

test("a reply in the middle of which the plan changed, before and after Obsidian is opened again", async ({ obsidian: { page }, home }) => {
  test.setTimeout(150_000)
  const agent = writeFakeAgent(home!, {
    readable: true,
    mode: "auto",
    turns: [[reply(FIRST), { update: { sessionUpdate: "plan", entries: PLAN.map((entry) => ({ ...entry, priority: "medium" })) } }, reply(LAST)]],
  })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await chat(page).locator(".ai-chat__input").fill(ASKED)
  await chat(page).locator(".ai-chat__input").press("Enter")
  await expect(chat(page)).toContainText(LAST, { timeout: 30_000 })
  await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)
  await shoot(page, "617-before-reopen")

  const { sessionId } = agent.received().find(({ method }) => method === "session/prompt")!.params
  const file = path.join(home!, ".claude", "projects", "e2e", `${String(sessionId)}.jsonl`)
  const [message, title] = fs.readFileSync(file, "utf8").split("\n")
  fs.writeFileSync(file, `${asClaudeCodeKeepsIt(JSON.parse(message) as Record<string, unknown>, FIRST, PLAN, LAST)}${title}\n`)

  // Obsidian saves which panes are open a while after they were opened.
  await page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
  await page.reload()
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 30_000 })
  await enableAiTasks(page, agent.cli)
  if (!(await botView(page).first().isVisible())) {
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-taskchute-view`)
    await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  }
  // Only what the AI kept has the plan: once it is there, all of the record is on screen.
  await expect(chat(page).locator(".ai-chat__plan")).toBeVisible({ timeout: 30_000 })
  await shoot(page, "617-after-reopen")
})
