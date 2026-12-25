import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, activateProLicense, openTaskChute } from "../../helpers/aiTask"

// LEV-734: a sync or an AI changes a project's AGENTS.md while its Edit dialog
// is open, or the file cannot be read when the dialog opens.

const ROOMS = "TaskChute/AI/Projects"
const PROJECT = "Projects/Site.md"
const TASK = `${TASK_FOLDER}/Draft.md`
const AGENTS = `${ROOMS}/Site/AGENTS.md`
const RENAMED_AGENTS = `${ROOMS}/Shop/AGENTS.md`
const LINKED = `---\nstatus: todo\nai_instructions: "[[${ROOMS}/Site/AGENTS]]"\n---\n`
const FIRST = "Rule one.\n"
const OUTSIDE = "Rule one.\nRule two, written on another device.\n"
const room = (agents: string): Record<string, string | null> => ({
  [PROJECT]: LINKED,
  [AGENTS]: agents,
  [`${ROOMS}/Site/CLAUDE.md`]: "@AGENTS.md\n",
  [`${ROOMS}/Site/MEMORY.md`]: "",
  [`${ROOMS}/Site/sources`]: null,
})

const dialog = (page: Page): Locator => page.locator(".modal.project-edit-modal")
const field = (page: Page): Locator => dialog(page).locator(".project-instructions-input")
const nameField = (page: Page): Locator => dialog(page).locator(".project-edit-title")
const saveButton = (page: Page): Locator => dialog(page).getByRole("button", { name: "Save", exact: true })

async function openEdit(page: Page): Promise<void> {
  await activateProLicense(page)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.projectsFolder = "Projects"
  }, PLUGIN_ID)
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Site" }).locator(".project-board-card__menu").click()
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  await expect(dialog(page)).toBeVisible()
}

/** Another program writes the file, as a sync or an AI does, and Obsidian has read it again. */
async function writeOutside(page: Page, vaultDir: string, file: string, text: string): Promise<void> {
  fs.mkdirSync(path.dirname(path.join(vaultDir, file)), { recursive: true })
  fs.writeFileSync(path.join(vaultDir, file), text)
  await expect
    .poll(() =>
      page.evaluate(async (target) => {
        const vault = window.app.vault as unknown as {
          getAbstractFileByPath(path: string): unknown
          cachedRead(file: unknown): Promise<string>
        }
        const found = vault.getAbstractFileByPath(target)
        return found ? vault.cachedRead(found) : null
      }, file),
    )
    .toBe(text)
}

const read = (vaultDir: string, file: string): string => fs.readFileSync(path.join(vaultDir, file), "utf8")

/** Only the errors this scenario expects may be logged. */
function takeExpectedErrors(errors: string[], expected: RegExp): void {
  expect(errors.filter((line) => !expected.test(line)), "unexpected console errors").toEqual([])
  errors.splice(0)
}

