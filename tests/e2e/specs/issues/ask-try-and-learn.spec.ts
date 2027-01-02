import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// LEV-757: the issue screen (☰ → ❓ Issues). An issue is what a person wants
// to find out, a hypothesis under it is what they will try. Off by default.

const ISSUE = "Issues/Issue - Why do people stop in the first week.md"
const FIRST = "Issues/Hypothesis - A shorter form keeps them.md"
const SECOND = "Issues/Hypothesis - A mail on day two brings them back.md"

async function turnIssuesOn(page: Page): Promise<void> {
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, { issueFeatureEnabled: true, issuesFolder: "Issues" })
  }, PLUGIN_ID)
}

/** Wide enough for the list and the card side by side: a new window is not, with the file list open. */
async function makeRoomForBoth(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
}

async function openIssues(page: Page): Promise<void> {
  await openTaskChute(page)
  const today = page.locator(".taskchute-view-root")
  await today.locator(".drawer-toggle").click()
  await today.locator('.navigation-nav-item[data-section="issues"]').click()
  await expect(page.locator(".issues-view h2")).toHaveText("Issues")
  await expect(page.locator(".issues-view h2")).toBeVisible()
}

async function createIssue(page: Page, title: string): Promise<void> {
  await page.locator(".issues-view").getByRole("button", { name: "Create issue" }).click()
  await page.locator(".modal input").first().fill(title)
  await page.locator(".modal").getByRole("button", { name: "Create", exact: true }).click()
  await expect(page.locator('.issue-card [data-field="title"]')).toHaveValue(title)
}

