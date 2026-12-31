import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { reply } from "../../helpers/fakeAgent"
import { TEXTS, box, closeChat, inRow, makeTask, openCopy, openList, pane, play, queued, readable, reopen, say, stopTask, strictAgent, waits } from "../../helpers/tc258"

// What runs as the window closes, and what of it is still there when Obsidian
// is opened again. Nothing here is a check of the change.

const { first, second } = TEXTS
const REQUEST = "Write the page itself."

/** Everything that runs as the window goes, in order, and every write of the chats: how many messages, never the words. */
async function watch(page: Page, log: string): Promise<void> {
  await page.evaluate(([file, id]) => {
    const disk = (window as unknown as { require(name: string): typeof import("fs") }).require("fs")
    const start = Date.now()
    const count = (value: string | null) => ((value ?? "").match(/\((first|second)\)/g) ?? []).length
    const put = (what: string, more: object = {}) => disk.appendFileSync(file, `${JSON.stringify({ ms: Date.now() - start, what, ...more })}\n`)
    const mark = (what: string) => {
      put(what)
      localStorage.setItem(`tc258-${what}`, "here")
    }
    for (const type of ["beforeunload", "pagehide", "unload"]) window.addEventListener(type, () => mark(type))
    ;(window.app.workspace as unknown as { on(name: string, then: () => void): void }).on("quit", () => mark("quit"))
    const set = Object.getOwnPropertyDescriptor(Storage.prototype, "setItem")!.value as (key: string, value: string) => void
    Storage.prototype.setItem = function (key: string, value: string) {
      set.call(this, key, value)
      if (/recovery|session-state|drafts/.test(key)) put("write", { key: key.replace(/^[0-9a-z]+-/, ""), messages: count(value) })
    }
    type Any = Record<string, unknown>
    const wrap = (on: Any | undefined, name: string) => {
      const real = on?.[name] as ((...args: unknown[]) => unknown) | undefined
      if (!on || typeof real !== "function") return put("is not there", { name })
      on[name] = function (this: unknown, ...args: unknown[]) {
        put(`> ${name}`)
        const result = real.apply(this, args)
        put(`< ${name}`, { result: typeof result === "string" || typeof result === "boolean" ? result : typeof result })
        return result
      }
    }
    const manager = (window.app.plugins.plugins[id] as { aiTaskManager?: Any }).aiTaskManager
    for (const name of ["leaveChats", "captureStopped", "prepareChatClose", "keepWithoutNumber", "keepUnstarted", "persistSessionStateForRendererReload", "prepareForRendererReload"]) wrap(manager, name)
    const store = (manager?.deps as Any | undefined)?.sessionState as Any | undefined
    for (const name of ["saveBeforeFirst", "changeBeforeFirst", "writeClosed"]) wrap(store, name)
  }, [log, PLUGIN_ID] as const)
}

/** How many messages each key has. */
const left = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      Object.keys(localStorage)
        .filter((key) => /recovery|session-state|drafts|^tc258-/.test(key))
        .map((key) => [key.replace(/^[0-9a-z]+-(?=taskchute)/, ""), ((localStorage.getItem(key) ?? "").match(/\((first|second)\)/g) ?? []).length]),
    ),
  )

/** The boxes of the tabs that are open. */
async function inTabs(page: Page, text: string): Promise<string[]> {
  const found: string[] = []
  const tabs = pane(page).locator(".ai-chat__open-tab-button")
  for (let at = 0; at < (await tabs.count()); at += 1) {
    await tabs.nth(at).click()
    await page.waitForTimeout(1_000)
    if (await pane(page).locator("textarea").evaluateAll((all, wanted) => all.some((each) => (each as HTMLTextAreaElement).value.includes(wanted)), text)) found.push(`the box of ${(await tabs.nth(at).textContent()) ?? ""}`)
    if ((await waits(pane(page))).some((row) => row.includes(text))) found.push(`what waits in ${(await tabs.nth(at).textContent()) ?? ""}`)
  }
  return found
}

const put = (value: object) => fs.appendFileSync(process.env.TC258_PROBE!, `${JSON.stringify({ built: process.env.TASKCHUTE_E2E_PLUGIN_DIR?.split("/").pop(), ...value })}\n`)

