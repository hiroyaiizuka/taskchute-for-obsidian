import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { reindexVault } from "../../helpers/vault"

// LEV-627: the open list shows task notes made, edited or removed outside it
// (by hand, by tco, by a sync) without being opened again.

function writeNote(vaultDir: string, notePath: string, fields: string[]): void {
  const file = path.join(vaultDir, notePath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, ["---", ...fields, "---", "", "# Note", ""].join("\n"))
}

/** Waits until Obsidian has read the notes, so the list opened next has them. */
async function waitForIndexed(page: Page, notePaths: string[]): Promise<void> {
  await page.waitForFunction((paths) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: unknown } | null }
    }
    return paths.every((p) => !!app.metadataCache.getCache(p)?.frontmatter)
  }, notePaths)
}

async function reopenTaskChute(page: Page): Promise<void> {
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
  await openTaskChute(page)
}

const rowName = (page: Page, notePath: string) => taskRow(page, notePath).locator(".task-name")

test.describe("See task notes made, edited or removed outside the open list", () => {
  test("a task note written into the vault folder from outside Obsidian appears in the open list, and is still there after reopening it", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await reindexVault(page)
    await openTaskChute(page)
    const today = await todayKey(page)
    const notePath = `${TASK_FOLDER}/Call the bank.md`

    writeNote(vaultDir, notePath, ["tags:", "  - task", `target_date: "${today}"`])

    await expect(rowName(page, notePath)).toHaveText("Call the bank")
    await reopenTaskChute(page)
    await expect(rowName(page, notePath)).toHaveText("Call the bank")
  })

  test("a task note made through the vault, as a sync makes it, appears in the open list", async ({ obsidian }) => {
    const { page } = obsidian
    await reindexVault(page)
    await openTaskChute(page)
    const today = await todayKey(page)
    const notePath = `${TASK_FOLDER}/Synced task.md`

    await page.evaluate(
      async ([folder, file, data]) => {
        const vault = window.app.vault as unknown as {
          getAbstractFileByPath(path: string): unknown
          createFolder(path: string): Promise<unknown>
          create(path: string, data: string): Promise<unknown>
        }
        if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
        await vault.create(file, data)
      },
      [TASK_FOLDER, notePath, ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""].join("\n")] as const,
    )

    await expect(rowName(page, notePath)).toHaveText("Synced task")
  })

  test("a task note's name and time edited outside Obsidian change its row in the open list", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await reindexVault(page)
    const today = await todayKey(page)
    const notePath = `${TASK_FOLDER}/Write report.md`
    writeNote(vaultDir, notePath, ["tags:", "  - task", `target_date: "${today}"`])
    await waitForIndexed(page, [notePath])
    await openTaskChute(page)
    await expect(rowName(page, notePath)).toHaveText("Write report")
    await expect(taskRow(page, notePath)).toHaveAttribute("data-slot", "none")

    writeNote(vaultDir, notePath, [
      "tags:",
      "  - task",
      `target_date: "${today}"`,
      'title: "Write the annual report"',
      'scheduled_time: "23:00"',
      "estimatedMinutes: 45",
    ])

    await expect(rowName(page, notePath)).toHaveText("Write the annual report")
    await expect(taskRow(page, notePath)).toHaveAttribute("data-slot", "16:00-0:00")
  })

  test("a task note removed outside Obsidian leaves the open list", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await reindexVault(page)
    const today = await todayKey(page)
    const kept = `${TASK_FOLDER}/Write report.md`
    const removed = `${TASK_FOLDER}/Call the bank.md`
    writeNote(vaultDir, kept, ["tags:", "  - task", `target_date: "${today}"`])
    writeNote(vaultDir, removed, ["tags:", "  - task", `target_date: "${today}"`])
    await waitForIndexed(page, [kept, removed])
    await openTaskChute(page)
    await expect(rowName(page, removed)).toHaveText("Call the bank")

    fs.unlinkSync(path.join(vaultDir, removed))

    await expect(taskRow(page, removed)).toHaveCount(0)
    await expect(rowName(page, kept)).toHaveText("Write report")
  })

  const ERRANDS = `${TASK_FOLDER}/Errands`
  const CHORES = `${TASK_FOLDER}/Chores`
  const moved = (notePath: string) => notePath.replace(`${ERRANDS}/`, `${CHORES}/`)

  async function openWithErrands(page: Page, vaultDir: string): Promise<{ kept: string; inside: string[] }> {
    await reindexVault(page)
    const today = await todayKey(page)
    const kept = `${TASK_FOLDER}/Write report.md`
    const inside = [`${ERRANDS}/Buy stamps.md`, `${ERRANDS}/Post the parcel.md`]
    for (const notePath of [kept, ...inside]) {
      writeNote(vaultDir, notePath, ["tags:", "  - task", `target_date: "${today}"`])
    }
    await waitForIndexed(page, [kept, ...inside])
    await openTaskChute(page)
    for (const notePath of inside) await expect(taskRow(page, notePath)).toHaveCount(1)
    return { kept, inside }
  }

  async function trashInObsidian(page: Page, folder: string): Promise<void> {
    await page.evaluate(async (target) => {
      const app = window.app as unknown as {
        vault: { getAbstractFileByPath(path: string): unknown }
        fileManager: { trashFile(file: unknown): Promise<void> }
      }
      await app.fileManager.trashFile(app.vault.getAbstractFileByPath(target))
    }, folder)
  }

  async function renameInObsidian(page: Page, from: string, to: string): Promise<void> {
    await page.evaluate(async ([source, target]) => {
      const app = window.app as unknown as {
        vault: { getAbstractFileByPath(path: string): unknown }
        fileManager: { renameFile(file: unknown, newPath: string): Promise<void> }
      }
      await app.fileManager.renameFile(app.vault.getAbstractFileByPath(source), target)
    }, [from, to] as const)
  }

  test("a task note renamed in Obsidian, edited, and renamed back shows its name edited back in the open list", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await reindexVault(page)
    const today = await todayKey(page)
    const notePath = `${TASK_FOLDER}/Write report.md`
    const away = `${TASK_FOLDER}/Write the report.md`
    const titled = (title: string) => ["tags:", "  - task", `target_date: "${today}"`, `title: "${title}"`]
    writeNote(vaultDir, notePath, titled("Quarterly report"))
    await waitForIndexed(page, [notePath])
    await openTaskChute(page)
    await expect(rowName(page, notePath)).toHaveText("Quarterly report")

    await renameInObsidian(page, notePath, away)
    await expect(rowName(page, away)).toHaveText("Quarterly report")
    writeNote(vaultDir, away, titled("Annual report"))
    await expect(rowName(page, away)).toHaveText("Annual report")
    await renameInObsidian(page, away, notePath)
    await expect(rowName(page, notePath)).toHaveText("Annual report")

    writeNote(vaultDir, notePath, titled("Quarterly report"))

    await expect(rowName(page, notePath)).toHaveText("Quarterly report")
  })

  test("a folder of task notes removed outside Obsidian takes its rows out of the open list", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const { kept, inside } = await openWithErrands(page, vaultDir)

    fs.rmSync(path.join(vaultDir, ERRANDS), { recursive: true })

    for (const notePath of inside) await expect(taskRow(page, notePath)).toHaveCount(0)
    await expect(rowName(page, kept)).toHaveText("Write report")
  })

  test("a folder of task notes deleted in Obsidian takes its rows out of the open list", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const { kept, inside } = await openWithErrands(page, vaultDir)

    await trashInObsidian(page, ERRANDS)

    for (const notePath of inside) await expect(taskRow(page, notePath)).toHaveCount(0)
    await expect(rowName(page, kept)).toHaveText("Write report")
  })

  test("a folder of task notes renamed outside Obsidian keeps its rows in the open list, at their new place", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const { inside } = await openWithErrands(page, vaultDir)

    fs.renameSync(path.join(vaultDir, ERRANDS), path.join(vaultDir, CHORES))

    for (const notePath of inside) {
      await expect(taskRow(page, notePath)).toHaveCount(0)
      await expect(taskRow(page, moved(notePath))).toHaveCount(1)
    }
  })

  test("a folder of task notes renamed in Obsidian keeps its rows in the open list, at their new place", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const { inside } = await openWithErrands(page, vaultDir)

    await renameInObsidian(page, ERRANDS, CHORES)

    for (const notePath of inside) {
      await expect(taskRow(page, notePath)).toHaveCount(0)
      await expect(taskRow(page, moved(notePath))).toHaveCount(1)
    }
  })
})
