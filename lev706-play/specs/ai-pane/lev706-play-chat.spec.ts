import { expect, test } from "../../fixtures"
import { aiRuns, enableAiTasks } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { Scene } from "./lev706Play"

test.use({ language: "ja" })

// 3.2.0: the AI of a task is a chat in the right sidebar.
for (const [name, control] of [["left-open", false], ["control", true]] as const) {
  test(`chat ${name}`, async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const agent = writeFakeAgent(home!, { turns: [[reply("材料は3つあります。")]] })
    await enableAiTasks(obsidian.page, agent.cli)
    const scene = new Scene(obsidian.page, obsidian.vaultDir, name, () => agent.messages().length)
    await scene.setUp()
    await scene.press()
    await expect(obsidian.page.locator(".ai-chat__reply")).toContainText("材料は3つ", { timeout: 20_000 })
    await expect.poll(async () => (await aiRuns(obsidian.page)).map(({ status }) => status)).toEqual(["running"])
    await scene.look("day-1")
    if (control) await scene.press()
    await scene.pressOnTheNextDay()
  })
}
