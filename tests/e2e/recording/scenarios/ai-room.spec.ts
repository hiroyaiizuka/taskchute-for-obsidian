import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { expect, test } from "../fixtures"
import { createNotes } from "../helpers"

// 2026-12-02: each project's "AI room", TaskChute/AI/Projects/<name>/ with
// AGENTS.md (the instructions), CLAUDE.md and sources/. Instructions written
// before it ("<name> の指示" beside the project) move in on the next load.

const PROJECTS = "Projects"
const PROJECT = "講座サイト"
const projectPath = `${PROJECTS}/${PROJECT}.md`
const oldPath = `${PROJECTS}/${PROJECT} の指示.md`
const ROOM = `TaskChute/AI/Projects/${PROJECT}`
const INSTRUCTIONS = "です・ます調で書く。ファイルを消す前に必ず確認する。"
const ADDED = "画像は sources/ にあるものを使う。"

async function openFile(page: Page, file: string): Promise<void> {
  await page.evaluate(async (p) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      workspace: { getLeaf(kind: boolean): { openFile(file: unknown): Promise<void> } }
    }
    await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(p))
  }, file)
}

/** Shows `target` in the file explorer, its folders opened. */
async function reveal(page: Page, target: string): Promise<void> {
  await page.evaluate((p) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      workspace: {
        leftSplit?: { expand?: () => void }
        getLeavesOfType(type: string): Array<{ view: { revealInFolder?: (file: unknown) => void } }>
      }
    }
    app.workspace.leftSplit?.expand?.()
    app.workspace.getLeavesOfType("file-explorer")[0]?.view.revealInFolder?.(app.vault.getAbstractFileByPath(p))
  }, target)
}

