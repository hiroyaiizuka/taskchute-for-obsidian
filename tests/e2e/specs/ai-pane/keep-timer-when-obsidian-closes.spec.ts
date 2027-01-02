import path from "node:path"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  TASK_FOLDER,
  aiRuns,
  completedTaskPaths,
  createLinkedPair,
  enableAiTasks,
  openTaskChute,
  readRunningTaskPaths,
  rowState,
  showBoard,
  taskRow,
} from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"

// LEV-540: closing Obsidian ends the AI, not the timers of its task and of the
// human task linked to it.

test.describe("Keep the timer of an AI task when Obsidian closes", () => {
  for (const [how, killed] of [["closed", false], ["killed", true]] as const) {
    test(`Obsidian ${how} in the middle of a reply and opened again still times the task and its AI, and the human stop ends both`, async ({ obsidian, home }) => {
      test.setTimeout(180_000)
      const agent = writeFakeAgent(home!, { turns: [[reply("One."), "until-stopped"], [reply("Two.")]] })
      await enableAiTasks(obsidian.page, agent.cli)
      await showBoard(obsidian.page, "mixed")
      const { humanPath, aiPath } = await createLinkedPair(obsidian.page)
      const starts = async () => {
        const timers = await readJsonFile<{ taskPath: string; startTime: string }[]>(
          path.join(obsidian.vaultDir, "TaskChute", "Logs", "running-task.json"),
        )
        return Object.fromEntries(timers.map(({ taskPath, startTime }) => [taskPath, startTime]))
      }
      const states = async () => [await rowState(taskRow(obsidian.page, humanPath)), await rowState(taskRow(obsidian.page, aiPath))]
      await openTaskChute(obsidian.page)
      await taskRow(obsidian.page, humanPath).locator(".play-stop-button").click()
      await expect(obsidian.page.locator(".ai-chat__reply")).toHaveText("One.", { timeout: 20_000 })
      await expect.poll(async () => Object.keys(await starts()).sort()).toEqual([aiPath, humanPath].sort())
      const before = await starts()

      await obsidian.reopen({ killed })
      const { page } = obsidian
      await enableAiTasks(page, agent.cli)
      await showBoard(page, "mixed")
      await openTaskChute(page)
      await expect.poll(states, { timeout: 20_000 }).toEqual(["running", "running"])
      expect(await starts()).toEqual(before)

      // What a killed Obsidian had not written down yet may be missing from its chats.
      if (!killed) {
        await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: aiPath, status: "interrupted" }])
        await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
        await page.locator(".ai-chat__row[data-run]", { hasText: "AI review" }).click()
        await page.getByRole("button", { name: "Continue", exact: true }).click()
        await expect(page.locator(".ai-chat__reply").last()).toHaveText("Two.", { timeout: 20_000 })
        await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: aiPath, status: "running" }])
        expect(await starts()).toEqual(before)
      }

      await taskRow(page, humanPath).locator(".play-stop-button").click()
      await expect.poll(states).toEqual(["done", "done"])
      await expect.poll(starts).toEqual({})
      expect((await completedTaskPaths(obsidian.vaultDir)).sort()).toEqual([aiPath, humanPath].sort())
    })
  }

  test("the human task renamed before Obsidian closed still ends its AI once that was gone on with", async ({ obsidian, home }) => {
    test.setTimeout(180_000)
    const agent = writeFakeAgent(home!, { turns: [[reply("One."), "until-stopped"], [reply("Two.")]] })
    await enableAiTasks(obsidian.page, agent.cli)
    await showBoard(obsidian.page, "mixed")
    const { humanPath, aiPath } = await createLinkedPair(obsidian.page)
    const renamedPath = `${TASK_FOLDER}/Send report.md`
    const timed = async () => (await readRunningTaskPaths(obsidian.vaultDir)).sort()
    const states = async () => [await rowState(taskRow(obsidian.page, renamedPath)), await rowState(taskRow(obsidian.page, aiPath))]
    await openTaskChute(obsidian.page)
    await taskRow(obsidian.page, humanPath).locator(".play-stop-button").click()
    await expect(obsidian.page.locator(".ai-chat__reply")).toHaveText("One.", { timeout: 20_000 })
    await obsidian.page.evaluate(async ([from, to]) => {
      const app = window.app as unknown as {
        vault: { getAbstractFileByPath(path: string): unknown }
        fileManager: { renameFile(file: unknown, path: string): Promise<void> }
      }
      await app.fileManager.renameFile(app.vault.getAbstractFileByPath(from), to)
    }, [humanPath, renamedPath] as const)
    await expect.poll(timed).toEqual([aiPath, renamedPath].sort())

    await obsidian.reopen()
    const { page } = obsidian
    await enableAiTasks(page, agent.cli)
    await showBoard(page, "mixed")
    await openTaskChute(page)
    await expect.poll(states, { timeout: 20_000 }).toEqual(["running", "running"])
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await page.locator(".ai-chat__row[data-run]", { hasText: "AI review" }).click()
    await page.getByRole("button", { name: "Continue", exact: true }).click()
    await expect(page.locator(".ai-chat__reply").last()).toHaveText("Two.", { timeout: 20_000 })
    await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: aiPath, status: "running" }])

    await taskRow(page, renamedPath).locator(".play-stop-button").click()
    await expect.poll(states).toEqual(["done", "done"])
    await expect.poll(timed).toEqual([])
    await expect.poll(async () => (await aiRuns(page)).filter(({ status }) => status === "running")).toEqual([])
    expect((await completedTaskPaths(obsidian.vaultDir)).sort()).toEqual([aiPath, renamedPath].sort())
  })

  test("the × of the chat's tab ends what Obsidian left timed, without a question", async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const agent = writeFakeAgent(home!, { turns: [[reply("One.")]] })
    await enableAiTasks(obsidian.page, agent.cli)
    await showBoard(obsidian.page, "mixed")
    const { humanPath, aiPath } = await createLinkedPair(obsidian.page)
    await openTaskChute(obsidian.page)
    await taskRow(obsidian.page, humanPath).locator(".play-stop-button").click()
    await expect(obsidian.page.locator(".ai-chat__reply")).toHaveText("One.", { timeout: 20_000 })

    await obsidian.reopen()
    const { page } = obsidian
    await enableAiTasks(page, agent.cli)
    await showBoard(page, "mixed")
    await openTaskChute(page)
    const states = async () => [await rowState(taskRow(page, humanPath)), await rowState(taskRow(page, aiPath))]
    await expect.poll(states, { timeout: 20_000 }).toEqual(["running", "running"])
    await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
    await page.locator(".ai-chat__row[data-run]", { hasText: "AI review" }).click()
    await page.locator(".ai-chat__open-tab", { hasText: "AI review" }).locator(".ai-chat__open-tab-close").click()
    await expect.poll(states).toEqual(["done", "done"])
    await expect(page.locator(".taskchute-confirm-modal")).toHaveCount(0)
    await expect(page.locator(".ai-chat__open-tab"), "only an empty chat is left").toHaveText(["New chat"])
    expect((await completedTaskPaths(obsidian.vaultDir)).sort()).toEqual([aiPath, humanPath].sort())
  })
})
