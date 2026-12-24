import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { botView } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })

const block = (kind: string, value: unknown): string => `\n\`\`\`taskchute-${kind}\n${JSON.stringify(value)}\n\`\`\``

test("a Bot is made in one window, asks for its role, and writes the answers down", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!, {
    turns: [
      [reply("How far may I go by myself?" + block("choices", ["Only suggest", "Do small things"]))],
      [
        reply(
          "I wrote it down." +
            block("note", { "AGENTS.md": { add: ["Only suggest, and leave the doing to the user."] }, skills: [{ name: "Weekly report", text: "1. Read the week.\n2. Write it." }] }) +
            "\nIs there something you do again and again?" +
            block("choices", ["Yes", "Not yet"]),
        ),
      ],
      [reply("I see.")],
    ],
  })
  await enableAiTasks(page, agent.cli)
  await page.setViewportSize({ width: 1440, height: 900 })
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await expect(botView(page).locator(".bot-view__title")).toHaveText("Command center")
  await botView(page).locator(".bot-view__none button").click()
  const modal = page.locator(".bot-create")
  await modal.getByLabel("Name").fill("Mail")
  await modal.getByLabel("Who it is").fill("You sort the mail.")
  await page.screenshot({ path: testInfo.outputPath("window.png") })
  // No project is needed.
  await modal.getByLabel("Who it is").press("Control+Enter")
  await expect(modal).toBeHidden()

  const chat = page.locator(".ai-chat")
  await expect(chat.locator('[data-kind="user"]')).toHaveText("Let’s settle your role")
  await expect(chat.locator(".ai-chat__reply")).toContainText("How far may I go by myself?")
  const told = JSON.stringify(agent.received().find(({ method }) => method === "session/prompt")?.params)
  expect(told).toContain("You sort the mail.")
  expect(told).toContain("taskchute-note")

  await chat.locator(".bot-choices").getByRole("button", { name: "Only suggest" }).click()
  const written = chat.locator(".bot-written")
  await expect(written).toContainText("Only suggest, and leave the doing to the user.")
  await expect(written.getByRole("button", { name: "Undo" })).toBeVisible()
  const room = path.join(vaultDir, "TaskChute/AI/Bots/Mail")
  const agents = () => fs.readFileSync(path.join(room, "AGENTS.md"), "utf8")
  expect(agents()).toBe("- Only suggest, and leave the doing to the user.\n")
  expect(fs.readdirSync(path.join(room, "skills"))).toEqual(["Weekly report.md"])
  await expect(botView(page).locator('textarea[data-note="AGENTS.md"]')).toHaveValue(/Only suggest/)
  await expect(botView(page).locator(".bot-memo__skill")).toHaveText("Weekly report")
  await page.screenshot({ path: testInfo.outputPath("chat.png") })

  await written.getByRole("button", { name: "Undo" }).click()
  await expect(written).toContainText("Taken back")
  await expect.poll(agents).toBe("")
  expect(fs.existsSync(path.join(room, "skills/Weekly report.md"))).toBe(false)
  await expect(botView(page).locator(".bot-memo__skill")).toHaveCount(0)
  await chat.locator("textarea").fill("Not like that")
  await chat.locator("textarea").press("Enter")
  await expect(chat.locator(".ai-chat__reply")).toHaveCount(3)
  const last = agent.received().filter(({ method }) => method === "session/prompt")
  expect(JSON.stringify(last[last.length - 1].params)).toContain("The user took back")
  expect(agents()).toBe("")

  await botView(page).locator('.bot-view__tabs [data-tab="home"]').click()
  await expect(botView(page).locator("[data-job]")).toHaveCount(2)
})