test("ai-room", async ({ obsidian, recorder }) => {
  const { page, vaultDir } = obsidian
  await page.evaluate(
    async ([id, folder]) => {
      const plugin = window.app.plugins.plugins[id] as {
        settings: Record<string, unknown>
        saveSettings(): Promise<void>
      }
      plugin.settings.projectsFolder = folder
      await plugin.saveSettings()
    },
    [PLUGIN_ID, PROJECTS] as const,
  )
  await createNotes(page, {
    [projectPath]: ["---", "status: in-progress", `ai_instructions: "[[${PROJECT} の指示]]"`, "---", ""].join("\n"),
    [oldPath]: [
      "---",
      "taskchute_kind: project-instructions",
      `project: "[[${PROJECT}]]"`,
      "---",
      "",
      INSTRUCTIONS,
      "",
    ].join("\n"),
  })
  await openFile(page, oldPath)
  await reveal(page, oldPath)
  const explorer = page.locator(".workspace-leaf-content[data-type='file-explorer']")
  await expect(explorer.locator(".nav-file-title", { hasText: `${PROJECT} の指示` })).toBeVisible()

  await recorder.start("前からある AI への指示を、プロジェクトの「AI の部屋」に移す", {
    sub: "いまは「講座サイト の指示」ノートが、プロジェクトの隣にある",
    say: "前からある AI への指示を、プロジェクトの AI の部屋に移します。いまは、講座サイトの指示ノートが、プロジェクトの隣にあります。",
  })

  await recorder.chapter("① プラグインを読み込み直す（更新したとき）", {
    sub: "指示が AI の部屋に移り、古いノートはゴミ箱へ。移したことが通知に出る",
  })
  await page.evaluate(async (id) => {
    const plugins = window.app.plugins as unknown as {
      disablePlugin(id: string): Promise<void>
      enablePlugin(id: string): Promise<void>
    }
    await plugins.disablePlugin(id)
    await plugins.enablePlugin(id)
  }, PLUGIN_ID)
  await expect(page.locator(".notice", { hasText: "AI の部屋（AGENTS.md）に移しました" })).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => fs.existsSync(path.join(vaultDir, oldPath))).toBe(false)
  await recorder.pause(1500)

  await recorder.chapter("② AI の部屋を見る", {
    sub: "TaskChute/AI/Projects/講座サイト/ に AGENTS.md・CLAUDE.md・sources",
    say: "AI の部屋を見ます。TaskChute、AI、Projects、講座サイトのフォルダに、AGENTS.md、CLAUDE.md、sources があります。",
  })
  await reveal(page, `${ROOM}/AGENTS.md`)
  await reveal(page, `${ROOM}/sources`)
  for (const name of ["AGENTS", "CLAUDE"]) {
    await expect(explorer.locator(`.nav-file-title[data-path='${ROOM}/${name}.md']`)).toBeVisible()
  }
  await expect(explorer.locator(`.nav-folder-title[data-path='${ROOM}/sources']`)).toBeVisible()
  await recorder.hover(explorer.locator(`.nav-folder-title[data-path='${ROOM}']`))
  await recorder.pause(1500)

  await recorder.chapter("③ AGENTS.md を開く", { sub: "前の指示ノートに書いてあった中身が入っている" })
  await recorder.click(explorer.locator(`.nav-file-title[data-path='${ROOM}/AGENTS.md']`))
  await expect(page.locator(".workspace-leaf.mod-active .view-header-title")).toContainText("AGENTS")
  await expect(page.locator(".workspace-leaf.mod-active .markdown-source-view, .workspace-leaf.mod-active .markdown-reading-view").first()).toContainText("です・ます調で書く")
  await recorder.pause(1500)

  await recorder.chapter("④ CLAUDE.md を開く", {
    sub: "「@AGENTS.md」だけ。Claude Code も同じ AGENTS.md を読む",
    say: "CLAUDE.md には、アット AGENTS.md とだけ書いてあります。Claude Code も、同じ AGENTS.md を読みます。",
  })
  await recorder.click(explorer.locator(`.nav-file-title[data-path='${ROOM}/CLAUDE.md']`))
  await expect(page.locator(".workspace-leaf.mod-active .view-header-title")).toContainText("CLAUDE")
  expect(fs.readFileSync(path.join(vaultDir, ROOM, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n")
  await recorder.pause(1500)

  await recorder.chapter("⑤ プロジェクトのノートを右クリックし、「AI への指示を編集」で書き足す", {
    sub: "前と同じ画面。保存すると AGENTS.md に書かれる",
  })
  await reveal(page, projectPath)
  const projectItem = explorer.locator(`.nav-file-title[data-path='${projectPath}']`)
  await expect(projectItem).toBeVisible()
  await recorder.hover(projectItem)
  await projectItem.click({ button: "right" })
  const editItem = page.locator(".menu .menu-item", { hasText: "プロジェクトの AI への指示を編集" })
  await expect(editItem).toBeVisible()
  await recorder.pause(800)
  await recorder.click(editItem)
  const modal = page.locator(".modal.project-edit-modal")
  const input = modal.locator(".project-instructions-input")
  await expect(input).toHaveValue(INSTRUCTIONS)
  await input.press("End")
  await input.pressSequentially(ADDED, { delay: 40 })
  await recorder.click(modal.getByRole("button", { name: "保存" }))
  await expect(modal).toHaveCount(0)
  await expect
    .poll(() => fs.readFileSync(path.join(vaultDir, ROOM, "AGENTS.md"), "utf8"))
    .toBe(`${INSTRUCTIONS}${ADDED}\n`)
  await recorder.click(explorer.locator(`.nav-file-title[data-path='${ROOM}/AGENTS.md']`))
  await expect(page.locator(".workspace-leaf.mod-active .view-header-title")).toContainText("AGENTS")
  await expect(page.locator(".workspace-leaf.mod-active .markdown-source-view, .workspace-leaf.mod-active .markdown-reading-view").first()).toContainText(ADDED)
  await recorder.pause(2500)
})
