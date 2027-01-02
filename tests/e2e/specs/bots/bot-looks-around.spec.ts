import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, showBoard } from "../../helpers/aiTask"
import { botView as view, makeBot, makePatrolDue, runNotes, runNow } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })

const FOUND = {
  cards: [
    { target: "T1", question: "Shall we add the FAQ this week?", reason: "Untouched since 12/15.", options: ["This week", "Next week"] },
    { target: "P9", question: "About something there is not?", reason: "", options: ["Yes", "No"] },
  ],
  suggestions: [{ title: "Collect three voices", reason: "The page has none.", project: "P1" }],
}

test("a Bot looks around by itself at its time, and is not let change anything", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[{ ask: "Write a file" }, reply("Here it is:\n```json\n" + JSON.stringify(FOUND) + "\n```")]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)

  await page.evaluate(async (id) => {
    const { store } = (window.app.plugins.plugins[id] as {
      bots: { store: { bots: unknown[]; addRun(bot: unknown, run: unknown): Promise<string> } }
    }).bots
    for (let i = 0; i < 10; i++) await store.addRun(store.bots[0], { kind: "patrol", status: "done", skipped: null })
  }, PLUGIN_ID)
  expect(runNotes(vaultDir)).toBe(10)
  await expect(view(page)).not.toContainText("Runs today")
  await makePatrolDue(page)

  await expect(view(page).locator(".tc-bot-item-row")).toHaveCount(1)
  await expect(view(page).locator(".tc-bot-item-row")).toContainText("Shall we add the FAQ this week?")
  await view(page).locator(".tc-bot-item-row").click()
  await expect(view(page).locator(".tc-bot-item-card")).toContainText("Untouched since 12/15.")
  await view(page).locator(".tc-bot-item-card__back").click()
  await expect(view(page).locator("[data-suggestion]")).toContainText("Collect three voices")
  await expect(view(page).locator(".bot-run")).toHaveCount(1)
  await expect(view(page).locator(".bot-run")).toContainText("Patrol · waiting for you 1 · suggestions 1")
  expect(agent.answers()).toEqual(["reject"])
  const [message] = agent.messages()
  expect(message).toContain('P1 "Course site" status=in-progress')
  expect(message).toMatch(/\n {2}- T1 "Add the FAQ"[^\n]*\n {4}- T2 "Collect questions" state=/)
  const opened = agent.received().find(({ method }) => method === "session/new")
  expect(opened?.params).toMatchObject({ _meta: { claudeCode: { options: { tools: [], persistSession: false } } } })
  // Not in the vault, whose chats are listed.
  expect(String(opened?.params.cwd)).not.toContain(vaultDir)

  // The same is not asked twice.
  await runNow(page)
  await expect.poll(() => runNotes(vaultDir)).toBe(12)
  await expect(view(page).locator(".bot-run")).toHaveCount(1)
  await expect(view(page).locator(".bot-run").first()).toHaveClass(/is-done/)
  await expect(view(page).locator(".tc-bot-item-row")).toHaveCount(1)
  await expect(view(page).locator("[data-suggestion]")).toHaveCount(1)

  const suggestion = view(page).locator("[data-suggestion]")
  const summary = suggestion.getByRole("button", { name: "Collect three voices" })
  await expect(summary).toHaveAttribute("aria-expanded", "false")
  await summary.press("Enter")
  await expect(summary).toHaveAttribute("aria-expanded", "true")
  await expect(suggestion.getByText("The page has none.")).toBeVisible()
  await suggestion.getByRole("button", { name: "Make it a task" }).click()
  await expect(view(page).locator("[data-suggestion]")).toHaveCount(0)
  await page.locator(".workspace-tab-header", { hasText: "TaskChute" }).first().click()
  await showBoard(page, "human")
  await expect(page.locator(".taskchute-view-root")).toContainText("Collect three voices")
})

test("a run that failed says why, and is run again", async ({ obsidian, home }) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeAgent(home!, { turns: [[{ crash: "out of memory" }]] }).cli)
  await makeBot(page)
  const runs = view(page).locator(".bot-run")

  await runNow(page)
  await expect(runs.first()).toHaveClass(/is-failed/)
  const heading = view(page).locator('[data-section="runs"] .bot-section__fold')
  await expect(heading.getByRole("img", { name: "Failed" })).toBeVisible()
  await heading.click()
  await expect(runs.first()).toContainText("Stopped halfway")

  writeFakeAgent(home!, { turns: [[reply('{"cards":[],"suggestions":[]}')]] })
  await runs.getByRole("button", { name: "Run again" }).click()
  await expect(runs.first()).toHaveClass(/is-done/)
  await expect(heading.getByRole("img", { name: "Failed" })).toHaveCount(0)
  await expect(runs.getByRole("button", { name: "Run again" })).toHaveCount(0)
})
