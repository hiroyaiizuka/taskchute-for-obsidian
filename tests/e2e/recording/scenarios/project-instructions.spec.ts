import type { Page } from "@playwright/test"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes, waitForTerminalOutput, writeSwitchableFakeClaude } from "../helpers"

// LEV-419: write a project's AI instructions in the project board, and every
// AI task of that project gets them first. Follows the issue's acceptance
// list: the field, the AGENTS.md in the project's AI room, the AI task settings, the prompt.

const PROJECTS = "Projects"
const PROJECT = "講座サイト"
const RENAMED = "冬の講座サイト"
const projectPath = `${PROJECTS}/${PROJECT}.md`
// Saved in the project's AI room (2026-12-02).
const notePath = `TaskChute/AI/Projects/${PROJECT}/AGENTS.md`
const taskPath = `${TASK_FOLDER}/申込ページを書く.md`
const INSTRUCTIONS = "です・ます調で書く。ファイルを消す前に必ず確認する。"

function localDateKey(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

async function frontmatterOf(page: Page, path: string): Promise<Record<string, unknown> | undefined> {
  return page.evaluate((p) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
    }
    return app.metadataCache.getCache(p)?.frontmatter
  }, path)
}

test("project-instructions", async ({ obsidian, recorder }, testInfo) => {
  const { page } = obsidian
  const fake = writeSwitchableFakeClaude(testInfo.outputPath("bin"))
  await enableAiTasks(page, fake.file, "terminal")
  await page.evaluate(
    ([id, folder]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = folder
      plugin.settings.projectBoardView = "board"
      // Links follow a rename without Obsidian's "Update links?" question.
      ;(window.app.vault as unknown as { setConfig(key: string, value: unknown): void }).setConfig("alwaysUpdateLinks", true)
    },
    [PLUGIN_ID, PROJECTS] as const,
  )
  await createNotes(page, {
    [projectPath]: ["---", "status: in-progress", "---", ""].join("\n"),
    [taskPath]: [
      "---",
      "tags:",
      "  - task",
      `target_date: "${localDateKey()}"`,
      `project: "[[${PROJECT}]]"`,
      "ai_task: true",
      "ai_task_host: claude",
      "---",
      "",
      "## Prompt",
      "",
      "講座の申込ページの文章を書いてください。",
      "",
    ].join("\n"),
  })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { leftSplit?: { collapse?: () => void } }
    workspace.leftSplit?.collapse?.()
  })
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  const card = page.locator(".project-board-card", { hasText: PROJECT })
  await expect(card).toBeVisible()

  await recorder.start("プロジェクト「講座サイト」に、AI への指示を書く", {
    sub: "AI タスク「申込ページを書く」は、このプロジェクトのタスク。AI は偽の CLI",
    say: "プロジェクト「講座サイト」に、AI への指示を書きます。AI タスク「申込ページを書く」は、このプロジェクトのタスクです。",
  })

  await recorder.chapter("① プロジェクトのカードの鉛筆を押す", { sub: "「AI への指示」の入力欄が開く" })
  await recorder.click(card.locator(".project-board-card__instructions"))
  const modal = page.locator(".modal.project-edit-modal")
  await expect(modal).toBeVisible()
  const input = modal.locator(".project-instructions-input")
  await expect(input).toBeFocused()

  await recorder.chapter("② 毎回守ってほしいルールを書く", { sub: "書いたものは、プロジェクトの AI の部屋の AGENTS.md に保存される" })
  await input.pressSequentially(INSTRUCTIONS, { delay: 40 })
  await expect(input).toHaveValue(INSTRUCTIONS)

  await recorder.chapter("③ 保存する", { sub: "カードの印が変わり、AI の部屋に AGENTS.md ができる" })
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
  await expect(card.locator(".project-board-card__instructions.has-instructions")).toBeVisible()
  await expect(page.locator(".project-board-card")).toHaveCount(1)
  await expect.poll(async () => (await frontmatterOf(page, projectPath))?.["ai_instructions"]).toBe(`[[${notePath.replace(/\.md$/, "")}]]`)
  await recorder.hover(card.locator(".project-board-card__instructions"))
  await recorder.pause(800)
  await recorder.caption("③ 保存する", {
    sub: "TaskChute/AI/Projects/講座サイト/AGENTS.md を開くと、書いた中身が入っている",
    say: "AI の部屋の AGENTS.md を開くと、書いた中身が入っています。",
  })
  await page.evaluate(async (p) => {
    const workspace = window.app.workspace as unknown as {
      openLinkText(link: string, source: string, newLeaf: string): Promise<void>
    }
    await workspace.openLinkText(p, "", "split")
  }, notePath)
  await expect(page.locator(".workspace-leaf.mod-active .view-header-title")).toContainText("AGENTS")
  await recorder.pause(2500)

  await recorder.chapter("④ 同じ鉛筆で、名前も変えられる", {
    sub: "「冬の講座サイト」にすると、カード・タスクのリンク・AI への指示がついてくる",
  })
  await recorder.click(card.locator(".project-board-card__instructions"))
  await expect(modal).toBeVisible()
  const name = modal.locator(".project-edit-title")
  await expect(name).toHaveValue(PROJECT)
  await recorder.click(name)
  await name.fill("")
  await name.pressSequentially(RENAMED, { delay: 60 })
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
  const renamedCard = page.locator(".project-board-card", { hasText: RENAMED })
  await expect(renamedCard).toBeVisible()
  await expect(renamedCard.locator(".project-board-card__instructions.has-instructions")).toBeVisible()
  await expect
    .poll(async () => (await frontmatterOf(page, taskPath))?.["project"])
    .toBe(`[[${RENAMED}]]`)
  await recorder.hover(renamedCard)
  await recorder.pause(2500)

  await recorder.chapter("⑤ AI タスクの設定を開く", { sub: "「プロジェクトの AI への指示」は折りたたまれている。開くと、渡すことが書いてある" })
  await page.evaluate(() => {
    const workspace = window.app.workspace as unknown as { activeLeaf?: { detach(): void } }
    workspace.activeLeaf?.detach()
  })
  await openTaskChute(page)
  const row = taskRow(page, taskPath)
  await expect(row).toBeVisible()
  await recorder.click(row.locator(".ai-task-edit-button"))
  // Folded at first: the summary names the project; opening it shows the rest.
  const folded = page.locator(".ai-task-project-instructions")
  await expect(folded.locator(".ai-task-folded__note")).toHaveText(RENAMED)
  await expect(folded).not.toHaveAttribute("open", "")
  await recorder.click(folded.locator("summary"))
  const status = page.locator(".ai-task-project-instructions-status")
  await expect(status).toContainText(RENAMED)
  await recorder.hover(status)
  await recorder.pause(1500)
  await page.keyboard.press("Escape")
  await expect(status).toHaveCount(0)

  await recorder.chapter("⑥ AI タスクを開始する", {
    sub: "AI が最初に受け取る依頼文の先頭に、プロジェクトの指示が入っている",
    say: "AI タスクを開始します。AI が最初に受け取る依頼文の先頭に、プロジェクトの指示が入っています。",
  })
  await recorder.click(row.locator(".play-stop-button"))
  await expect.poll(() => rowState(row)).toBe("running")
  await waitForTerminalOutput(page, taskPath, "です・ます調で書く")
  await recorder.pause(3000)
})
