import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { writeFileSync } from "node:fs"
import { test, expect } from "../../fixtures"
import { enableAiTasks, PLUGIN_ID } from "../../helpers/aiTask"
import { makeBot, botView, runNotes } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

test.use({ language: "ja", isolatedHome: true })
const mouse = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()
const before = process.env.PHASE === "before"
const question = "よくある質問を今週まとめますか？"
for (const action of ["patrol", "answer"]) {
  test("Ten runs then " + action, async ({ obsidian, home }) => {
    const { page, vaultDir } = obsidian
    const win = mouse("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
    expect(win).toMatch(/^\d+$/)
    mouse("windowmove", win, "0", "0", "windowsize", win, "1440", "900", "windowfocus", win)
    const patrol = action === "patrol"
    const response = patrol
      ? { cards: [{ target: "T1", question, reason: "講座ページの更新に向けて", options: ["今週", "来週"] }], suggestions: [] }
      : { answers: [{ item: "A1", reply: "今週まとめると覚えました。", date: null }] }
    const agent = writeFakeAgent(home!, { turns: [[{ waitMs: 850 }, reply(JSON.stringify(response))]] })
    await enableAiTasks(page, agent.cli)
    await page.evaluate(() => window.app.saveLocalStorage("taskchute-plus.bot-widths.v1", { side: 488 }))
    await makeBot(page)
    await page.evaluate(async ({ id, question, patrol }) => {
      const { store } = (window.app.plugins.plugins[id] as any).bots
      const bot = store.bots[0]
      for (let i = 1; i <= 10; i++) {
        await store.addRun(bot, { kind: "patrol", name: "見回り（本日" + i + "回目）", status: "done", skipped: null })
      }
      if (!patrol) {
        await store.addItem({ bot: bot.id, question, options: ["今週", "来週"], reason: "講座ページの更新に向けて", dedupeKey: "stalled:Course" })
        await store.reload()
      }
    }, { id: PLUGIN_ID, question, patrol })
    const side = botView(page).locator(".bot-view__side")
    const run = side.locator(".bot-run")
    const card = side.locator(".bot-card")
    const counter = side.locator(".bot-runs-today")
    await expect(run).toContainText("本日10回目")
    await expect(card).toHaveCount(patrol ? 0 : 1)
    await expect(counter).toHaveCount(before ? 1 : 0)
    if (before) await expect(counter).toContainText("10 / 10")
    const snapshot = async () => ({
      files: runNotes(vaultDir), prompts: agent.messages().length, counter: await counter.allTextContents(),
      last: await run.innerText(), cards: await card.allTextContents(),
      state: await page.evaluate(id => {
        const { store } = (window.app.plugins.plugins[id] as any).bots
        const bot = store.bots[0]
        const rows = store.runs(bot.id)
        return { today: rows.filter(r => new Date(r.startedAt).toDateString() === new Date().toDateString() && r.status === "done").length,
          status: rows[0].status, skipped: rows[0].skipped, items: store.items(bot.id).map(i => i.status) }
      }, PLUGIN_ID)
    })
    await page.waitForTimeout(700)
    const initial = await snapshot()
    expect(initial).toMatchObject({ files: 10, prompts: 0, state: { today: 10 } })
    const rect = (await side.boundingBox())!
    const screen = await page.evaluate(() => ({ x: window.screenX, y: window.screenY + window.outerHeight - window.innerHeight }))
    const width = Math.floor(rect.width / 2) * 2
    const height = Math.min(640, Math.floor(rect.height / 2) * 2)
    const clip = { x: Math.floor(rect.x), y: Math.floor(rect.y), width, height }
    const base = "evidence/" + (before ? "before" : "after") + "-" + action
    const shot = (state: string) => page.screenshot({ path: base + "-" + state + ".png", clip })
    const click = async (locator: typeof run) => {
      await expect(locator).toBeVisible()
      const r = (await locator.boundingBox())!
      mouse("mousemove", String(Math.round(screen.x + r.x + r.width / 2)), String(Math.round(screen.y + r.y + r.height / 2)))
      await page.waitForTimeout(420)
      mouse("mousedown", "1")
      await page.waitForTimeout(160)
      mouse("mouseup", "1")
    }
    mouse("mousemove", "0", "0")
    await shot("start")
    const video = spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1", "-framerate", "24", "-video_size", width + "x" + height, "-i", process.env.DISPLAY + "+" + (screen.x + clip.x) + "," + (screen.y + clip.y), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-crf", "15", "-movflags", "+faststart", base + ".mp4"], { stdio: ["pipe","ignore","inherit"] })
    const closed = once(video, "close")
    try {
      await page.waitForTimeout(1300)
      if (patrol) {
        await click(side.locator('[data-job="patrol"] button'))
        const item = page.locator(".menu-item", { hasText: "今すぐ動かす" })
        await expect(item).toBeVisible()
        await page.waitForTimeout(500)
        await click(item)
      } else {
        await click(card.getByRole("button", { name: "今週", exact: true }))
        await expect(card).toContainText("受け取り待ち")
      }
      await page.waitForTimeout(350)
      mouse("mousemove", "0", "0")
      await page.waitForTimeout(3150)
      await page.evaluate(() => window.dispatchEvent(new Event("focus")))
      await page.waitForTimeout(650)
      await shot("result")
      const final = await snapshot()
      console.log(base, initial, final, clip, screen)
      writeFileSync(base + ".json", JSON.stringify({ initial, final, clip, screen }, null, 2))
      expect(final).toMatchObject({
        files: before && !patrol ? 10 : 11, prompts: before ? 0 : 1,
        state: { today: before ? 10 : 11, status: before && patrol ? "skipped" : "done",
          skipped: before && patrol ? "limit" : null, items: patrol ? (before ? [] : ["needs_you"]) : [before ? "in_progress" : "done"] }
      })
      if (!before && patrol) await expect(card).toContainText(question)
      if (!before && !patrol) await expect(run).toContainText("今週まとめると覚えました。")
      if (before && !patrol) await expect(card).toContainText("受け取り待ち")
      if (before && patrol) await expect(run).toContainText("上限に達した")
    } finally {
      video.stdin.end("q")
      expect((await closed)[0]).toBe(0)
    }
  })
}
