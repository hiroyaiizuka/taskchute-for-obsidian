import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { aiRuns, enableAiTasks, writeNodeCli } from "../../helpers/aiTask"
import { Scene } from "./lev706Play"

test.use({ language: "ja" })

// 3.1.13: the AI of a task is a terminal under the list.
for (const [name, control] of [["left-open", false], ["control", true]] as const) {
  test(`terminal ${name}`, async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const starts = path.join(home!, "starts.txt")
    fs.writeFileSync(starts, "")
    // Says its answer and waits at its prompt, as an AI does in a terminal. `--version` and the like are not a start.
    const cli = writeNodeCli(path.join(home!, "cli"), "claude", [
      `if (process.argv.length > 3) require("node:fs").appendFileSync(${JSON.stringify(starts)}, "start\\n")`,
      `console.log("材料は3つあります。")`,
      `if (process.argv.length > 3) setInterval(() => {}, 60_000)`,
    ].join("\n"))
    await enableAiTasks(obsidian.page, cli, "terminal")
    const scene = new Scene(obsidian.page, obsidian.vaultDir, name, () => fs.readFileSync(starts, "utf8").split("start").length - 1)
    await scene.setUp()
    await scene.press()
    await expect.poll(async () => (await aiRuns(obsidian.page)).map(({ status }) => status), { timeout: 20_000 }).toEqual(["running"])
    await expect.poll(() => fs.readFileSync(starts, "utf8"), { timeout: 20_000 }).toContain("start")
    await scene.look("day-1", { wait: 1_000 })
    if (control) await scene.press()
    await scene.pressOnTheNextDay()
  })
}
