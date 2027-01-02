import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID } from "../../helpers/aiTask"

// beta.5 feedback ②: typing in a folder field piled up a "Folder was not
// found" notice per keystroke. Now a path that is not there is an error under
// the row and is not saved, and turning goals on fills in a folder.

type SettingsWindow = { setting: { open(): void; openTabById(id: string): void; activeTab?: { containerEl: HTMLElement } } }

async function openSettings(page: Page): Promise<void> {
  await page.evaluate((id) => {
    const setting = (window.app as unknown as SettingsWindow).setting
    setting.open()
    setting.openTabById(id)
  }, PLUGIN_ID)
}

type RowOp = { kind: "exists" } | { kind: "text" } | { kind: "value" } | { kind: "toggle" } | { kind: "type"; value: string }

/** Reads or works the settings row named `name`, in whichever window holds the settings. */
function onRow<T>(page: Page, name: string, op: RowOp): Promise<T> {
  return page.evaluate(
    ([rowName, rowOp]) => {
      const root = (window.app as unknown as SettingsWindow).setting.activeTab?.containerEl
      const row = Array.from(root?.querySelectorAll<HTMLElement>(".setting-item") ?? []).find(
        // The hidden folder-choice dropdown shares the goal input's label.
        (el) => el.querySelector(".setting-item-name")?.textContent?.trim() === rowName &&
          el.getClientRects().length > 0 &&
          (rowOp.kind === "exists" || rowOp.kind === "toggle" || !!el.querySelector("input")),
      )
      const input = row?.querySelector("input") ?? null
      switch (rowOp.kind) {
        case "exists":
          return !!row
        case "text":
          return row?.textContent ?? ""
        case "value":
          return input?.value ?? ""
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

const notices = (page: Page) => page.locator(".notice", { hasText: "not found" })

test("turning goals on fills in a folder, and a half-typed folder is an error under the row, not a notice", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await openSettings(page)

  await expect.poll(() => onRow<boolean>(page, "Enable goal feature", { kind: "exists" })).toBe(true)
  await onRow(page, "Enable goal feature", { kind: "toggle" })
  await expect.poll(() => settings(page)).toEqual({ enabled: true, folder: "TaskChute/Goals" })
  expect(fs.statSync(path.join(vaultDir, "TaskChute", "Goals")).isDirectory()).toBe(true)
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
