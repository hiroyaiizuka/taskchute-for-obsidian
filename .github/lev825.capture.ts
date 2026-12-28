import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { writeFileSync } from "node:fs"
import type { Locator } from "@playwright/test"
import { test, expect } from "../../fixtures"
import { enableAiTasks } from "../../helpers/aiTask"
import { makeBot, botView } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

const mouse = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()
for (const narrow of [false, true]) {
  test(narrow ? "narrow" : "wide", async ({ obsidian, home }) => {
    const { page } = obsidian
    const win = mouse("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
    expect(win).toMatch(/^\d+$/)
    mouse("windowmove", win, "0", "0", "windowsize", win, "1440", "900", "windowfocus", win)
    await enableAiTasks(page, writeFakeAgent(home!, { turns: [[reply("The outline is ready. Next, add the FAQ and collect questions.")]] }).cli)
    await makeBot(page)
    await page.evaluate(() => {
      const workspace = window.app.workspace as unknown as { leftSplit: { collapse(): void }; rightSplit: { collapse(): void } }
      workspace.leftSplit.collapse()
      workspace.rightSplit.collapse()
    })
    const view = botView(page)
    const chat = view.locator(".ai-chat")
    await view.getByRole("button", { name: "Talk to the bot" }).click()
    const input = chat.locator("textarea")
    await input.fill("What is next for the course site?")
    await input.press("Enter")
    await expect(chat.locator(".ai-chat__reply")).toContainText("The outline is ready")
    if (narrow) {
      mouse("windowsize", win, "670", "900")
      await page.setViewportSize({ width: 670, height: 900 })
    }
    mouse("mousemove", "0", "0")
    const hold = (ms = 600) => page.waitForTimeout(ms)
    await hold(1300)
    const rect = (await view.boundingBox())!
    const clip = { x: Math.ceil(rect.x), y: Math.ceil(rect.y), width: Math.floor(rect.width/2)*2, height: Math.floor(rect.height/2)*2 }
    const screen = await page.evaluate(() => ({ x: window.screenX, y: window.screenY + window.outerHeight - window.innerHeight, w: window.innerWidth, h: window.innerHeight }))
    const base = "evidence/" + process.env.EDITION + (narrow ? "-narrow" : "-wide")
    const data = { clip, screen, tabs: await chat.locator(".ai-chat__tabs").boundingBox(), chat: await chat.locator(".ai-chat__chat").boundingBox(), main: await view.locator(".bot-view__main").boundingBox() }
    console.log(base, data)
    writeFileSync(base + ".json", JSON.stringify(data))
    await page.screenshot({ path: base + ".png", clip })
    const point = async (el: Locator) => {
      await expect(el).toBeVisible()
      const r = (await el.boundingBox())!
      mouse("mousemove", String(Math.round(screen.x+r.x+r.width/2)), String(Math.round(screen.y+r.y+r.height/2)))
      await hold(250)
    }
    const click = async (el: Locator) => {
      await point(el)
      mouse("mousedown", "1")
      await hold(110)
      mouse("mouseup", "1")
      await hold()
    }
    const video = spawn("ffmpeg", ["-loglevel","error","-f","x11grab","-draw_mouse","1","-framerate","24","-video_size",clip.width+"x"+clip.height,"-i",process.env.DISPLAY+"+"+(screen.x+clip.x)+","+(screen.y+clip.y),"-c:v","libx264","-preset","ultrafast","-pix_fmt","yuv420p","-crf","15","-movflags","+faststart",base+".mp4"], {stdio:["pipe","ignore","inherit"]})
    const closed = once(video, "close")
    try {
      await hold(1500)
      const side = view.locator(".bot-view__side")
      if (narrow) {
        await click(view.locator(".bot-view__close-list"))
        await expect(view.locator(".bot-view__list")).toBeHidden()
        await hold(650)
        await click(view.locator(".bot-view__open-list"))
        await expect(view.locator(".bot-view__list")).toBeVisible()
        await click(chat.getByRole("button", { name: "Open the right column" }))
        await expect(side).toBeVisible()
        await click(side.getByRole("button", { name: "Close", exact: true }))
        await expect(side).toBeHidden()
      } else {
        await click(chat.getByRole("button", { name: "Close the right column" }))
        await expect(side).toBeHidden()
        await click(chat.getByRole("button", { name: "Open the right column" }))
        await expect(side).toBeVisible()
        const row = view.locator(".bot-view__row[data-bot].is-shown")
        const choose = async (item: string) => {
          await point(row)
          await click(row.locator(".bot-view__more"))
          await click(page.locator(".menu-item", { hasText: item }))
        }
        await choose("Rename")
        const modal = page.locator(".modal")
        await modal.locator("input").press("Control+a")
        await page.keyboard.type("Course editor", { delay: 75 })
        await click(modal.locator(".form-button.create"))
        await expect(row).toContainText("Course editor")
        await choose("Delete")
        await expect(modal).toContainText("Course editor")
        await hold(750)
        await click(modal.getByRole("button", { name: "Cancel", exact: true }))
        await expect(modal).toBeHidden()
        await expect(row).toContainText("Course editor")
      }
      mouse("mousemove", "0", "0")
      await hold(1200)
    } finally {
      video.stdin.end("q")
      expect((await closed)[0]).toBe(0)
    }
  })
}
