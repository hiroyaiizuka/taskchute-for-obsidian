import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeAgent, type FakeStep } from "../../helpers/fakeAgent"
import { picture, record } from "../../helpers/repro"
import { createNotes } from "../../helpers/vault"

// Reproduction only (branch ci/lev-repro-428map, not for a release): what
// becomes of a message that waits ("Send later") after a stop.

const TASK = `${TASK_FOLDER}/Draft the page.md`

async function startTask(page: Page, cli: string, project = ""): Promise<void> {
  await enableAiTasks(page, cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, ...(project ? [`project: "[[${project}]]"`] : []), "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
}

async function say(page: Page, text: string): Promise<void> {
  const input = page.locator(".ai-chat__input")
  await input.fill(text)
  await input.press("Enter")
}

const replies = (page: Page) => page.locator(".ai-chat__reply")
const waiting = (page: Page) => page.locator(".ai-chat__queued-text").allTextContents()

/** The AI works on the first message, and these wait. */
async function working(page: Page, home: string, turns: FakeStep[][], ...texts: string[]): Promise<FakeAgent> {
  const agent = writeFakeAgent(home, { turns: [[reply("Working on it."), "until-stopped"], ...turns] })
  await startTask(page, agent.cli)
  await expect(replies(page)).toHaveText("Working on it.", { timeout: 20_000 })
  for (const text of texts) await say(page, text)
  await expect(page.locator(".ai-chat__queued-text")).toHaveText(texts)
  return agent
}

/** The square beside the box, which stops the reply only. */
async function stopReply(page: Page): Promise<void> {
  await page.locator(".ai-chat__send").click()
  await expect(page.locator(".ai-chat__working")).toHaveCount(0)
}

test("2 ■ on the task's row, then another message", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = await working(page, home!, [[reply("Second answer.")]], "Also add a table")
  await picture(page, "2-1-one-waits")
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect.poll(() => rowState(taskRow(page, TASK))).toBe("done")
  await expect(page.locator(".ai-chat__queued-text")).toHaveText("Also add a table")
  await picture(page, "2-2-stopped-still-shown")
  const shownAfterStop = await waiting(page)

  await say(page, "Make it shorter")
  await expect(replies(page).last()).toHaveText("Second answer.", { timeout: 20_000 })
  await page.waitForTimeout(3_000)
  await picture(page, "2-3-after-another-message")
  const left = await waiting(page)
  const sent = agent.messages()
  const isThere = [...left, ...sent].some((text) => text.includes("Also add a table"))
  record({ result: isThere ? "ok" : "bug", shownAfterStop, waitingAfter: left, sent, notices: await page.locator(".notice").allTextContents() })
  expect(isThere).toBe(true)
})

test("3 control: after Stop alone nothing goes out", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = await working(page, home!, [[reply("Second answer.")]], "Publish the page")
  await stopReply(page)
  await page.waitForTimeout(10_000)
  const sent = agent.messages()
  const left = await waiting(page)
  record({ result: sent.length === 1 && left.length === 1 ? "ok" : "bug", isControl: true, sent, waitingAfter: left })
  expect(sent).toEqual(["Draft it."])
  expect(left).toEqual(["Publish the page"])
})

test("3 Stop, then another message is sent and answered", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = await working(page, home!, [[reply("Second answer.")], [reply("Published.")]], "Publish the page")
  await stopReply(page)
  await expect(page.locator(".ai-chat__queue-send")).toBeVisible()
  await picture(page, "3-1-stopped-it-waits")
  await say(page, "Fix the title first")
  await expect(page.locator(".ai-chat__reply", { hasText: "Second answer." })).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(3_000)
  await picture(page, "3-2-after-the-answer")
  const sent = agent.messages()
  const left = await waiting(page)
  record({ result: sent.includes("Publish the page") ? "bug" : "ok", sent, waitingAfter: left })
  expect(sent).toEqual(["Draft it.", "Fix the title first"])
})