test.describe("Ask, try and write down what was learned", () => {
  test("with issues turned off there is no place for them in the menu", async ({ obsidian }) => {
    const { page } = obsidian
    await openTaskChute(page)
    const today = page.locator(".taskchute-view-root")
    await today.locator(".drawer-toggle").click()
    await expect(today.locator('.navigation-nav-item[data-section="projects"]')).toBeVisible()
    await expect(today.locator('.navigation-nav-item[data-section="issues"]')).toHaveCount(0)
  })

  test("an issue, two hypotheses, a state and a learning are in the notes, and there again when the screen is reopened", async ({
    obsidian,
  }) => {
    const { page, vaultDir } = obsidian
    const read = (note: string) => fs.readFileSync(path.join(vaultDir, note), "utf8")
    await makeRoomForBoth(page)
    await turnIssuesOn(page)
    await openIssues(page)
    await createIssue(page, "Why do people stop in the first week")

    const issue = page.locator(".issue-row--question")
    await issue.hover()
    await issue.locator(".goal-tree__add-child").click()
    await page.locator(".menu .menu-item", { hasText: "Add a hypothesis" }).click()
    const input = page.locator(".issue-add__input")
    for (const title of ["A shorter form keeps them", "A mail on day two brings them back"]) {
      await expect(input).toBeFocused()
      await input.pressSequentially(title)
      await input.press("Enter")
      await expect(page.locator(".issue-row--hypothesis", { hasText: title })).toBeVisible()
      await expect(input).toHaveValue("")
    }
    await input.press("Escape")
    await expect(input).toHaveCount(0)
    const mark = /^note_id: (\S+)$/m.exec(read(ISSUE))?.[1]
    expect(mark).toBeTruthy()
    for (const note of [FIRST, SECOND]) expect(read(note)).toContain(`parent_issue_id: ${mark}`)

    await page.locator(".issue-row", { hasText: "A shorter form" }).click()
    const card = page.locator(".issue-card")
    await expect(card.locator('[data-field="learning"]')).toHaveCount(0)
    await card.locator('[data-status="testing"]').click()
    await card.locator('[data-field="result"]').fill("12")
    await card.locator('[data-field="learning"]').fill("Three fields are enough")
    await card.locator('[data-field="learning"]').blur()
    await expect.poll(() => read(FIRST)).toContain("Three fields are enough")
    expect(read(FIRST)).toMatch(/^status: testing$/m)
    expect(read(FIRST)).toMatch(/^result: 12$/m)

    await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-issues"))
    await expect(page.locator(".issues-view")).toHaveCount(0)
    await openIssues(page)
    await expect(page.locator(".issue-row", { hasText: "A shorter form" }).locator(".issue-status")).toHaveText("Running")
    await page.locator(".issue-row", { hasText: "A shorter form" }).click()
    await expect(card.locator('[data-field="learning"]')).toHaveValue("Three fields are enough")
  })

  test("a hypothesis dragged onto another issue goes under it, and a deleted one comes back with Undo", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const note = path.join(vaultDir, FIRST)
    await makeRoomForBoth(page)
    await turnIssuesOn(page)
    await openIssues(page)
    await createIssue(page, "Why do people stop in the first week")
    const first = page.locator(".issue-row--question", { hasText: "first week" })
    await first.hover()
    await first.locator(".goal-tree__add-child").click()
    await page.locator(".menu .menu-item", { hasText: "Add a hypothesis" }).click()
    await page.locator(".issue-add__input").pressSequentially("A shorter form keeps them")
    await page.locator(".issue-add__input").press("Enter")
    const row = page.locator(".issue-row--hypothesis", { hasText: "A shorter form" })
    await expect(row).toBeVisible()
    await page.locator(".issue-add__input").press("Escape")
    await createIssue(page, "Who comes back on their own")

    const other = page.locator(".issue-row--question", { hasText: "Who comes back" })
    const [from, to] = [await row.boundingBox(), await other.boundingBox()]
    if (!from || !to) throw new Error("The rows are not on the screen")
    await page.mouse.move(from.x + 80, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + 90, to.y + to.height / 2 - 4, { steps: 8 })
    await page.mouse.move(to.x + 90, to.y + to.height / 2, { steps: 2 })
    await page.mouse.up()
    await expect.poll(() => fs.readFileSync(note, "utf8")).toContain("Who comes back on their own")

    const before = fs.readFileSync(note, "utf8")
    await row.click({ button: "right" })
    await page.locator(".menu .menu-item", { hasText: "Delete" }).click()
    await page.locator(".modal").getByRole("button", { name: "Delete" }).click()
    await expect.poll(() => fs.existsSync(note)).toBe(false)
    await expect(row).toHaveCount(0)
    await page.locator(".taskchute-undo-notice button").click()
    await expect(row).toBeVisible()
    expect(fs.readFileSync(note, "utf8")).toBe(before)
  })

  test("opened while today's list still loads, the issue screen stays in front", async ({ obsidian }) => {
    const { page } = obsidian
    await turnIssuesOn(page)
    await page.evaluate(async (id) => {
      const { commands, workspace } = window.app as unknown as {
        commands: { executeCommandById(id: string): boolean }
        workspace: { getLeavesOfType(type: string): unknown[] }
      }
      commands.executeCommandById(`${id}:open-taskchute-view`)
      while (!workspace.getLeavesOfType("taskchute-view").length) await new Promise((next) => window.setTimeout(next, 0))
      commands.executeCommandById(`${id}:open-issues`)
    }, PLUGIN_ID)
    // Reading the rows of this small vault takes less: what would come to the front has come.
    await expect(page.locator(".taskchute-view-root")).toBeAttached()
    await page.waitForTimeout(3_000)
    await expect(page.locator(".issues-view h2")).toBeVisible()
    await expect(page.locator(".taskchute-view-root")).toBeHidden()
  })

  test.describe("in Japanese", () => {
    test.use({ language: "ja" })

    test("in a pane as narrow as it gets nothing sticks out, and what is under a title starts where it does", async ({ obsidian }) => {
      const { page } = obsidian
      await turnIssuesOn(page)
      const note = (type: string, ...lines: string[]) => ["---", `issue_type: ${type}`, ...lines, "---", ""].join("\n")
      const under = (title: string, id: string) => [`parent_issue: "[[Issue - ${title}]]"`, `parent_issue_id: ${id}`]
      const mails = under("メールを、最後まで読んでいないのか", "q2")
      await createNotes(page, {
        "Projects/Project - 机のメール講座のお知らせ.md": "---\nstatus: in-progress\n---\n",
        "Issues/Issue - 登録した人は、なぜ講座まで来ないのか.md": note("question", "note_id: q1", 'project: "[[Project - 机のメール講座のお知らせ]]"'),
        "Issues/Issue - メールを、最後まで読んでいないのか.md": note("question", "note_id: q2", ...under("登録した人は、なぜ講座まで来ないのか", "q1")),
        "Issues/Hypothesis - 件名に相手の悩みを入れると、開く人が増える.md": note("hypothesis", ...mails, "status: won"),
        "Issues/Hypothesis - 毎日送ると、読む人が増える.md": note("hypothesis", ...mails, "status: lost"),
        "Issues/Hypothesis - ほかの人の机の写真を入れると、返信が増える.md": note("hypothesis", ...mails, "status: testing", "aim: 返信 20通", "result: 12"),
      })
      await page.evaluate(() => {
        const { leftSplit, rightSplit } = window.app.workspace as unknown as Record<string, { collapse(): void }>
        leftSplit.collapse()
        rightSplit.collapse()
      })
      await page.setViewportSize({ width: 300, height: 800 })
      await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-issues`)
      await expect(page.locator(".issue-row")).toHaveCount(5)

      await page.locator(".issues-view .goal-tree-filter__button").click()
      const panel = page.locator(".issue-filter__panel")
      await expect(panel.locator(".issue-filter__trash")).toBeVisible()
      await panel.locator('[data-value="values"]').click()
      await expect(panel.locator('[data-value="values"]')).toHaveAttribute("aria-pressed", "true")
      const room = await panel.evaluate((el) => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight))
      for (const right of await panel.locator("button").evaluateAll((all) => all.map((el) => el.getBoundingClientRect().right))) {
        expect(right).toBeLessThanOrEqual(room + 1)
      }
      await page.keyboard.press("Escape")

      const list = page.locator(".issues-view__list")
      const [content, seen] = await list.evaluate((el) => [el.scrollWidth, el.clientWidth])
      expect(content).toBeLessThanOrEqual(seen)
      // For each line under a title: how far its first word is from where the title starts.
      const offsets = await page.locator(".issue-row").evaluateAll((rows) =>
        rows.flatMap((row) => {
          const title = row.querySelector(".issue-row__name")!.getBoundingClientRect().left
          const facts = Array.from<Element>(row.querySelectorAll(".issue-row__facts > *")).map((fact) => fact.getBoundingClientRect())
          // The first one, and each that is not to the right of the one before it.
          return facts.filter(({ left }, i) => i === 0 || left < facts[i - 1].right).map(({ left }) => left - title)
        }),
      )
      expect(offsets.length).toBeGreaterThanOrEqual(5)
      for (const offset of offsets) expect(Math.abs(offset)).toBeLessThanOrEqual(1)
    })
  })

  test("the list and the card take turns on a phone, and the list keeps its place", async ({ obsidian }) => {
    const { page } = obsidian
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true))
    await page.waitForFunction(() => document.body.classList.contains("is-mobile"))
    await page.waitForFunction(
      (id) => !!(window.app?.plugins?.plugins[id] as { settings?: unknown } | undefined)?.settings,
      PLUGIN_ID,
    )
    await turnIssuesOn(page)
    const notes: Record<string, string> = {}
    for (let i = 1; i <= 30; i++) notes[`Issues/Issue - Number ${i}.md`] = `---\nissue_type: question\norder: ${i}\n---\n`
    await createNotes(page, notes)
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-issues`)
    const list = page.locator(".issues-view__list")
    const row = page.locator(".issue-row", { hasText: "Number 25" })
    await row.scrollIntoViewIfNeeded()
    const before = await list.evaluate((el) => el.scrollTop)
    expect(before).toBeGreaterThan(0)
    await row.click()
    await expect(page.locator('.issue-card [data-field="title"]')).toHaveValue("Number 25")
    await expect(list).toBeHidden()
    await page.locator(".issue-card__back").click()
    await expect(page.locator(".issue-card")).toBeHidden()
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(before)
  })
})
