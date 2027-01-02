import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"
import { choosesFolders, obsidianAppVersion } from "../../obsidian/version"

// beta.5 feedback ②: typing in a folder field piled up a "Folder was not
// found" notice per keystroke. Now a path that is not there is an error under
// the row and is not saved, and turning goals on fills in a folder.
// From Obsidian 1.16 the folder is chosen from a list, which offers to make one
// that is not there.

type SettingsWindow = { setting: { open(): void; openTabById(id: string): void; activeTab?: { containerEl: HTMLElement } } }

/** Opens the settings and returns their window, which may be one of their own. */
async function openSettings(page: Page): Promise<Page> {
  const popout = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null)
  await page.evaluate((id) => {
    const setting = (window.app as unknown as SettingsWindow).setting
    setting.open()
    setting.openTabById(id)
  }, PLUGIN_ID)
  return (await popout) ?? page
}

type RowOp = { kind: "exists" } | { kind: "text" } | { kind: "value" } | { kind: "shown" } | { kind: "toggle" } | { kind: "type"; value: string }

/** Reads or works the settings row named `name`, in whichever window holds the settings. */
function onRow<T>(page: Page, name: string, op: RowOp): Promise<T> {
  return page.evaluate(
    ([rowName, rowOp]) => {
      const root = (window.app as unknown as SettingsWindow).setting.activeTab?.containerEl
      const row = Array.from(root?.querySelectorAll<HTMLElement>(".setting-item") ?? []).find(
        // The hidden folder-choice dropdown shares the goal input's label.
        (el) => el.querySelector(".setting-item-name")?.textContent?.trim() === rowName &&
          el.getClientRects().length > 0 &&
          (rowOp.kind === "exists" || rowOp.kind === "toggle" || rowOp.kind === "shown" || !!el.querySelector("input")),
      )
      const input = row?.querySelector("input") ?? null
      switch (rowOp.kind) {
        case "exists":
          return !!row
        case "text":
          return row?.textContent ?? ""
        case "value":
          return input?.value ?? ""
        case "shown":
          return input?.value ?? row?.querySelector(".setting-item-control")?.textContent?.trim() ?? "no such row"
        case "toggle":
          row?.querySelector<HTMLElement>(".checkbox-container")?.click()
          return true
        case "type":
          if (!input) return false
          input.focus()
          input.value = rowOp.value
          input.dispatchEvent(new Event("input", { bubbles: true }))
          return true
      }
    },
    [name, op] as const,
  ) as Promise<T>
}

const settings = (page: Page) =>
  page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    return { enabled: plugin.settings.goalFeatureEnabled, folder: plugin.settings.goalsFolder }
  }, PLUGIN_ID)

/** The folder as it is on the disk. */
function savedFolder(vaultDir: string): unknown {
  const text = fs.readFileSync(path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID, "data.json"), "utf8")
  try {
    return (JSON.parse(text) as Record<string, unknown>).goalsFolder
  } catch {
    return "still being written"
  }
}

const FOLDER = "Goal files location"
const folderRow = (settingsPage: Page) =>
  settingsPage.locator(".setting-item:visible").filter({ has: settingsPage.getByText(FOLDER, { exact: true }) })

const notices = (page: Page) => page.locator(".notice", { hasText: "not found" })

