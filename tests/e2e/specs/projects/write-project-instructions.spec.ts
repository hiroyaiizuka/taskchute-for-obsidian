import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  TASK_FOLDER,
  activateProLicense,
  enableAiTasks,
  openTaskChute,
  rowState,
  taskRow,
  todayKey,
  writeNodeCli,
} from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

// LEV-419: a project's AI instructions, written in the project board's edit
// dialog, open the first prompt of that project's AI tasks.

const PROJECTS = "Projects"
const PROJECT_PATH = `${PROJECTS}/Site.md`
// Saved in the project's AI room (2026-12-02), not beside the project.
const ROOM = "TaskChute/AI/Projects/Site"
const NOTE_PATH = `${ROOM}/AGENTS.md`
const LINK = `ai_instructions: "[[${ROOM}/AGENTS]]"`
const TASK_PATH = `${TASK_FOLDER}/Write the page.md`
const INSTRUCTIONS = "Write in plain words. Never delete files."

async function createNote(page: Page, file: string, lines: string[]): Promise<void> {
  await page.evaluate(
    async ([target, data]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      const folder = target.slice(0, target.lastIndexOf("/"))
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      await vault.create(target, data)
    },
    [file, lines.join("\n")] as const,
  )
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

/** A stand-in `claude` that saves the arguments it was started with, then finishes. */
function writeArgvRecordingCli(dir: string, argvFile: string): string {
  const init = `{"type":"system","subtype":"init","session_id":"e2e","model":"fake"}`
  const result = `{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"e2e"}`
  return writeNodeCli(
    dir,
    "claude-argv",
    [
      `require("node:fs").writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)))`,
      `console.log(${JSON.stringify(init)})`,
      `setTimeout(() => { console.log(${JSON.stringify(result)}); process.exit(0) }, 500)`,
    ].join("\n"),
  )
}

async function openProjectBoard(page: Page): Promise<void> {
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  await expect(page.locator(".project-board-card", { hasText: "Site" })).toBeVisible()
}

test("instructions written for a project open the first prompt of its AI tasks", async ({ obsidian }, testInfo) => {
  const { page, vaultDir } = obsidian
  const argvFile = testInfo.outputPath("argv.json")
  await enableAiTasks(page, writeArgvRecordingCli(testInfo.outputPath("bin"), argvFile))
  await page.evaluate(
    ([id, folder]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = folder
    },
    [PLUGIN_ID, PROJECTS] as const,
  )
  await createNote(page, PROJECT_PATH, ["---", "status: todo", "---", ""])
  await createNote(page, TASK_PATH, [
    "---",
    "tags:",
    "  - task",
    `target_date: "${await todayKey(page)}"`,
    'project: "[[Site]]"',
    "ai_task: true",
    "ai_task_host: claude",
    "---",
    "",
    "## Prompt",
    "",
    "Write the landing page.",
    "",
  ])
  await openTaskChute(page)
  await openProjectBoard(page)

  // The card's ⋯ → Edit opens the edit dialog.
  const card = page.locator(".project-board-card", { hasText: "Site" })
  await card.locator(".project-board-card__menu").click()
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  const modal = page.locator(".modal.project-edit-modal")
  await expect(modal).toBeVisible()
  await expect(modal.locator(".project-instructions-input")).toBeFocused()
  await modal.locator(".project-instructions-input").fill(INSTRUCTIONS)
  await modal.getByRole("button", { name: "Save" }).click()
  await expect(modal).toHaveCount(0)

  // Saved in the project's AI room: AGENTS.md, a CLAUDE.md that points at it, and sources/.
  await expect.poll(() => fs.existsSync(path.join(vaultDir, NOTE_PATH))).toBe(true)
  expect(fs.readFileSync(path.join(vaultDir, NOTE_PATH), "utf8")).toBe(`${INSTRUCTIONS}\n`)
  expect(fs.readFileSync(path.join(vaultDir, ROOM, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n")
  expect(fs.statSync(path.join(vaultDir, ROOM, "sources")).isDirectory()).toBe(true)
  await expect.poll(() => fs.readFileSync(path.join(vaultDir, PROJECT_PATH), "utf8")).toContain(LINK)
  await expect(page.locator(".project-board-card")).toHaveCount(1)
  await expect(card.locator(".project-board-card__instructions-mark")).toBeVisible()

  // Edited directly in the note, the dialog shows the new text.
  await page.evaluate(async (p) => {
    const vault = window.app.vault as unknown as {
      getAbstractFileByPath(path: string): unknown
      process(file: unknown, fn: (data: string) => string): Promise<string>
    }
    await vault.process(vault.getAbstractFileByPath(p), (data) => data.replace("Never delete files.", "Never delete files. Ask first."))
  }, NOTE_PATH)
  await card.locator(".project-board-card__menu").click()
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  await expect(modal.locator(".project-instructions-input")).toHaveValue(`${INSTRUCTIONS} Ask first.`)
  await modal.getByRole("button", { name: "Cancel" }).click()

  // The AI task's settings name the project in a folded field.
  await openTaskChute(page)
  const row = taskRow(page, TASK_PATH)
  await row.locator(".ai-task-edit-button").click()
  const folded = page.locator(".ai-task-project-instructions")
  await expect(folded.locator(".ai-task-folded__note")).toHaveText("Site")
  await expect(folded.locator(".ai-task-project-instructions-status")).toBeHidden()
  await folded.locator("summary").click()
  await expect(folded.locator(".ai-task-project-instructions-status")).toContainText('"Site"')
  await page.keyboard.press("Escape")

  // Starting the project's AI task sends the instructions first.
  await row.locator(".play-stop-button").click()
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 15_000 }).toBe(true)
  const argv = await readJsonFile<string[]>(argvFile)
  const prompt = argv[argv.length - 1]
  expect(prompt.startsWith("# Project instructions")).toBe(true)
  expect(prompt).toContain(`${INSTRUCTIONS} Ask first.`)
  expect(prompt.indexOf("Ask first.")).toBeLessThan(prompt.indexOf("Write the landing page."))
  expect(await rowState(row)).toBe("running")
})

// With the Bases kanban the cards have no pencil, so a project's instructions
// are edited from its note: the command, or the note's "…" menu.
test("a project note's command and menu open its instructions, whatever the board", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  // The AI instructions field is Pro only.
  await activateProLicense(page)
  await page.evaluate(
    ([id, folder]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = folder
    },
    [PLUGIN_ID, PROJECTS] as const,
  )
  await createNote(page, PROJECT_PATH, ["---", "status: todo", "---", ""])
  await createNote(page, "Elsewhere.md", ["---", "status: todo", "---", ""])
  const commandId = `${PLUGIN_ID}:edit-project-ai-instructions`
  const offered = (file: string) =>
    page.evaluate(
      async ([target, id]) => {
        const app = window.app as unknown as {
          vault: { getAbstractFileByPath(path: string): unknown }
          workspace: { getLeaf(kind: string): { openFile(file: unknown): Promise<void> } }
          commands: { findCommand(id: string): { checkCallback?: (checking: boolean) => boolean } | undefined }
        }
        await app.workspace.getLeaf("tab").openFile(app.vault.getAbstractFileByPath(target))
        return app.commands.findCommand(id)?.checkCallback?.(true) === true
      },
      [file, commandId] as const,
    )

  // Not offered on a note outside the projects folder.
  expect(await offered("Elsewhere.md")).toBe(false)

  // On the project note, the command opens the same dialog as the board's pencil.
  expect(await offered(PROJECT_PATH)).toBe(true)
  await page.evaluate((id) => window.app.commands.executeCommandById(id), commandId)
  const modal = page.locator(".modal.project-edit-modal")
  await expect(modal).toBeVisible()
  await expect(modal.locator(".modal-title")).toHaveText('Edit "Site"')
  await expect(modal.locator(".project-instructions-input")).toBeFocused()
  await modal.locator(".project-instructions-input").fill(INSTRUCTIONS)
  await modal.getByRole("button", { name: "Save" }).click()
  await expect(modal).toHaveCount(0)
  await expect.poll(() => fs.existsSync(path.join(vaultDir, NOTE_PATH))).toBe(true)
  expect(fs.readFileSync(path.join(vaultDir, NOTE_PATH), "utf8")).toContain(INSTRUCTIONS)
  await expect
    .poll(() => fs.readFileSync(path.join(vaultDir, PROJECT_PATH), "utf8"))
    .toContain(LINK)

  // The note's "…" menu has the same item.
  await page.locator(".workspace-leaf.mod-active .view-action[aria-label='More options']").click()
  await page.locator(".menu .menu-item", { hasText: "Edit project AI instructions" }).click()
  await expect(modal.locator(".project-instructions-input")).toHaveValue(INSTRUCTIONS)
  await modal.getByRole("button", { name: "Cancel" }).click()

  // From the room's AGENTS.md, it edits the project whose instructions it holds.
  expect(await offered(NOTE_PATH)).toBe(true)
  await page.evaluate((id) => window.app.commands.executeCommandById(id), commandId)
  await expect(modal.locator(".modal-title")).toHaveText('Edit "Site"')
  await expect(modal.locator(".project-instructions-input")).toHaveValue(INSTRUCTIONS)
  await modal.getByRole("button", { name: "Cancel" }).click()
})

// Instructions written before the AI rooms ("<name> の指示" beside the
// project) move into the room the next time the plugin loads.
test("an old instructions note moves into the project's AI room", async ({ obsidian }) => {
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
  const OLD = `${PROJECTS}/Site AI instructions.md`
  await createNote(page, PROJECT_PATH, ["---", "status: todo", 'ai_instructions: "[[Site AI instructions]]"', "---", ""])
  await createNote(page, OLD, [
    "---",
    "taskchute_kind: project-instructions",
    'project: "[[Site]]"',
    "---",
    "",
    INSTRUCTIONS,
    "",
  ])

  await page.evaluate(async (id) => {
    const plugins = window.app.plugins as unknown as {
      disablePlugin(id: string): Promise<void>
      enablePlugin(id: string): Promise<void>
    }
    await plugins.disablePlugin(id)
    await plugins.enablePlugin(id)
  }, PLUGIN_ID)

  await expect.poll(() => fs.existsSync(path.join(vaultDir, NOTE_PATH)), { timeout: 15_000 }).toBe(true)
  expect(fs.readFileSync(path.join(vaultDir, NOTE_PATH), "utf8")).toBe(`${INSTRUCTIONS}\n`)
  expect(fs.readFileSync(path.join(vaultDir, ROOM, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n")
  await expect.poll(() => fs.readFileSync(path.join(vaultDir, PROJECT_PATH), "utf8")).toContain(LINK)
  await expect.poll(() => fs.existsSync(path.join(vaultDir, OLD))).toBe(false)
  await expect(page.locator(".notice", { hasText: "Moved the AI instructions of 1 project(s)" })).toBeVisible()
})

// 2026-12-03: the edit dialog changes the project's name as well as its AI
// instructions. Links from tasks and the AI room follow the new name.
test("the edit dialog renames the project along with its instructions", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  // The AI instructions field is Pro only.
  await activateProLicense(page)
  await page.evaluate(
    ([id, folder]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = folder
    },
    [PLUGIN_ID, PROJECTS] as const,
  )
  await createNote(page, PROJECT_PATH, ["---", "status: todo", "---", ""])
  await createNote(page, `${PROJECTS}/Ads.md`, ["---", "status: todo", "---", ""])
  await createNote(page, TASK_PATH, ["---", "tags:", "  - task", 'project: "[[Site]]"', "---", ""])
  await openTaskChute(page)
  await openProjectBoard(page)

  const card = page.locator(".project-board-card", { hasText: "Site" })
  await card.locator(".project-board-card__menu").click()
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  const modal = page.locator(".modal.project-edit-modal")
  const name = modal.locator(".project-edit-title")
  await expect(name).toHaveValue("Site")
  await expect(modal.locator(".project-instructions-input")).toBeFocused()

  // A name another project has: nothing is saved, the dialog stays open.
  await name.fill("Ads")
  await modal.locator(".project-instructions-input").fill(INSTRUCTIONS)
  await modal.getByRole("button", { name: "Save" }).click()
  await expect(page.locator(".notice", { hasText: 'A project named "Ads" already exists.' })).toBeVisible()
  await expect(modal).toBeVisible()
  expect(fs.existsSync(path.join(vaultDir, NOTE_PATH))).toBe(false)

  await name.fill("Landing page")
  await modal.getByRole("button", { name: "Save" }).click()
  // Obsidian asks before updating links unless "Automatically update internal links" is on.
  const ask = page.locator(".modal", { hasText: "Update links" })
  await expect(ask).toBeVisible()
  await ask.getByRole("button", { name: "Just once" }).click()
  await expect(modal).toHaveCount(0)

  const renamed = `${PROJECTS}/Landing page.md`
  await expect.poll(() => fs.existsSync(path.join(vaultDir, renamed))).toBe(true)
  expect(fs.existsSync(path.join(vaultDir, PROJECT_PATH))).toBe(false)
  await expect.poll(() => fs.readFileSync(path.join(vaultDir, TASK_PATH), "utf8")).toContain('project: "[[Landing page]]"')
  const room = "TaskChute/AI/Projects/Landing page"
  await expect.poll(() => fs.existsSync(path.join(vaultDir, room, "AGENTS.md"))).toBe(true)
  expect(fs.readFileSync(path.join(vaultDir, room, "AGENTS.md"), "utf8")).toBe(`${INSTRUCTIONS}\n`)
  await expect(page.locator(".project-board-card", { hasText: "Landing page" })).toBeVisible()

  // Reopened, the dialog shows the new name and the instructions.
  await page.locator(".project-board-card", { hasText: "Landing page" }).locator(".project-board-card__menu").click()
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  await expect(name).toHaveValue("Landing page")
  await expect(modal.locator(".project-instructions-input")).toHaveValue(INSTRUCTIONS)
})
