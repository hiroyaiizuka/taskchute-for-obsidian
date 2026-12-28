import fs from "node:fs"
import path from "node:path"
import { parse } from "yaml"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot, runNow } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ isolatedHome: true })

test.describe("Reply to a question on its card", () => {
  test("the bot replies on the card and the conversation reopens from Done in the drawer", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const question = "Shall we add the FAQ this week, before we publish the course page?"
    const cards = [
      { target: "T1", question, reason: "The course page is almost ready.", options: ["This week", "Next week"] },
      { target: "T2", question: "Collect more questions?", reason: "Two readers wrote in.", options: ["Yes", "No"] },
    ]
    const agent = writeFakeAgent(home!, { turns: [[reply(JSON.stringify({ cards, suggestions: [] }))]] })
    await enableAiTasks(page, agent.cli)
    await makeBot(page)
    await runNow(page)
    const side = botView(page).locator(".bot-view__side")
    const rows = side.locator(".tc-bot-item-row")
    await expect(rows).toHaveCount(2)
    const row = rows.filter({ hasText: question })
    const title = row.locator(".tc-bot-item-row__title")
    await expect(title).toHaveCSS("text-overflow", "ellipsis")
    await expect(title).toHaveCSS("white-space", "nowrap")
    expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    await expect(row.locator(".tc-bot-item-row__time")).toBeVisible()
    const itemId = await row.getAttribute("data-item")
    await row.click()
    const card = side.locator(".tc-bot-item-card")
    await expect(card).toContainText(cards[0].reason)
    await expect(rows).toHaveCount(0)
    const input = card.locator("textarea")
    const answer = "Friday after lunch"
    await input.fill(answer)
    await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 4))
    await page.evaluate((id) => {
      const plugin = window.app.plugins.plugins[id] as { bots: { store: { tell(): void } } }
      plugin.bots.store.tell()
    }, PLUGIN_ID)
    await expect(input).toBeFocused()
    await expect(input).toHaveValue(answer)
    expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(4)

    const respond = (text: string) => writeFakeAgent(home!, {
      turns: [[{ waitMs: 800 }, reply(JSON.stringify({ answers: [{ item: "A1", reply: text, date: null }] }))]],
    })
    const first = respond("Friday it is.")
    await card.getByRole("button", { name: "Send", exact: true }).click()
    await expect(card.locator(".tc-bot-item-card__waiting")).toBeVisible()
    await expect(card).toContainText("Friday it is.")
    expect(JSON.stringify(first.received())).toContain(`answered: ${answer}`)
    await expect(input).toHaveValue("")
    await card.locator(".tc-bot-item-card__back").click()
    await expect(side.locator('[data-section="done"]')).toContainText(question)

    await page.setViewportSize({ width: 800, height: 768 })
    await expect(side).toBeHidden()
    await botView(page).getByRole("button", { name: "Open the right column" }).click()
    await row.click()
    await expect(card).toContainText("Friday it is.")
    const second = respond("Next week it is.")
    await card.getByRole("button", { name: "Next week" }).click()
    await expect(card).toContainText("Next week it is.")
    expect(JSON.stringify(second.received())).toContain("answered: Next week")
    const note = fs.readFileSync(path.join(vaultDir, "TaskChute/AI/Items", `${itemId}.md`), "utf8")
    expect(parse(note.split(/^---\r?$/m)[1])).toMatchObject({
      status: "done",
      exchanges: [{ answer, reply: "Friday it is." }, { answer: "Next week", reply: "Next week it is." }],
    })
    await input.focus()
    await page.keyboard.press("Escape")
    await expect(row).toBeVisible()
    await expect(row).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(side).toBeHidden()

    await botView(page).getByRole("button", { name: "Open the right column" }).click()
    const fold = side.locator('[data-section="done"] .bot-section__fold')
    await fold.click()
    await expect(fold).toHaveAttribute("aria-expanded", "false")
    await rows.filter({ hasText: cards[1].question }).click()
    respond("One request received.")
    await card.getByRole("button", { name: "Yes", exact: true }).dblclick()
    await expect(card).toContainText("One request received.")
    await expect(card.locator(".tc-bot-item-card__turn.is-user")).toHaveCount(1)
    await input.focus()
    await page.keyboard.press("Escape")
    await expect(fold).toBeVisible()
    await expect(fold).toHaveAttribute("aria-expanded", "false")
    await expect(side.locator(".bot-view__content")).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(side).toBeHidden()
  })
})