test("3 Stop with two waiting, then Send now", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = await working(page, home!, [[reply("Second answer.")], [reply("Published.")]], "Fix the title", "Publish the page")
  await stopReply(page)
  await picture(page, "3-3-stopped-two-wait")
  await page.getByRole("button", { name: "Send now" }).click()
  await expect(page.locator(".ai-chat__reply", { hasText: "Second answer." })).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(3_000)
  await picture(page, "3-4-two-after-send-now")
  const sent = agent.messages()
  const left = await waiting(page)
  record({ result: sent.includes("Publish the page") ? "bug" : "ok", sent, waitingAfter: left })
  expect(sent).toEqual(["Draft it.", "Fix the title"])
})

test("3 control: Stop, Remove, then another message", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = await working(page, home!, [[reply("Second answer.")]], "Publish the page")
  await stopReply(page)
  await page.locator(".ai-chat__queued").getByRole("button", { name: "Remove" }).click()
  await say(page, "Fix the title first")
  await expect(replies(page).last()).toHaveText("Second answer.", { timeout: 20_000 })
  await page.waitForTimeout(3_000)
  const sent = agent.messages()
  record({ result: sent.includes("Publish the page") ? "bug" : "ok", isControl: true, sent })
  expect(sent).toEqual(["Draft it.", "Fix the title first"])
})

const ROOM = "TaskChute/AI/Projects/Site"
const FIRST = "Rule one.\n"

test.describe("the AI of the project writes in AGENTS.md while its Edit dialog is open", () => {
  test.use({
    seedVault: {
      "Projects/Site.md": `---\nstatus: todo\nai_instructions: "[[${ROOM}/AGENTS]]"\n---\n`,
      [`${ROOM}/AGENTS.md`]: FIRST,
      [`${ROOM}/CLAUDE.md`]: "@AGENTS.md\n",
      [`${ROOM}/MEMORY.md`]: "",
      [`${ROOM}/sources`]: null,
    },
  })

  test("1a by an AI task that runs", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const file = path.join(vaultDir, ROOM, "AGENTS.md")
    const agent = writeFakeAgent(home!, { turns: [[reply("Reading."), { waitMs: 12_000 }, { write: { file, text: "Rule two, written by the AI.\n" } }, reply("Added a rule.")]] })
    await page.evaluate((id) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = "Projects"
    }, PLUGIN_ID)
    await startTask(page, agent.cli, "Site")
    await expect(replies(page)).toHaveText("Reading.", { timeout: 20_000 })
    const view = page.locator(".taskchute-view-root")
    await view.locator(".drawer-toggle").click()
    await view.locator('.navigation-nav-item[data-section="projects"]').click()
    await page.locator(".project-board-card", { hasText: "Site" }).locator(".project-board-card__menu").click()
    await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
    const modal = page.locator(".modal.project-edit-modal")
    await expect(modal.locator(".project-instructions-input")).toHaveValue(FIRST.trim())
    expect(fs.readFileSync(file, "utf8"), "the dialog was open first").toBe(FIRST)

    await expect.poll(() => fs.readFileSync(file, "utf8"), { timeout: 20_000 }).toContain("Rule two")
    const outside = fs.readFileSync(file, "utf8")
    await page.waitForTimeout(2_000)
    await modal.locator(".project-instructions-input").fill("Rule one, clearer.")
    await picture(page, "1a-ai-1-written-by-the-ai-dialog-open")
    await modal.getByRole("button", { name: "Save", exact: true }).click()
    await expect(modal).toHaveCount(0)
    await picture(page, "1a-ai-2-saved")
    const after = fs.readFileSync(file, "utf8")
    record({ result: after.includes("Rule two") ? "ok" : "bug", before: FIRST, outside, after, notices: await page.locator(".notice").allTextContents() })
    expect(after).toContain("Rule two")
  })
})
