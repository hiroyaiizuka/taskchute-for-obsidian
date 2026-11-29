import fs from "node:fs"
import path from "node:path"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"
import { hasBasesKanban, obsidianAppVersion } from "../../obsidian/version"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// LEV-419: with "Projects" shown as a Bases kanban the cards are Obsidian's
// and carry no pencil, so a project's AI instructions are written from its
// note: the note's "…" menu or the command palette. Record with
// TASKCHUTE_E2E_OBSIDIAN_VERSION=1.14.4 (Bases has the kanban from 1.14).

const PROJECTS = "Projects"
const PROJECT = "講座サイト"
const projectPath = `${PROJECTS}/${PROJECT}.md`
const notePath = `${PROJECTS}/${PROJECT} の指示.md`
const INSTRUCTIONS = "です・ます調で書く。ファイルを消す前に必ず確認する。"

test("project-instructions-bases", async ({ obsidian, recorder }) => {
  const { page, vaultDir } = obsidian
  test.skip(!hasBasesKanban(await obsidianAppVersion(page)), "needs Obsidian 1.14+ (TASKCHUTE_E2E_OBSIDIAN_VERSION=1.14.4)")

  await page.evaluate(
    ([id, folder]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = folder
      plugin.settings.projectBoardView = "bases"
    },
    [PLUGIN_ID, PROJECTS] as const,
  )
  await createNotes(page, {
    [projectPath]: ["---", "status: in-progress", "---", ""].join("\n"),
    [`${PROJECTS}/引っ越し.md`]: ["---", "status: todo", "---", ""].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)

  const view = page.locator(".taskchute-view-root:visible")
  const card = page.locator(".bases-kanban-card", { hasText: PROJECT })
  const modal = page.locator(".modal.project-edit-modal")
  const input = modal.locator(".project-instructions-input")
  const activeLeaf = page.locator(".workspace-leaf.mod-active")

  await recorder.start("Bases カンバンでも、プロジェクトの AI への指示を書ける", {
    sub: "Obsidian 1.14.4。プロジェクトの表示は「Bases カンバン」にしてある",
    say: "Bases カンバンを使っていても、プロジェクトの AI への指示を書けるようにしました。プロジェクトの表示は、Bases カンバンにしてあります。",
  })

  await recorder.chapter("① メニューの「プロジェクト」を開く", {
    sub: "Bases のカードは Obsidian が描くので、鉛筆はない",
  })
  await recorder.click(view.locator(".drawer-toggle"))
  await recorder.click(view.locator('.navigation-nav-item[data-section="projects"]'))
  await expect(card).toBeVisible()
  await expect(card.locator(".project-board-card__instructions")).toHaveCount(0)
  await recorder.hover(card)

  await recorder.chapter("② カード「講座サイト」を押す", { sub: "プロジェクトのノートが開く" })
  await recorder.click(card)
  await expect(activeLeaf.locator(".inline-title")).toHaveText(PROJECT)

  await recorder.chapter("③ ノートの「…」メニューを開く", {
    sub: "「プロジェクトの AI への指示を編集」がある",
  })
  await recorder.click(activeLeaf.locator(".view-action:has(svg.lucide-more-vertical)"))
  const menuItem = page.locator(".menu .menu-item", { hasText: "プロジェクトの AI への指示を編集" })
  await expect(menuItem).toBeVisible()
  await recorder.hover(menuItem)

  await recorder.chapter("④ 押すと、ボードの鉛筆と同じ入力欄が開く", { sub: "「講座サイト」を編集" })
  await recorder.click(menuItem)
  await expect(modal.locator(".modal-title")).toHaveText(`「${PROJECT}」を編集`)
  await expect(input).toBeFocused()

  await recorder.chapter("⑤ 指示を書いて保存する", {
    sub: "隣に指示ノートができ、ノートのプロパティに ai_instructions のリンクが入る",
  })
  await input.pressSequentially(INSTRUCTIONS, { delay: 40 })
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
  await expect.poll(() => fs.existsSync(path.join(vaultDir, notePath))).toBe(true)
  expect(fs.readFileSync(path.join(vaultDir, notePath), "utf8")).toContain(INSTRUCTIONS)
  await expect(activeLeaf.locator(".metadata-container")).toContainText(`${PROJECT} の指示`)
  await recorder.hover(activeLeaf.locator(".metadata-property[data-property-key='ai_instructions']"))

  await recorder.chapter("⑥ コマンドパレットからも開ける", {
    sub: "「プロジェクトの AI への指示を編集」。書いた指示が入っている",
  })
  await page.keyboard.press("Control+P")
  const prompt = page.locator(".prompt-input")
  await expect(prompt).toBeFocused()
  await prompt.pressSequentially("AI への指示", { delay: 60 })
  const suggestion = page.locator(".suggestion-item", { hasText: "プロジェクトの AI への指示を編集" })
  await expect(suggestion).toBeVisible()
  await recorder.click(suggestion)
  await expect(input).toHaveValue(INSTRUCTIONS)
  await recorder.pause(1500)
  await recorder.click(modal.getByRole("button", { name: "キャンセル" }))
  await expect(modal).toHaveCount(0)
})
