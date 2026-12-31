import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { reply } from "../../helpers/fakeAgent"
import { TEXTS, box, closeChat, makeTask, pane, play, queued, reopen, say, stopTask, strictAgent, waits } from "../../helpers/tc258"

// What runs as the window closes, and what of it is still there when Obsidian
// is opened again. Nothing here is a check of the change.

const { first, second } = TEXTS
const REQUEST = "Write the page itself."

/** Everything that runs as the window goes, in order, and every write of the chats. */
async function watch(page: Page, log: string): Promise<void> {
  await page.evaluate((file) => {
    const disk = (window as unknown as { require(name: string): typeof import("fs") }).require("fs")
    const start = Date.now()
    const put = (what: string, more: object = {}) => disk.appendFileSync(file, `${JSON.stringify({ ms: Date.now() - start, what, ...more })}\n`)
    const mark = (what: string) => {
      put(what)
      localStorage.setItem(`tc258-${what}`, "here")
    }
    for (const type of ["beforeunload", "pagehide", "unload"]) window.addEventListener(type, () => mark(type))
    document.addEventListener("visibilitychange", () => mark(`visibility-${document.visibilityState}`))
    ;(window.app.workspace as unknown as { on(name: string, then: () => void): void }).on("quit", () => mark("quit"))
    const set = Object.getOwnPropertyDescriptor(Storage.prototype, "setItem")!.value as (key: string, value: string) => void
    Storage.prototype.setItem = function (key: string, value: string) {
      set.call(this, key, value)
      if (/recovery|session-state|drafts/.test(key)) put("write", { key: key.replace(/^[0-9a-z]+-/, ""), first: value.includes("(first)"), second: value.includes("(second)"), by: (new Error().stack ?? "").split("\n").slice(2, 7).map((line) => line.trim().slice(0, 90)) })
    }
  }, log)
}

const left = (page: Page) =>
  page.evaluate(() => ({
    marks: Object.keys(localStorage).filter((key) => key.startsWith("tc258-")),
    chats: Object.fromEntries(
      Object.keys(localStorage)
        .filter((key) => /recovery|session-state|drafts/.test(key))
        .map((key) => [key.replace(/^[0-9a-z]+-/, ""), localStorage.getItem(key)]),
    ),
  }))

const cases = ["starting, and one waits", "working, and one waits", "stopped as it started", "asked to sign in, and closed"] as const
for (const name of cases) {
  test(name, async ({ obsidian, home }) => {
    test.setTimeout(120_000)
    const { page } = obsidian
    const out = process.env.TC258_PROBE!
    const log = path.join(home!, "quit.jsonl")
    const never = path.join(home!, "never")
    const agent = strictAgent(home!, name.startsWith("asked") ? { signedIn: false } : name.startsWith("working") ? { turns: [[reply("Working on it."), "until-stopped"]] } : { startsWith: never })
    await enableAiTasks(page, agent.cli)
    await makeTask(page, name.startsWith("st") && name.includes("stopped") || name.startsWith("asked") ? undefined : { prompt: REQUEST })
    await openTaskChute(page)
    await play(page)
    await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
    await watch(page, log)
    if (name.startsWith("working")) await expect(page.locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
    if (name.startsWith("asked")) {
      await say(pane(page), first)
      await expect(page.locator(".ai-chat__card.is-sign-in")).toBeVisible({ timeout: 30_000 })
      await closeChat(page)
    } else {
      if (name.startsWith("stopped")) await say(pane(page), first)
      await say(pane(page), second)
      await expect(queued(pane(page)).filter({ hasText: "(second)" })).toBeVisible()
      if (name.startsWith("stopped")) await stopTask(page)
    }
    await page.waitForTimeout(2_000)
    const before = { ...(await left(page)), waits: await waits(pane(page)) }
    const again = await reopen(obsidian, agent)
    await again.waitForTimeout(2_000)
    const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as object) : []
    fs.appendFileSync(out, `${JSON.stringify({ name, lines, before, after: await left(again) })}\n`)
    obsidian.errors.length = 0
  })
}
