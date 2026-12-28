import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { writeFileSync } from "node:fs"
import { test, expect } from "../../fixtures"
import { TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { makeBot, botView } from "../../helpers/bots"
import { reply, writeFakeAgent, type FakeStep } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

const mouse = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()
for (const surface of ["sidebar", "bot"]) {
  test(`Record ${surface}`, async ({ obsidian, home }) => {
    const { page } = obsidian
    const win = mouse("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
    expect(win).toMatch(/^\d+$/)
    mouse("windowmove", win, "0", "0", "windowsize", win, "1440", "900", "windowfocus", win)
    const hold: FakeStep[] = [reply("I’m checking the outline."), "until-stopped"]
    const agent = writeFakeAgent(home!, { turns: surface === "sidebar" ? [[reply("The first draft is ready.")], hold] : [hold] })
    await enableAiTasks(page, agent.cli)
    if (surface === "sidebar") {
      const note = TASK_FOLDER + "/Draft the page.md"
      await createNotes(page, { [note]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Draft it.", ""].join("\n") })
      await openTaskChute(page)
      await taskRow(page, note).locator(".play-stop-button").click()
      await expect(page.locator(".ai-chat__reply")).toHaveText("The first draft is ready.", { timeout: 20_000 })
      await page.evaluate(() => {
        ;(window.app.workspace as unknown as { rightSplit: { setSize(n: number): void } }).rightSplit.setSize(540)
      })
    } else {
      await makeBot(page)
      await botView(page).getByRole("button", { name: "Talk to the bot" }).click()
    }
    const chat = page.locator(surface === "sidebar" ? ".mod-right-split .ai-chat__chat" : ".bot-view .ai-chat__chat")
    const input = chat.locator("textarea.ai-chat__input")
    const button = chat.locator(".ai-chat__send")
    await expect(button).toHaveAccessibleName("Send")
    await page.waitForTimeout(900)
    const bounds = await chat.boundingBox()
    const screen = await page.evaluate(() => ({ x: window.screenX, y: window.screenY + window.outerHeight - window.innerHeight, w: window.innerWidth, h: window.innerHeight }))
    console.log(surface, bounds, screen)
    const width = Math.ceil(bounds!.width / 2) * 2
    const height = Math.floor((bounds!.height - 36) / 2) * 2
    const clip = { x: Math.floor(bounds!.x), y: Math.floor(bounds!.y), width, height }
    const base = 'evidence/' + surface
    const point = async (locator: typeof input) => {
      const rect = (await locator.boundingBox())!
      mouse("mousemove", "--sync", String(Math.round(screen.x + rect.x + rect.width / 2)), String(Math.round(screen.y + rect.y + rect.height / 2)))
    }
    const measure = () => chat.evaluate(el => {
      const box = el.querySelector(".ai-chat__composer")!
      const frame = box.getBoundingClientRect()
      const style = getComputedStyle(box)
      const rect = (selector: string) => {
        const r = el.querySelector(selector)!.getBoundingClientRect()
        return { width: r.width, height: r.height, right: frame.right - r.right - parseFloat(style.borderRightWidth), bottom: frame.bottom - r.bottom - parseFloat(style.borderBottomWidth) }
      }
      return { radius: style.borderRadius, action: rect(".ai-chat__send"), add: rect(".ai-chat__toolbar .ai-chat__icon-button"), picker: rect(".ai-chat__picker") }
    })
    const data: Record<string, unknown> = {}
    const shot = async (state: string) => {
      data[state] = await measure()
      console.log(state, data[state])
      await page.screenshot({ path: base + "-" + state + ".png", clip })
      await page.screenshot({ path: base + "-" + state + "-detail.png", clip: { ...clip, y: clip.y + height - 144, height: 144 } })
    }
    mouse("mousemove", "0", "0")
    const video = spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1", "-framerate", "24", "-video_size", width + "x" + height, "-i", process.env.DISPLAY + "+" + (screen.x + clip.x) + "," + (screen.y + clip.y), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-crf", "15", "-movflags", "+faststart", base + ".mp4"], { stdio: ["pipe","ignore","inherit"] })
    const closed = once(video, "close")
    try {
      await page.waitForTimeout(800)
      await point(input)
      mouse("click", "1")
      await expect(input).toBeFocused()
      await page.keyboard.type("Review the outline.", { delay: 95 })
      await expect(input).toHaveValue("Review the outline.")
      await shot("send")
      await page.waitForTimeout(900)
      await point(button)
      mouse("mousedown", "1")
      await page.waitForTimeout(180)
      mouse("mouseup", "1")
      await expect(chat.locator(".ai-chat__reply").last()).toHaveText("I’m checking the outline.", { timeout: 15_000 })
      await expect(button).toHaveAccessibleName("Stop")
      await point(input)
      await page.waitForTimeout(900)
      await shot("stop")
      await page.waitForTimeout(700)
      await point(button)
      mouse("mousedown", "1")
      await page.waitForTimeout(180)
      mouse("mouseup", "1")
      await expect(button).toHaveAccessibleName("Send")
      await point(input)
      await page.waitForTimeout(600)
      await shot("back")
      await page.waitForTimeout(1100)
    } finally {
      video.stdin.end("q")
      expect((await closed)[0]).toBe(0)
    }
    if (surface === "bot") {
      await page.evaluate(() => document.body.classList.add("is-mobile"))
      await input.fill("Check the draft.")
      data.mobileSend = await measure()
      await button.click()
      await expect(chat.locator(".ai-chat__working")).toBeVisible()
      await expect(button).toHaveAccessibleName("Stop")
      data.mobileStop = await measure()
      await button.click()
      await expect(button).toHaveAccessibleName("Send")
    }
    writeFileSync(base + ".json", JSON.stringify(data, null, 2))
  })
}
