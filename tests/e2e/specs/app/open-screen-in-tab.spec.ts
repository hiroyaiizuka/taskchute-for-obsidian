import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// LEV-757: a screen is opened without `active: true` and shown by the plugin.
// What a person has set up in Obsidian, or has open, must not change the result.

const GOAL = "Goals/Launch the course.md"
const NOTE = "Notes/Diary.md"

interface Leaf {
  containerEl: HTMLElement
  view: { getViewType(): string }
  setPinned(pinned: boolean): void
  openFile(file: unknown, state?: unknown): Promise<void>
}
interface Workspace {
  activeLeaf: Leaf | null
  getLeaf(where: "tab" | false): Leaf
  setActiveLeaf(leaf: Leaf, params: { focus: boolean }): void
  iterateRootLeaves(each: (leaf: Leaf) => void): void
}

const command = (page: Page, id: string): Promise<unknown> => page.evaluate((full) => window.app.commands.executeCommandById(full), `${PLUGIN_ID}:${id}`)

/** The screens in front in the main area, and Obsidian's current one. */
async function shown(page: Page): Promise<{ front: string[]; current: string | undefined }> {
  return page.evaluate(() => {
    const workspace = window.app.workspace as unknown as Workspace
    const front: string[] = []
    workspace.iterateRootLeaves(({ containerEl, view }) => {
      if (containerEl.getClientRects().length > 0) front.push(view.getViewType())
    })
    return { front, current: workspace.activeLeaf?.view.getViewType() }
  })
}

const inFront = (type: string) => ({ front: [type], current: type })

async function openNote(page: Page, pinned = false): Promise<void> {
  await createNotes(page, { [NOTE]: "---\ntags: [diary]\n---\n" })
  await page.evaluate(async ({ path, isPinned }) => {
    const workspace = window.app.workspace as unknown as Workspace
    const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown }
    const leaf = workspace.getLeaf(false)
    await leaf.openFile(vault.getAbstractFileByPath(path), { state: { mode: "source" } })
    workspace.setActiveLeaf(leaf, { focus: true })
    if (isPinned) leaf.setPinned(true)
  }, { path: NOTE, isPinned: pinned })
  await expect.poll(() => shown(page)).toEqual(inFront("markdown"))
}

const readNote = (page: Page): Promise<string> =>
  page.evaluate((path) => {
    const { adapter } = window.app.vault as unknown as { adapter: { read(path: string): Promise<string> } }
    return adapter.read(path)
  }, NOTE)

test.describe("Open a screen from what the user has open", () => {
  for (const { screen, id, type, row } of [
    { screen: "the goals", id: "open-goals", type: "taskchute-goals", row: ".goals-view__item" },
    { screen: "the tree", id: "open-goal-tree", type: "taskchute-goal-tree", row: ".goal-tree__row" },
  ]) {
    test(`${screen} come to the front with their rows when Obsidian opens new tabs behind`, async ({ obsidian: { page } }) => {
      await page.evaluate((pluginId) => {
        const plugin = window.app.plugins.plugins[pluginId] as { settings: Record<string, unknown> }
        Object.assign(plugin.settings, { goalFeatureEnabled: true, goalsFolder: "Goals" })
        ;(window.app.vault as unknown as { setConfig(key: string, value: unknown): void }).setConfig("focusNewTab", false)
      }, PLUGIN_ID)
      await createNotes(page, { [GOAL]: "---\nstatus: in-progress\n---\n" })
      await openNote(page)
      // Obsidian's own new tab stays behind: the setting is in effect.
      await page.evaluate(() => void (window.app.workspace as unknown as Workspace).getLeaf("tab"))
      expect((await shown(page)).front, "the setting is in effect").toEqual(["markdown"])

      await command(page, id)
      await expect.poll(() => shown(page)).toEqual(inFront(type))
      await expect(page.locator(row).first()).toBeVisible()
    })
  }

  test("today's list takes the place of a note just typed in, and the note keeps the text and gets no more", async ({ obsidian: { page } }) => {
    await openNote(page)
    await page.locator(".workspace-leaf.mod-active .cm-content").click()
    await page.keyboard.press("ControlOrMeta+End")
    await page.keyboard.type("Typed just before")
    await command(page, "open-taskchute-view")
    await expect.poll(() => shown(page)).toEqual(inFront("taskchute-view"))
    await expect(page.locator(".taskchute-view-root")).toBeVisible()
    await page.keyboard.type("zzz")
    await expect.poll(() => readNote(page)).toContain("Typed just before")
    // Obsidian saves a note two seconds after the last key.
    await page.waitForTimeout(2_500)
    expect(await readNote(page)).not.toContain("zzz")
  })

  test("today's list opens beside a pinned note, which stays", async ({ obsidian: { page } }) => {
    await openNote(page, true)
    await command(page, "open-taskchute-view")
    await expect.poll(() => shown(page)).toEqual(inFront("taskchute-view"))
    expect(await page.evaluate(() => {
      const types: string[] = []
      ;(window.app.workspace as unknown as Workspace).iterateRootLeaves(({ view }) => void types.push(view.getViewType()))
      return types.sort()
    })).toEqual(["markdown", "taskchute-view"])
  })
})
