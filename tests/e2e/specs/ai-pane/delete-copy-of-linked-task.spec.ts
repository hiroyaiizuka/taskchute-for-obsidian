import fs from "node:fs"
import path from "node:path"
import type { Locator, Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  aiRuns,
  completedTaskPaths,
  createLinkedPair,
  enableAiTasks,
  openTaskChute,
  showBoard,
  readRunningTaskPaths,
} from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-665. Deleting a copy that was never started used to delete the other side
// of the pair as well: its row, its record, the human task's note.

const ROWS = ".taskchute-view-root .task-item[data-instance-id]"

interface Row {
  id: string
  path: string
  state: "idle" | "running" | "done"
}

async function readRows(page: Page): Promise<Row[]> {
  return page.locator(ROWS).evaluateAll((items) =>
    items.map((item) => {
      const running = item.querySelector(".play-stop-button")?.classList.contains("stop")
      return {
        id: item.getAttribute("data-instance-id") ?? "",
        path: item.getAttribute("data-task-path") ?? "",
        state: item.classList.contains("completed") ? ("done" as const) : running ? ("running" as const) : ("idle" as const),
      }
    }),
  )
}

/** Everything a person can lose here, read until it has stayed the same for two seconds. */
async function settledPair(page: Page, vaultDir: string, humanPath: string) {
  const read = async () => ({
    rows: (await readRows(page)).map((row) => `${row.path} ${row.state}`).sort(),
    records: (await completedTaskPaths(vaultDir)).sort(),
    timers: (await readRunningTaskPaths(vaultDir)).sort(),
    aiRuns: await aiRuns(page),
    humanNote: fs.existsSync(path.join(vaultDir, humanPath)),
  })
  let last = await read()
  let since = Date.now()
  await expect
    .poll(async () => {
      const now = await read()
      if (JSON.stringify(now) !== JSON.stringify(last)) since = Date.now()
      last = now
      return Date.now() - since
    }, { timeout: 30_000 })
    .toBeGreaterThan(2_000)
  return last
}

async function rowOf(page: Page, taskPath: string, state: Row["state"]): Promise<Locator> {
  const find = async () => (await readRows(page)).find((row) => row.path === taskPath && row.state === state)?.id
  await expect.poll(find, { timeout: 30_000 }).toBeTruthy()
  return page.locator(`.taskchute-view-root .task-item[data-instance-id="${await find()}"]`)
}

async function chooseInMenu(page: Page, row: Locator, label: string): Promise<void> {
  await row.locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: label }).click()
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) })
}

test.describe("Delete a copy of a linked task that was never started", () => {
  const cases: Array<{ sees: string; copied: "human" | "ai"; state: "running" | "done" }> = [
    { sees: "deleting a copy of the human task leaves the finished AI task and its record", copied: "human", state: "done" },
    { sees: "deleting a copy of the human task leaves the AI at work", copied: "human", state: "running" },
    { sees: "deleting a copy of the AI task leaves the finished human task, its record and its note", copied: "ai", state: "done" },
  ]
  for (const { sees, copied, state } of cases) {
    test(sees, async ({ obsidian, home }, testInfo) => {
      const { page, vaultDir } = obsidian
      await enableAiTasks(page, writeFakeAgent(home!).cli)
      await showBoard(page, "mixed")
      const { humanPath, aiPath } = await createLinkedPair(page)
      await openTaskChute(page)

      await (await rowOf(page, humanPath, "idle")).locator(".play-stop-button").click()
      await rowOf(page, aiPath, "running")
      const human = await rowOf(page, humanPath, "running")
      await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: aiPath, status: "running" }])
      await settledPair(page, vaultDir, humanPath)
      // The chat stays open after the answer, so a person finishes the pair.
      if (state === "done") await human.locator(".play-stop-button").click()
      await rowOf(page, aiPath, state)
      await rowOf(page, humanPath, state)
      const before = await settledPair(page, vaultDir, humanPath)
      const both = [aiPath, humanPath].sort()
      expect(before).toMatchObject({
        rows: both.map((task) => `${task} ${state}`),
        records: state === "done" ? both : [],
        timers: state === "running" ? both : [],
        aiRuns: state === "done" ? [] : [{ taskPath: aiPath, status: "running" }],
        humanNote: true,
      })

      const copiedPath = copied === "human" ? humanPath : aiPath
      await chooseInMenu(page, await rowOf(page, copiedPath, state), "Duplicate task")
      const copy = await rowOf(page, copiedPath, "idle")
      await picture(page, testInfo, "1-copied")
      await chooseInMenu(page, copy, "Delete task")
      await page.locator(".modal-container .mod-warning").click()
      await expect(copy).toHaveCount(0)

      // Soft, so a build without the fix gets its pictures and goes on to the end.
      const after = await settledPair(page, vaultDir, humanPath)
      await picture(page, testInfo, "2-copy-deleted")
      expect.soft(after).toEqual(before)

      await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
      await openTaskChute(page)
      await rowOf(page, copiedPath, state)
      const again = await settledPair(page, vaultDir, humanPath)
      await picture(page, testInfo, "3-opened-again")
      expect.soft(again).toEqual(before)
    })
  }
})
