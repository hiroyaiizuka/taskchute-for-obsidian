import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

test.use({ isolatedHome: true })

const view = (page: Page): Locator => page.locator(".bot-view")
const PROJECT = "Projects/Course site.md"

const FOUND = {
  cards: [
    { rule: "stalled", target: "T1", question: "Shall we add the FAQ this week?", reason: "Untouched since 12/15.", options: ["This week", "Next week"] },
    { rule: "purpose", target: "P9", question: "About something there is not?", reason: "", options: ["Yes", "No"] },
  ],
  suggestions: [{ title: "Collect three voices", reason: "The page has none.", project: "P1" }],
}

async function makeBot(page: Page): Promise<void> {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    Object.assign(plugin.settings, { projectsFolder: "Projects" })
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await createNotes(page, {
    [PROJECT]: "---\nstatus: in-progress\n---\nThe page of the course.\n",
    "TaskChute/Task/Add the FAQ.md": '---\ntags:\n  - task\nproject: "[[Course site]]"\ntarget_date: "2026-12-15"\n---\n',
    "TaskChute/Task/Collect questions.md": '---\ntags:\n  - task\nproject: "[[Course site]]"\nparent_task: "[[Add the FAQ]]"\n---\n',
  })
  await openTaskChute(page)
  await page.locator(".taskchute-view-root .bot-button").click()
  await view(page).locator(".bot-view__none button").click()
  await page.locator(".bot-projects .suggestion-item", { hasText: "Course site" }).click()
  await page.locator(".bot-projects__footer button").click()
  await page.locator(".modal .form-button.create").click()
  await expect(view(page).locator('[data-job="patrol"]')).toBeVisible()
}

test("a Bot looks around by itself at its time, and is not let change anything", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[{ ask: "Write a file" }, reply("Here it is:\n```json\n" + JSON.stringify(FOUND) + "\n```")]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)

  // Its time came ten minutes ago, and Obsidian was open.
  await page.evaluate(async (id) => {
    const { store } = (window.app.plugins.plugins[id] as {
      bots: { store: { bots: { id: string; schedule: Record<string, unknown> }[]; setJob: (...args: unknown[]) => Promise<void> } }
    }).bots
    const at = new Date(Date.now() - 10 * 60_000)
    const pad = (value: number) => String(value).padStart(2, "0")
    await store.setJob(store.bots[0], "patrol", { on: true, days: [at.getDay()], times: [`${pad(at.getHours())}:${pad(at.getMinutes())}`] })
    ;(window.app as unknown as { saveLocalStorage: (key: string, value: unknown) => void }).saveLocalStorage("taskchute-plus.bot-handled.v1", { [`${store.bots[0].id}:patrol`]: at.getTime() - 60_000 })
    window.dispatchEvent(new Event("focus"))
  }, PLUGIN_ID)

  await expect(view(page).locator(".bot-card")).toHaveCount(1)
  await expect(view(page).locator(".bot-card")).toContainText("Shall we add the FAQ this week?")
  await expect(view(page).locator("[data-suggestion]")).toContainText("Collect three voices")
  await expect(view(page).locator(".bot-run")).toHaveCount(1)
  await expect(view(page).locator(".bot-run")).toContainText("Patrol · 7 things checked · waiting for you 1 · suggestions 1")
  expect(agent.answers()).toEqual(["reject"])
  const [message] = agent.messages()
  expect(message).toContain('P1 "Course site" status=in-progress')
  expect(message).toMatch(/\n {2}- T1 "Add the FAQ"[^\n]*\n {4}- T2 "Collect questions" state=todo/)
  const opened = agent.received().find(({ method }) => method === "session/new")
  expect(opened?.params).toMatchObject({ _meta: { claudeCode: { options: { tools: [], persistSession: false } } } })
  // Not in the vault, whose chats are listed.
  expect(String(opened?.params.cwd)).not.toContain(vaultDir)

  // The same is not asked twice.
  await view(page).locator('[data-job="patrol"] .bot-row__run').click()
  await expect(view(page).locator(".bot-run")).toHaveCount(2)
  await expect(view(page).locator(".bot-run").first()).toHaveClass(/is-done/)
  await expect(view(page).locator(".bot-card")).toHaveCount(1)
  await expect(view(page).locator("[data-suggestion]")).toHaveCount(1)

  await view(page).locator("[data-suggestion]").getByRole("button", { name: "Make it a task" }).click()
  await expect(view(page).locator("[data-suggestion]")).toHaveCount(0)
  await page.locator(".workspace-tab-header", { hasText: "TaskChute" }).first().click()
  await expect(page.locator(".taskchute-view-root")).toContainText("Collect three voices")
})

test("a run that failed says why, and is run again", async ({ obsidian, home }) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!, { turns: [[{ crash: "out of memory" }]] }).cli)
  await makeBot(page)
  const runs = view(page).locator(".bot-run")

  await view(page).locator('[data-job="patrol"] .bot-row__run').click()
  await expect(runs.first()).toHaveClass(/is-failed/)
  await expect(runs.first()).toContainText("Stopped halfway")

  writeFakeAgent(home!, { turns: [[reply('{"cards":[],"suggestions":[]}')]] })
  await runs.getByRole("button", { name: "Run again" }).click()
  await expect(runs.first()).toHaveClass(/is-done/)
  await expect(runs.getByRole("button", { name: "Run again" })).toHaveCount(0)
})
