import fs from "node:fs"
import { test, expect } from "../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, todayKey, taskRow, writeNodeCli, aiRuns } from "../helpers/aiTask"

const before = process.env.PHASE === "before"
const inbox = "TaskChute/AI/Items"
const first = inbox + "/q-7a.md"
const ask = [
  "---", "schemaVersion: 1", "itemId: q-7a", "kind: question", "status: needs_you",
  'createdAt: "2026-12-21T00:00:00Z"', "dedupeKey: opaque",
  "question: 動画の一覧はどの形式で作りますか？", 'options: ["CSV（タイトル,再生数）", "Markdown の表"]',
  "taskId: tc-task-abc12345", "runId: ai-run-42", "project: Projects/Studio.md", "recommend: Markdown の表",
  "---", "Keep the original text.", "",
].join("\n")
const second = ask.replace("q-7a", "q-7b").replace("ai-run-42", "ai-run-43").replace("opaque", "another")
const done = ask.replace("needs_you", 'done\nanswer: Markdown の表\nansweredAt: "2026-12-21T00:01:00Z"\nansweredVia: ui')
const canceled = second.replace("needs_you", "canceled")
for (const language of ["ja", "en"] as const) {
  test.describe(language, () => {
    const ja = language === "ja"
    const title = ja ? "動画の企画" : "Video planning"
    const task = ja ? "構成案を確認する" : "Review outline"
    const human = ja ? "撮影日を決める" : "Schedule recording"
    const project = "---\ntitle: " + title + "\nstatus: in-progress\ngoal: \"[[Launch]]\"\n---\n"
    test.use({ language, isolatedHome: true, seedVault: {
      "Goals/Launch.md": "---\ntitle: " + (ja ? "動画を公開する" : "Publish the video") + "\nstatus: in-progress\n---\n",
      "Projects/Studio.md": project, [first]: ask,
    } })
    test("real plugin navigation", async ({ obsidian, home }, info) => {
      test.setTimeout(90000)
      const { page, vaultDir } = obsidian
      expect(home).toBeTruthy()
      const shot = async (name: string) => {
        await page.waitForTimeout(260)
        await page.screenshot({ path: "shots/" + language + "-" + name + ".png" })
      }
      let frame = 0
      const capture = () => shot("frame-" + String(++frame).padStart(2, "0"))
      const click = async (selector: string) => {
        const target = page.locator(selector)
        await target.focus({timeout: 5000})
        await target.hover()
        await target.evaluate(el => el.style.outline = "3px solid #ea932f")
        await capture()
        await target.evaluate(el => el.style.removeProperty("outline"))
        await target.click({ timeout: 5000 })
      }
      const read = (file: string) => fs.readFileSync(vaultDir + "/" + file, "utf8")
      const put = async (path: string, content: string) => page.evaluate(async ([p, data]) => {
        const vault = window.app.vault as any
        const file = vault.getAbstractFileByPath(p)
        if (file) await vault.modify(file, data)
        else await vault.create(p, data)
      }, [path, content])
      const taskPath = TASK_FOLDER + "/" + task + ".md"
      const humanPath = TASK_FOLDER + "/" + human + ".md"
      const today = ".taskchute-view-root"
      const tree = ".goal-tree-view__header"
      const center = ".tc-center"
      const badge = (root: string) => page.locator(root + " .tc-waiting")
      await page.setViewportSize({width: 1140, height: 740})
      await page.evaluate(async ([id, folder]) => {
        const app = window.app as any
        app.workspace.leftSplit?.collapse()
        app.workspace.rightSplit?.collapse()
        Object.assign(app.plugins.plugins[id].settings, {goalFeatureEnabled: true, goalsFolder: "Goals", projectsFolder: "Projects"})
        if (!app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder)
      }, [PLUGIN_ID, TASK_FOLDER])
      const date = await todayKey(page)
      const fields = "---\ntags: [task]\ntarget_date: \"" + date + "\"\nproject_path: Projects/Studio.md\n"
      await put(humanPath, fields + "---\n")
      await put(taskPath, fields + "ai_task: true\nai_task_host: claude\n---\n## Prompt\nReview the outline.\n")
      await page.waitForFunction(p => !!(window.app as any).metadataCache.getCache(p)?.frontmatter, taskPath)
      const command = (key: string) => page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":" + key)
      await command("open-taskchute-view")
      await expect(taskRow(page, humanPath)).toBeVisible()
      await expect(taskRow(page, taskPath)).toBeVisible()
      if (!before) {
        await page.locator(today + " .tc-center-button").press("Enter")
        await expect(page.locator(".tc-center-message")).toContainText("Pro")
        await expect(page.locator(".tc-center-run")).toHaveCount(0)
        await shot("restricted")
        await page.locator(center + " .tc-screen-down").click()
      }
      const report = info.outputPath("bin", "session.jsonl")
      const state = () => JSON.parse(fs.readFileSync(report, "utf8").split("\n").at(-2)!)
      const cli = writeNodeCli(info.outputPath("bin"), "session", String.raw`
        if (!process.stdin.isTTY) process.exit(0)
        process.stdin.setRawMode(true)
        let value = ""
        const file = require("node:path").join(__dirname, "session.jsonl")
        const query = "\x1b[8$p\x1b[?1007$p"
        const record = () => require("node:fs").appendFileSync(file, JSON.stringify({
          grid: [process.stdout.columns, process.stdout.rows],
          replies: value.match(/\x1b\[\??\d+;\d+\$y/g) || [],
          pasted: value.includes("paste-check"),
        }) + "\n")
        process.stdout.on("resize", record)
        let connected = false
        let returned = false
        process.stdin.on("data", chunk => {
          value += chunk.toString()
          record()
          if (!connected && value.includes("ping")) {
            connected = true
            console.log("Session connected")
            process.stdout.write(query)
          }
          if (!returned && value.includes("back")) {
            returned = true
            process.stdout.write(query)
          }
        })
        record()
        console.log("Outline review / Studio")
        process.stdout.write(query)
      `)
      await enableAiTasks(page, cli, "terminal")
      const boards = page.locator(".ai-board-view-switch__segment")
      await expect(boards).toHaveCount(before ? 3 : 2)
      if (!before) {
        await expect(badge(today)).toHaveText("1")
        await expect(taskRow(page, taskPath)).toHaveCount(0)
      }
      await shot("today")
      if (before) {
        await command("open-goal-tree")
        await expect(page.locator(tree)).toBeVisible()
        await shot("tree")
        expect(read(first)).toBe(ask)
        return
      }
      await capture()
      await click(".ai-board-view-switch__segment[data-view=ai]")
      await expect(taskRow(page, taskPath)).toBeVisible()
      await capture()
      await taskRow(page, taskPath).locator(".play-stop-button").click()
      await expect(page.locator(today + " .xterm-rows").first()).toContainText("Outline review")
      const pair = ["\x1b[8;0$y", "\x1b[?1007;0$y"]
      await expect.poll(() => state().replies).toEqual(pair)
      await page.waitForTimeout(350)
      const todayGrid = state().grid
      await click(today + " .tc-center-button")
      await expect(page.locator(".tc-center-group", {hasText: title}).locator("button")).toHaveText(task)
      await capture()
      await click(".tc-center-run")
      const terminal = page.locator(center + " .xterm-rows").first()
      await expect(terminal).toContainText("Outline review")
      await page.locator(center + " .xterm").first().click()
      await page.waitForTimeout(350)
      expect(state().replies).toEqual(pair)
      const centerGrid = state().grid
      expect(centerGrid).not.toEqual(todayGrid)
      await page.keyboard.type("ping")
      await expect.poll(() => state().replies).toEqual([...pair, ...pair])
      await page.locator(center + " .xterm textarea").first().evaluate(el => {
        const clipboardData = new DataTransfer()
        clipboardData.setData("text/plain", "paste-check")
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }))
      })
      await expect.poll(() => state().pasted).toBe(true)
      await expect(terminal).toContainText("Session connected")
      await shot("center")
      await capture()
      await click(center + " .tc-screen-up")
      await expect(badge(tree)).toHaveText("1")
      await shot("tree")
      await capture()
      const other = inbox + "/q-7b.md"
      await put(other, second)
      await expect(badge(tree)).toHaveText("2")
      await expect(badge(today)).toHaveText("2")
      await capture()
      expect(read(first)).toBe(ask)
      expect(read(other)).toBe(second)
      await put(first, done)
      await expect(badge(tree)).toHaveText("1")
      await capture()
      await put(other, canceled)
      await expect(badge(tree)).toHaveText("0")
      await capture()
      await click(tree + " .tc-center-button")
      await expect(terminal).toContainText("Session connected")
      await capture()
      await click(center + " .tc-screen-down")
      await expect(badge(today)).toHaveText("0")
      await expect(taskRow(page, taskPath)).toBeVisible()
      await capture()
      await page.locator(today + " .xterm").first().click()
      await expect.poll(() => state().grid).toEqual(todayGrid)
      await page.keyboard.type("back")
      await expect.poll(() => state().replies).toEqual([...pair, ...pair, ...pair])
      await page.waitForTimeout(350)
      expect(state().replies).toHaveLength(6)
      console.log(language, "Today / Center / Today", todayGrid, centerGrid, state().grid, "6 queries, 6 replies, synthetic paste received")
      await page.setViewportSize({width: 390, height: 800})
      const check = async (root: string) => {
        const frame = page.locator(root)
        await expect(frame).toBeVisible()
        expect(await frame.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      }
      await check(".top-bar-container")
      await shot("narrow-today")
      await page.locator(today + " .tc-screen-up").click()
      await check(tree)
      await shot("narrow-tree")
      await page.locator(tree + " .tc-center-button").click()
      await check(center)
      await shot("narrow-center")
      expect(await aiRuns(page)).toEqual([{taskPath, status: "running"}])
      expect(read(first)).toBe(done)
      expect(read(other)).toBe(canceled)
      expect(read("Projects/Studio.md")).toBe(project)
      expect(fs.readdirSync(vaultDir + "/" + inbox).sort()).toEqual(["q-7a.md", "q-7b.md"])
      console.log(language, "verified disk contents, 1 -> 2 -> 1 -> 0, single live session after round trip")
    })
  })
}
