import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// LEV-757: another app or device renames or deletes the note of an open card.
// The spec does that on the disk, past Obsidian, and every picture is of what
// a person sees then.

const ASKED = "登録した人は、なぜ講座まで来ないのか"
const RENAMED = "登録した人が、講座まで来ない理由"
const OTHER = "メールを、最後まで読んでいないのか"
const TYPED = "3日目のメールから、開く人が半分になっている"
const noteOf = (title: string) => `Issues/Issue - ${title}.md`

test.use({ language: "ja" })

async function openIssues(page: Page, width: number): Promise<void> {
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, { issueFeatureEnabled: true, issuesFolder: "Issues" })
    const { leftSplit, rightSplit } = window.app.workspace as unknown as Record<string, { collapse(): void }>
    leftSplit.collapse()
    rightSplit.collapse()
  }, PLUGIN_ID)
  await createNotes(page, {
    [noteOf(ASKED)]: "---\nissue_type: question\nnote_id: q1\n---\n",
    [noteOf(OTHER)]: "---\nissue_type: question\nnote_id: q2\n---\n",
  })
  await page.setViewportSize({ width, height: 900 })
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-issues`)
  await expect(page.locator(".issue-row")).toHaveCount(2)
}

const row = (page: Page, title: string) => page.locator(".issue-row", { hasText: title })
const background = (page: Page) => page.locator('.issue-card:not(.issue-gone) [data-field="background"]')

async function typeBackground(page: Page): Promise<void> {
  await row(page, ASKED).click()
  await background(page).click()
  await background(page).pressSequentially(TYPED)
}

test.describe("Keep what is typed when its note goes away elsewhere", () => {
  test("renamed on the disk: the text stays under the cursor and goes into the note under its new name", async ({
    obsidian,
  }, testInfo) => {
    const { page, vaultDir } = obsidian
    const at = (title: string) => path.join(vaultDir, noteOf(title))
    await openIssues(page, 1440)
    await typeBackground(page)
    const other = fs.readFileSync(at(OTHER), "utf8")

    fs.renameSync(at(ASKED), at(RENAMED))
    await expect(row(page, RENAMED)).toBeVisible()
    await expect(row(page, ASKED)).toHaveCount(0)
    await expect(background(page)).toBeFocused()
    await expect(background(page)).toHaveValue(TYPED)

    await background(page).blur()
    await expect.poll(() => fs.readFileSync(at(RENAMED), "utf8")).toContain(TYPED)
    await expect(page.locator('.issue-card [data-field="title"]')).toHaveValue(RENAMED)
    await expect(background(page)).toHaveValue(TYPED)
    await expect(page.locator(".issue-gone")).toHaveCount(0)
    expect(fs.existsSync(at(ASKED))).toBe(false)
    expect(fs.readFileSync(at(OTHER), "utf8")).toBe(other)
    await page.screenshot({ path: testInfo.outputPath("renamed-and-saved.png") })
  })

  test("deleted on the disk: the card says so, and the text is there to copy until it is thrown away", async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    const at = (title: string) => path.join(vaultDir, noteOf(title))
    await openIssues(page, 1440)
    await typeBackground(page)
    const other = fs.readFileSync(at(OTHER), "utf8")

    fs.rmSync(at(ASKED))
    await expect(page.locator(".issue-card__gone")).toHaveText("ノートがありません。書いた文は保存していません")
    await expect(background(page)).toBeFocused()
    await expect(background(page)).toHaveValue(TYPED)
    await page.screenshot({ path: testInfo.outputPath("gone-while-typing.png") })

    await background(page).blur()
    const gone = page.locator(".issue-gone")
    await expect(gone).toContainText("ノートがありません")
    await expect(gone).toContainText(ASKED)
    await expect(gone.locator('[data-field="background"]')).toHaveValue(TYPED)
    await page.screenshot({ path: testInfo.outputPath("gone.png") })

    await gone.locator(".issue-gone__copy").click()
    await expect(gone.locator(".issue-gone__copy")).toHaveAttribute("aria-label", "コピーしました")
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(TYPED)

    await row(page, OTHER).click()
    await expect(page.locator('.issue-card:not(.issue-gone) [data-field="title"]')).toHaveValue(OTHER)
    await expect(background(page)).toHaveValue("")
    await expect(gone.locator('[data-field="background"]')).toHaveValue(TYPED)
    await page.screenshot({ path: testInfo.outputPath("gone-above-another-card.png") })

    await gone.locator(".issue-gone__discard").click()
    await expect(gone).toHaveCount(0)
    await expect(page.locator('.issue-card [data-field="title"]')).toHaveValue(OTHER)
    expect(fs.existsSync(at(ASKED))).toBe(false)
    expect(fs.readFileSync(at(OTHER), "utf8")).toBe(other)
  })

  test("renamed on the disk in two steps, with another card opened between them: the text goes into the note all the same", async ({
    obsidian,
  }, testInfo) => {
    const { page, vaultDir } = obsidian
    const at = (title: string) => path.join(vaultDir, noteOf(title))
    await openIssues(page, 1440)
    await typeBackground(page)
    const [asked, other] = [ASKED, OTHER].map((title) => fs.readFileSync(at(title), "utf8"))

    fs.rmSync(at(ASKED))
    await expect(page.locator(".issue-card__gone")).toBeVisible()
    await row(page, OTHER).click()
    const gone = page.locator(".issue-gone")
    await expect(gone.locator('[data-field="background"]')).toHaveValue(TYPED)
    await expect(background(page)).toHaveValue("")

    fs.writeFileSync(at(RENAMED), asked)
    await expect.poll(() => fs.readFileSync(at(RENAMED), "utf8")).toContain(TYPED)
    await expect(gone).toHaveCount(0)
    await expect(page.locator(".issues-view__unsaved")).toHaveCount(0)
    expect(fs.readFileSync(at(OTHER), "utf8")).toBe(other)
    await row(page, RENAMED).click()
    await expect(background(page)).toHaveValue(TYPED)
    await page.screenshot({ path: testInfo.outputPath("came-back-and-saved.png") })
  })

  for (const width of [300, 400]) {
    test(`in a pane ${width}px wide the card of a deleted note fits, and goes back to the list`, async ({ obsidian }, testInfo) => {
      const { page, vaultDir } = obsidian
      await openIssues(page, width)
      await typeBackground(page)
      fs.rmSync(path.join(vaultDir, noteOf(ASKED)))
      await expect(page.locator(".issue-card__gone")).toBeVisible()
      await background(page).blur()
      const gone = page.locator(".issue-gone")
      await expect(gone.locator('[data-field="background"]')).toHaveValue(TYPED)
      const [content, seen] = await page.locator(".issues-view__card").evaluate((el) => [el.scrollWidth, el.clientWidth])
      expect(content).toBeLessThanOrEqual(seen)
      await page.screenshot({ path: testInfo.outputPath(`gone-${width}.png`) })

      await gone.locator(".issue-card__back").click()
      await expect(page.locator(".issues-view__list")).toBeVisible()
      await expect(gone).toBeHidden()
      const line = page.locator(".issues-view__unsaved")
      await expect(line).toContainText(`「${ASKED}」に、保存していない文があります`)
      await page.screenshot({ path: testInfo.outputPath(`unsaved-line-${width}.png`) })
      await line.getByRole("button", { name: "開く" }).click()
      await expect(gone.locator('[data-field="background"]')).toHaveValue(TYPED)
    })
  }

  for (const width of [1440, 300]) {
    test(`a note that cannot be read says so in its own card, ${width}px wide`, async ({ obsidian }, testInfo) => {
      const { page } = obsidian
      await openIssues(page, width)
      await row(page, OTHER).click()
      await expect(page.locator('.issue-card [data-field="title"]')).toHaveValue(OTHER)
      if (width === 300) await page.locator(".issue-card__back").click()
      // No file is one that Obsidian lists and cannot read on every system, so the read itself is made to fail.
      await page.evaluate((unread) => {
        const vault = window.app.vault as unknown as { read(file: { path: string }): Promise<string> }
        const read = vault.read.bind(vault)
        vault.read = (file) => (file.path === unread ? Promise.reject(new Error("EBUSY")) : read(file))
      }, noteOf(ASKED))

      await row(page, ASKED).click()
      const card = page.locator(".issue-card")
      await expect(card).toContainText("ノートを読めませんでした")
      await expect(card.locator('[data-field="title"]')).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath(`not-read-${width}.png`) })
      if (width === 300) {
        await page.locator(".issue-card__back").click()
        await expect(page.locator(".issues-view__list")).toBeVisible()
      }
    })
  }
})
