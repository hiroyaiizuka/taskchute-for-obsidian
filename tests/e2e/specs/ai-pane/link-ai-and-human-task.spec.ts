import { expect, test } from "../../fixtures"
import {
  aiRunLogStatuses,
  aiRuns,
  completedTaskPaths,
  createLinkedPair,
  enableAiTasks,
  openTaskChute,
  showBoard,
  readRunningTaskPaths,
  rowState,
  taskRow,
} from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"

// #183: a human task and the AI routine linked to it through `obsidian_sync`
// move together, with the real AiTaskManager talking to a stand-in for Claude Code.

test.describe("human task and linked AI routine", () => {
  async function setUp(
    obsidian: { page: import("@playwright/test").Page },
    home: string,
  ) {
    const { page } = obsidian
    await enableAiTasks(page, writeFakeAgent(home).cli)
    await showBoard(page, "mixed")
    const pair = await createLinkedPair(page)
    await openTaskChute(page)
    const human = taskRow(page, pair.humanPath)
    const ai = taskRow(page, pair.aiPath)
    await expect(human).toBeVisible()
    await expect(ai).toBeVisible()
    expect(await rowState(human)).toBe("idle")
    expect(await rowState(ai)).toBe("idle")
    return { ...pair, human, ai }
  }

  test("starting and stopping the human task drives the AI routine", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const { human, ai, humanPath, aiPath } = await setUp(obsidian, home!)

    await human.locator(".play-stop-button").click()

    await expect.poll(() => rowState(ai)).toBe("running")
    expect(await rowState(human)).toBe("running")
    await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: aiPath, status: "running" }])
    await expect
      .poll(async () => (await readRunningTaskPaths(vaultDir)).sort())
      .toEqual([aiPath, humanPath].sort())

    await human.locator(".play-stop-button").click()

    await expect.poll(() => rowState(human)).toBe("done")
    await expect.poll(() => rowState(ai)).toBe("done")
    await expect.poll(() => aiRunLogStatuses(vaultDir)).toEqual({ [aiPath]: "stopped" })
    await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([])
    await expect.poll(async () => (await completedTaskPaths(vaultDir)).sort()).toEqual([aiPath, humanPath].sort())
  })

  test("starting the AI routine and closing its run drives the human task", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const { human, ai, humanPath, aiPath } = await setUp(obsidian, home!)

    await ai.locator(".play-stop-button").click()

    await expect.poll(() => rowState(human)).toBe("running")
    expect(await rowState(ai)).toBe("running")
    await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: aiPath, status: "running" }])
    await expect
      .poll(async () => (await readRunningTaskPaths(vaultDir)).sort())
      .toEqual([aiPath, humanPath].sort())

    // × on the chat in the list asks first, then ends the chat and the timers.
    await page.locator(".ai-chat__back").click()
    await page.locator(".ai-chat__row", { hasText: "AI review" }).getByRole("button", { name: "Stop and close" }).click()
    await page.locator(".modal-container .taskchute-confirm-modal").getByRole("button", { name: "Stop and close" }).click()

    await expect.poll(() => rowState(ai)).toBe("done")
    await expect.poll(() => rowState(human)).toBe("done")
    await expect.poll(() => aiRunLogStatuses(vaultDir)).toEqual({ [aiPath]: "stopped" })
    await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([])
    await expect.poll(async () => (await completedTaskPaths(vaultDir)).sort()).toEqual([aiPath, humanPath].sort())
  })

  test("the AI finishing its answer leaves both tasks running until the person stops them", async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const { human, ai, humanPath, aiPath } = await setUp(obsidian, home!)

    await human.locator(".play-stop-button").click()
    await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: aiPath, status: "running" }])
    await page.locator(".ai-board-view-switch").waitFor()
    await expect.poll(async () => (await readRunningTaskPaths(vaultDir)).sort()).toEqual([aiPath, humanPath].sort())
    // Only waiting can show that the answer ends nothing.
    await page.waitForTimeout(2_000)
    expect([await rowState(human), await rowState(ai)]).toEqual(["running", "running"])
  })
})