const cases = ["starting, and one waits", "working, and one waits", "stopped as it started", "asked to sign in, and closed"] as const
for (const name of cases) {
  for (const killed of [false, true]) {
    test(`${name}: ${killed ? "its processes are ended after 6 seconds" : "its window is closed"}`, async ({ obsidian, home }) => {
      test.setTimeout(150_000)
      const { page } = obsidian
      const log = path.join(home!, "quit.jsonl")
      const never = path.join(home!, "never")
      const agent = strictAgent(home!, name.startsWith("asked") ? { signedIn: false } : name.startsWith("working") ? { turns: [[reply("Working on it."), "until-stopped"]] } : { startsWith: never })
      await enableAiTasks(page, agent.cli)
      await makeTask(page, name.startsWith("stopped") || name.startsWith("asked") ? undefined : { prompt: REQUEST })
      await openTaskChute(page)
      await play(page)
      await expect(box(pane(page))).toBeVisible({ timeout: 20_000 })
      await watch(page, log)
      if (name.startsWith("working")) await expect(page.locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
      let sent = [second]
      if (name.startsWith("asked")) {
        sent = [first]
        await say(pane(page), first)
        await expect(page.locator(".ai-chat__card.is-sign-in")).toBeVisible({ timeout: 30_000 })
        await closeChat(page)
      } else {
        if (name.startsWith("stopped")) sent = [first, second]
        for (const text of sent) await say(pane(page), text)
        await expect(queued(pane(page)).filter({ hasText: "(second)" })).toBeVisible()
        if (name.startsWith("stopped")) await stopTask(page)
      }
      await page.waitForTimeout(killed ? 6_000 : 2_000)
      const before = await left(page)
      await obsidian.reopen({ killed })
      const again = obsidian.page
      const atStart = await left(again)
      await enableAiTasks(again, agent.cli)
      await openTaskChute(again)
      await again.waitForTimeout(3_000)
      const settled = await left(again)
      if (!(await pane(again).isVisible().catch(() => false))) await openList(again)
      const found: Record<string, unknown> = {}
      for (const text of sent) {
        const tabs = await inTabs(again, text)
        found[text.split("\n")[0]] = { tabs, rows: await readable(again, text) }
      }
      const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as object) : []
      put({ name, killed, before, atStart, settled, found, lines })
      obsidian.errors.length = 0
    })
  }
}

for (const signedOut of [false, true]) {
  test(`Resume conversation, and Send now after it, ${signedOut ? "signed out" : "signed in"}`, async ({ obsidian, home }) => {
    test.skip(process.env.TASKCHUTE_E2E_PLUGIN_DIR?.split("/").pop() === "dev", "It has no copies.")
    test.setTimeout(150_000)
    const agent = strictAgent(home!, { turns: [[reply("Working on it."), "until-stopped"], [reply("Noted.")]] })
    await enableAiTasks(obsidian.page, agent.cli)
    await makeTask(obsidian.page, { prompt: REQUEST })
    await openTaskChute(obsidian.page)
    await play(obsidian.page)
    await expect(obsidian.page.locator(".ai-chat__reply", { hasText: "Working on it." })).toBeVisible({ timeout: 30_000 })
    await say(pane(obsidian.page), second)
    await closeChat(obsidian.page)
    await obsidian.page.waitForTimeout(1_500)
    if (signedOut) strictAgent(home!, { signedIn: false })
    const page = await reopen(obsidian, agent)
    await openCopy(page)
    const button = inRow(pane(page), second, "Send now")
    const seen: Record<string, unknown> = {}
    const see = async (when: string) => {
      seen[when] = { disabled: await button.isDisabled({ timeout: 2_000 }).catch(() => "not there"), card: await page.locator(".ai-chat__card").allTextContents(), notices: await page.locator(".notice").allTextContents() }
    }
    await see("before")
    await pane(page).getByRole("button", { name: "Resume conversation", exact: true }).click()
    await page.waitForTimeout(1_500)
    await see("1.5 s after")
    await page.waitForTimeout(6_000)
    await see("7.5 s after")
    await openCopy(page).catch(() => undefined)
    await page.waitForTimeout(1_500)
    await see("its row was pressed again")
    put({ name: "resume", signedOut, seen, methods: agent.received().map(({ method }) => method) })
    obsidian.errors.length = 0
  })
}
