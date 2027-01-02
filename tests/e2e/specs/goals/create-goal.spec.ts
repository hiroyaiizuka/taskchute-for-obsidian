import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { parentGoalNames, pickParentGoal } from "../../helpers/goalField"

// LEV-420: goals are one note per goal, nested by `parent_goal`. Off by
// default; turned on, "Create goal" makes a templated note and links it to
// its parent, and the parent picker never offers the goal itself or one
// below it.

const GOALS = "Goals"

async function setGoalSettings(page: Page, enabled: boolean, folder: string | null): Promise<void> {
  await page.evaluate(
    ([id, on, dir]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.goalFeatureEnabled = on
      plugin.settings.goalsFolder = dir
    },
    [PLUGIN_ID, enabled, folder] as const,
  )
}

/**
 * Runs a command when it is available; false (and nothing run) when its
 * checkCallback says it is not — what the command palette asks too.
 */
async function runCommand(page: Page, id: string): Promise<boolean> {
  return page.evaluate((commandId) => {
    const commands = window.app.commands as unknown as {
      findCommand(id: string): { checkCallback?: (checking: boolean) => boolean | void } | undefined
    }
    const command = commands.findCommand(commandId)
    if (!command?.checkCallback?.(true)) return false
    command.checkCallback(false)
    return true
  }, `${PLUGIN_ID}:${id}`)
}

async function frontmatterOf(page: Page, file: string): Promise<Record<string, unknown> | undefined> {
  return page.evaluate((p) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
    }
    return app.metadataCache.getCache(p)?.frontmatter
  }, file)
}

async function createGoal(page: Page, name: string, parent?: string, due?: string): Promise<void> {
  expect(await runCommand(page, "create-goal")).toBe(true)
  const modal = page.locator(".modal.goal-form-modal")
  await expect(modal).toBeVisible()
  await expect(modal.locator(".goal-form-name")).toBeFocused()
  await modal.locator(".goal-form-name").fill(name)
  if (parent) await pickParentGoal(page, modal, parent)
  if (due) await modal.locator(".goal-form-due").fill(due)
  await modal.getByRole("button", { name: "Create" }).click()
  await expect(modal).toHaveCount(0)
  // The note is named with the goal prefix ("Goal - " by default).
  await expect.poll(() => frontmatterOf(page, `${GOALS}/Goal - ${name}.md`)).toBeTruthy()
}

test("goals are off by default, and nothing of them shows", async ({ obsidian }) => {
  const { page } = obsidian
  const enabled = await page.evaluate(
    (id) => (window.app.plugins.plugins[id] as { settings: Record<string, unknown> }).settings.goalFeatureEnabled,
    PLUGIN_ID,
  )
  expect(enabled).toBe(false)
  expect(await runCommand(page, "create-goal")).toBe(false)
})

test("with no goal folder, Create goal points to the settings", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoalSettings(page, true, null)
  expect(await runCommand(page, "create-goal")).toBe(true)
  await expect(page.locator(".notice", { hasText: "goal notes in the settings" })).toBeVisible()
  await expect(page.locator(".modal.goal-form-modal")).toHaveCount(0)
})

test("Create goal makes a templated note linked to its parent, and the link survives renames", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await setGoalSettings(page, true, GOALS)

  await createGoal(page, "Launch the course", undefined, "2026-12-23")
  await createGoal(page, "Write the material", "Launch the course")
  await createGoal(page, "Lesson 1", "Write the material")

  const note = fs.readFileSync(path.join(vaultDir, GOALS, "Goal - Write the material.md"), "utf8")
  expect(note).toContain("## Purpose")
  expect(note).toContain("## Success line")
  expect(note).toContain("## Notes")
  expect(await frontmatterOf(page, `${GOALS}/Goal - Launch the course.md`)).toMatchObject({ status: "todo", due: "2026-12-23" })
  expect(await frontmatterOf(page, `${GOALS}/Goal - Write the material.md`)).toMatchObject({
    parent_goal: "[[Goal - Launch the course]]",
    status: "todo",
  })

  // The parent picker of "Write the material" leaves out itself and "Lesson 1" below it.
  await page.evaluate(async (p) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      workspace: { getLeaf(newLeaf: boolean): { openFile(file: unknown): Promise<void> } }
    }
    await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(p))
  }, `${GOALS}/Goal - Write the material.md`)
  expect(await runCommand(page, "change-goal-parent")).toBe(true)
  const modal = page.locator(".modal.goal-form-modal")
  await expect(modal).toBeVisible()
  expect(await parentGoalNames(page, modal, { clear: true })).toEqual(["Launch the course"])
  await modal.getByRole("button", { name: "Cancel" }).click()

  // Renaming the parent keeps the child's link. A fresh vault would ask
  // whether to update links; "always" is what most vaults have.
  await page.evaluate(async ([from, to]) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown; setConfig(key: string, value: unknown): void }
      fileManager: { renameFile(file: unknown, path: string): Promise<void> }
    }
    app.vault.setConfig("alwaysUpdateLinks", true)
    await app.fileManager.renameFile(app.vault.getAbstractFileByPath(from), to)
  }, [`${GOALS}/Goal - Launch the course.md`, `${GOALS}/Goal - Launch the 12月 course.md`] as const)
  await expect
    .poll(async () => (await frontmatterOf(page, `${GOALS}/Goal - Write the material.md`))?.["parent_goal"])
    .toBe("[[Goal - Launch the 12月 course]]")

  // Turning the feature off hides the commands but leaves the links.
  await setGoalSettings(page, false, GOALS)
  expect(await runCommand(page, "create-goal")).toBe(false)
  expect(await frontmatterOf(page, `${GOALS}/Goal - Lesson 1.md`)).toMatchObject({ parent_goal: "[[Goal - Write the material]]" })
})

test("goals can be created in the phone layout too", async ({ obsidian }) => {
  const { page } = obsidian
  await page.evaluate(() => {
    ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
  })
  await page.waitForFunction(() => document.body.classList.contains("is-mobile"))
  // Switching layouts reloads the plugins; wait until ours is back.
  await page.waitForFunction(
    (id) => !!(window.app.plugins.plugins[id] as { settings?: unknown } | undefined)?.settings,
    PLUGIN_ID,
  )
  await setGoalSettings(page, true, GOALS)
  await createGoal(page, "Phone goal")
  expect(await frontmatterOf(page, `${GOALS}/Goal - Phone goal.md`)).toMatchObject({ status: "todo" })
})