test.describe("Edit a project whose AI instructions change elsewhere", () => {
  test.describe("with instructions", () => {
    test.use({ seedVault: room(FIRST) })

    test("saving edited instructions stops, and both the change and what was typed stay", async ({ obsidian }) => {
      const { page, vaultDir } = obsidian
      await openEdit(page)
      await expect(field(page)).toHaveValue(FIRST.trim())
      await writeOutside(page, vaultDir, AGENTS, OUTSIDE)
      await field(page).fill("Rule one, clearer.")
      await nameField(page).fill("Shop")
      await saveButton(page).click()

      await expect(page.locator(".notice", { hasText: "AGENTS.md was changed outside this dialog, so nothing was saved." })).toBeVisible()
      await expect(field(page)).toHaveValue("Rule one, clearer.")
      expect(read(vaultDir, AGENTS)).toBe(OUTSIDE)
      expect(read(vaultDir, PROJECT)).toBe(LINKED)
    })

    test("saving a new name keeps the change", async ({ obsidian }) => {
      const { page, vaultDir } = obsidian
      await openEdit(page)
      await writeOutside(page, vaultDir, AGENTS, OUTSIDE)
      await nameField(page).fill("Shop")
      await saveButton(page).click()
      await expect(dialog(page)).toHaveCount(0)
      expect(read(vaultDir, RENAMED_AGENTS)).toBe(OUTSIDE)
    })

    test("instructions that cannot be read are said to be so, and saving a new name keeps them", async ({ obsidian }) => {
      test.skip(process.platform === "win32", "a file cannot be made unreadable with chmod")
      const { page, vaultDir } = obsidian
      const file = path.join(vaultDir, AGENTS)
      // A new version came that the disk does not hand over for a moment. Without a new
      // version Obsidian may show the text it still has in memory.
      fs.writeFileSync(file, OUTSIDE)
      fs.chmodSync(file, 0o000)
      await expect
        .poll(() =>
          page.evaluate((target) => {
            const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): { stat: { size: number } } }
            return vault.getAbstractFileByPath(target).stat.size
          }, AGENTS),
        )
        .toBe(OUTSIDE.length)
      await openEdit(page)
      await expect(dialog(page)).toContainText("Could not read the AI instructions.")
      await expect(field(page)).toHaveCount(0)

      fs.chmodSync(file, 0o644)
      await nameField(page).fill("Shop")
      await saveButton(page).click()
      await expect(dialog(page)).toHaveCount(0)
      expect(read(vaultDir, RENAMED_AGENTS)).toBe(OUTSIDE)
      takeExpectedErrors(obsidian.errors, /Failed to read project instructions|EACCES/)
    })
  })

  test.describe("without instructions yet", () => {
    test.use({ seedVault: { [PROJECT]: "---\nstatus: todo\n---\n" } })

    test("those of another device arrive, and saving a new name keeps them", async ({ obsidian }) => {
      const { page, vaultDir } = obsidian
      await openEdit(page)
      await expect(field(page)).toHaveValue("")
      await writeOutside(page, vaultDir, AGENTS, OUTSIDE)
      await writeOutside(page, vaultDir, PROJECT, LINKED)
      await expect
        .poll(() =>
          page.evaluate((file) => {
            const app = window.app as unknown as {
              metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
            }
            return app.metadataCache.getCache(file)?.frontmatter?.["ai_instructions"] !== undefined
          }, PROJECT),
        )
        .toBe(true)
      await nameField(page).fill("Shop")
      await saveButton(page).click()
      await expect(dialog(page)).toHaveCount(0)
      expect(read(vaultDir, RENAMED_AGENTS)).toBe(OUTSIDE)
    })
  })

  test.describe("with a link to a task that is renamed in the same dialog", () => {
    test.use({
      seedVault: { ...room("See [[Draft]] first.\n"), [TASK]: '---\ntags:\n  - task\nproject: "[[Site]]"\n---\n' },
    })

    // Obsidian rewrites the link in AGENTS.md; that is not someone else's change.
    for (const [more, typed, saved] of [
      ["nothing more typed", null, "See [[Script]] first.\nRule two.\n"],
      ["more typed", "See [[Script]] first.\nRule three.", "See [[Script]] first.\nRule three.\n"],
    ] as const) {
      test(`saving again after the project could not be renamed works, with ${more}`, async ({ obsidian }) => {
        const { page, vaultDir } = obsidian
        await page.evaluate((project) => {
          const app = window.app as unknown as {
            vault: { setConfig(key: string, value: unknown): void }
            fileManager: { renameFile(file: { path: string }, target: string): Promise<void> }
          }
          app.vault.setConfig("alwaysUpdateLinks", true)
          const renameFile = app.fileManager.renameFile.bind(app.fileManager)
          let isBusy = true
          app.fileManager.renameFile = (file, target) => {
            if (!isBusy || file.path !== project) return renameFile(file, target)
            isBusy = false
            return Promise.reject(new Error("The disk is busy"))
          }
        }, PROJECT)
        await openEdit(page)
        await field(page).fill("See [[Draft]] first.\nRule two.")
        await dialog(page).locator(".project-edit-tasks__name").fill("Script")
        await nameField(page).fill("Shop")
        await saveButton(page).click()
        await expect(page.locator(".notice", { hasText: "Could not rename the project." })).toBeVisible()
        await expect.poll(() => read(vaultDir, AGENTS)).toBe("See [[Script]] first.\nRule two.\n")

        if (typed) await field(page).fill(typed)
        await saveButton(page).click()
        await expect(dialog(page)).toHaveCount(0)
        expect(read(vaultDir, RENAMED_AGENTS)).toBe(saved)
        takeExpectedErrors(obsidian.errors, /Failed to rename the project/)
      })
    }
  })
})
