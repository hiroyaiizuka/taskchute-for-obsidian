import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot, runNow } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })

const SCHEDULES = "TaskChute/AI/Bots/Course site/schedules"
const section = (page: Page) => botView(page).locator('[data-section="schedule"]')

test("a schedule is added, edited, turned off and deleted, each a note of its own", async ({ obsidian, home }) => {
  const { page, vaultDir } = obsidian
  const notes = () => fs.readdirSync(path.join(vaultDir, SCHEDULES)).sort()
  const text = (name: string) => fs.readFileSync(path.join(vaultDir, SCHEDULES, name), "utf8")
  await enableAiTasks(page, writeFakeAgent(home!).cli)
  await makeBot(page)
  await expect(section(page).locator(".bot-row")).toHaveCount(2)
  expect(notes()).toEqual(["Nightly memory tidy-up.md", "Patrol.md"])

  await section(page).getByRole("button", { name: "Add a schedule" }).click()
  const modal = page.locator(".bot-job-modal")
  await modal.getByLabel("Name").fill("Friday report")
  await modal.getByRole("button", { name: "Save" }).click()
  await expect(modal.getByRole("alert")).toHaveText("Enter what to do.")
  await modal.getByLabel("What to do").fill("Write what was done this week.")
  for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday"]) await modal.getByRole("button", { name: day }).click()
  await modal.locator('input[type="time"]').fill("17:00")
  await modal.getByRole("button", { name: "Add a time" }).click()
  await modal.locator('input[type="time"]').last().fill("18:30")
  await modal.getByRole("button", { name: "Save" }).click()
  const row = section(page).locator(".bot-row", { hasText: "Friday report" })
  await expect(row).toContainText("Friday 17:00, 18:30")
  expect(text("Friday report.md")).toContain("Write what was done this week.")

  await row.hover()
  await expect(row.getByRole("button", { name: "More" })).toHaveCSS("opacity", "1")
  await row.getByRole("button", { name: "More" }).click()
  await page.locator(".menu-item", { hasText: "Edit" }).click()
  await modal.getByLabel("Name").fill("Patrol")
  await modal.getByRole("button", { name: "Save" }).click()
  await expect(modal.getByRole("alert")).toContainText("already")
  await modal.getByLabel("Name").fill("Weekly report")
  await modal.getByRole("button", { name: "Remove this time" }).last().click()
  await modal.getByRole("button", { name: "Save" }).click()
  const renamed = section(page).locator(".bot-row", { hasText: "Weekly report" })
  await expect(renamed).toContainText("Friday 17:00")
  await renamed.getByRole("button", { name: "More" }).click()
  await page.locator(".menu-item", { hasText: "Pause" }).click()
  await expect(renamed).toContainText("Off")
  expect(text("Weekly report.md")).toContain("enabled: false")
  await renamed.getByRole("button", { name: "More" }).click()
  await page.locator(".menu-item", { hasText: "Resume" }).click()
  await expect(renamed).not.toContainText("Off")
  expect(text("Weekly report.md")).toContain("enabled: true")

  // One of the first three can go too.
  await section(page).locator('[data-job="patrol"]').getByRole("button", { name: "More" }).click()
  await page.locator(".menu-item", { hasText: "Delete" }).click()
  await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "Delete" }).click()
  await expect(section(page).locator(".bot-row")).toHaveCount(2)
  expect(notes()).toEqual(["Nightly memory tidy-up.md", "Weekly report.md"])
})

test("a text a Bot was asked for is read from its run, and a folded part stays folded", async ({ obsidian, home }) => {
  const { page } = obsidian
  const agent = writeFakeAgent(home!, { turns: [[reply(JSON.stringify({ cards: [], suggestions: [], report: "# This week\n\nTwo things were done." }))]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await runNow(page)
  const run = botView(page).locator(".bot-run")
  await expect(run).toHaveClass(/is-done/)
  expect(agent.messages()[0]).toContain("<job>\nLook over the state of the goals and projects")

  const suggestions = botView(page).locator('[data-section="suggestions"]')
  await suggestions.getByRole("button", { name: "Suggestions" }).click()
  await expect(suggestions.locator(".bot-section__body")).toBeHidden()
  await botView(page).locator('[data-tab="memo"]').click()
  await botView(page).locator('[data-tab="home"]').click()
  await expect(suggestions.locator(".bot-section__body")).toBeHidden()

  await botView(page).locator('[data-section="runs"] .bot-section__fold').click()
  await run.getByRole("button", { name: "Read" }).click()
  await expect(page.locator(".workspace-leaf.mod-active")).toContainText("Two things were done.")

  // Also once something else has run since.
  await page.locator(".workspace-tab-header", { hasText: "Command center" }).first().click()
  await botView(page).locator('[data-job="patrol"]').getByRole("button", { name: "More" }).click()
  await page.locator(".menu-item", { hasText: "Read the last result" }).click()
  await expect(page.locator(".workspace-leaf.mod-active")).toContainText("Two things were done.")
})