test("turning goals on fills in a folder, and a half-typed folder is an error under the row, not a notice", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const settingsPage = await openSettings(page)

  await expect.poll(() => onRow<boolean>(page, "Enable goal feature", { kind: "exists" })).toBe(true)
  await onRow(page, "Enable goal feature", { kind: "toggle" })
  await expect.poll(() => settings(page)).toEqual({ enabled: true, folder: "TaskChute/Goals" })
  expect(fs.statSync(path.join(vaultDir, "TaskChute", "Goals")).isDirectory()).toBe(true)
  await expect.poll(() => onRow<string>(page, FOLDER, { kind: "shown" })).toBe("TaskChute/Goals")

  if (choosesFolders(await obsidianAppVersion(page))) {
    const search = settingsPage.locator(".suggestion-container.combobox input")
    const offered = settingsPage.locator(".suggestion-container.combobox .suggestion-item")

    // Typing saves nothing, and one that is not there can only be made.
    await folderRow(settingsPage).locator(".combobox-button-label").click()
    await search.fill("No such folder")
    await expect(offered).toHaveText(["Create folder “No such folder”"])
    expect((await settings(page)).folder).toBe("TaskChute/Goals")
    expect(savedFolder(vaultDir)).toBe("TaskChute/Goals")
    expect(fs.existsSync(path.join(vaultDir, "No such folder"))).toBe(false)
    await offered.click()
    await expect.poll(() => savedFolder(vaultDir)).toBe("No such folder")
    expect(fs.statSync(path.join(vaultDir, "No such folder")).isDirectory()).toBe(true)

    // One that is there is saved.
    await folderRow(settingsPage).locator(".combobox-button-label").click()
    await search.fill("TaskChute/Tasks")
    await expect(offered).toHaveText(["TaskChute/Tasks"])
    await offered.click()
    await expect.poll(async () => (await settings(page)).folder).toBe("TaskChute/Tasks")
    await expect.poll(() => savedFolder(vaultDir)).toBe("TaskChute/Tasks")
    await expect.poll(() => onRow<string>(page, FOLDER, { kind: "shown" })).toBe("TaskChute/Tasks")
    await expect(notices(page)).toHaveCount(0)
    await expect(notices(settingsPage)).toHaveCount(0)
    return
  }

  await expect.poll(() => onRow<string>(page, "Goal files location", { kind: "value" })).toBe(
    "TaskChute/Goals",
  )

  // Typing a folder that is not there, one character at a time.
  for (const partial of ["T", "Ta", "TaskChute/G", "TaskChute/Go"]) {
    await onRow(page, "Goal files location", { kind: "type", value: partial })
  }
  await expect.poll(() => onRow<string>(page, "Goal files location", { kind: "text" })).toContain(
    "Folder was not found: TaskChute/Go",
  )
  await expect(notices(page)).toHaveCount(0)
  expect((await settings(page)).folder).toBe("TaskChute/Goals")

  // A folder that is there is saved.
  await onRow(page, "Goal files location", { kind: "type", value: "TaskChute/Tasks" })
  await expect.poll(async () => (await settings(page)).folder).toBe("TaskChute/Tasks")
  await expect(notices(page)).toHaveCount(0)
})

test("with the folder taken out, goals ask for one, the notes stay, and turning goals on again fills it in", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const goal = "TaskChute/Goals/Get students.md"
  await createNotes(page, { [goal]: "---\nstatus: todo\n---\n" })
  const settingsPage = await openSettings(page)
  await expect.poll(() => onRow<boolean>(page, "Enable goal feature", { kind: "exists" })).toBe(true)
  await onRow(page, "Enable goal feature", { kind: "toggle" })
  await expect.poll(() => onRow<string>(page, FOLDER, { kind: "shown" })).toBe("TaskChute/Goals")

  if (choosesFolders(await obsidianAppVersion(page))) await folderRow(settingsPage).locator(".combobox-clear-button").click()
  else await onRow(page, FOLDER, { kind: "type", value: "" })
  await expect.poll(() => settings(page)).toEqual({ enabled: true, folder: null })
  await expect.poll(() => savedFolder(vaultDir)).toBeNull()
  await expect.poll(() => onRow<string>(page, FOLDER, { kind: "shown" })).not.toMatch(/TaskChute\/Goals|^no such row$/)
  expect(fs.existsSync(path.join(vaultDir, goal))).toBe(true)

  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-goal-tree`)
  await expect(page.getByText("Choose a folder for goal notes in the settings first.")).toBeVisible()

  await onRow(page, "Enable goal feature", { kind: "toggle" })
  await expect.poll(async () => (await settings(page)).enabled).toBe(false)
  await onRow(page, "Enable goal feature", { kind: "toggle" })
  await expect.poll(() => settings(page)).toEqual({ enabled: true, folder: "TaskChute/Goals" })
  await expect.poll(() => onRow<string>(page, FOLDER, { kind: "shown" })).toBe("TaskChute/Goals")
  expect(fs.existsSync(path.join(vaultDir, goal))).toBe(true)
})
