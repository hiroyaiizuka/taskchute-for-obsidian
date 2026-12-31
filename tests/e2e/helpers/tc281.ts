import fs from "node:fs"
import path from "node:path"
import { expect, type Locator, type Page } from "@playwright/test"
import type { ObsidianSession } from "../obsidian/launch"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "./aiTask"
import { botView, makeBot } from "./bots"
import { writeFakeAgent, type FakeAgent, type FakeAgentOptions } from "./fakeAgent"

export type Exit = "reload" | "window" | "kill"
export const middle = (page: Page) => botView(page).locator(".ai-chat:visible")
export const box = (chat: Locator) => chat.locator("textarea.ai-chat__input:not([readonly]):visible")
export const row = (chat: Locator, text: string) => chat.locator(".ai-chat__queued:visible", { hasText: text })
export const button = (area: Locator, name: string) => area.getByRole("button", { name, exact: true })
export const bot = (page: Page, name: string) => botView(page).locator(".bot-view__row[data-bot]:visible", { hasText: name })

export async function click(control: Locator): Promise<void> {
  await expect(control).toBeVisible()
  await expect(control).toBeEnabled()
  await control.click()
}

export async function say(chat: Locator, text: string): Promise<void> {
  await box(chat).fill(text)
  await box(chat).press("Enter")
}

export async function kept(chat: Locator, text: string, label = "Not sent"): Promise<void> {
  const item = row(chat, text)
  await expect(item).toHaveCount(1)
  await expect(item.locator(".ai-chat__queued-label:visible")).toHaveText(label)
  await expect(item.locator(".ai-chat__queued-text:visible")).toContainText(text)
  await expect(box(chat)).toBeVisible()
  expect(await box(chat).inputValue()).not.toContain(text)
}

const prompts = (agent: FakeAgent) => agent.received().filter(({ method }) => method === "session/prompt")
export const deliveries = (agent: FakeAgent) =>
  prompts(agent).map(({ params }) => ({
    session: typeof params.sessionId === "string" ? params.sessionId : "",
    text: (params.prompt as { type: string; text?: string }[]).filter(block => block.type === "text").map(block => block.text).join("\n"),
  }))

export async function delivered(agent: FakeAgent, text: string): Promise<string> {
  const matching = () => deliveries(agent).filter(message => message.text.includes(text))
  await expect.poll(() => matching().length, { timeout: 20_000 }).toBe(1)
  const id = matching()[0].session
  expect(id).toBeTruthy()
  return id
}

export async function start(page: Page, home: string, options: FakeAgentOptions): Promise<FakeAgent> {
  const agent = writeFakeAgent(home, options)
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await click(button(botView(page), "Talk to the bot"))
  await expect(box(middle(page))).toBeVisible()
  await page.evaluate(() => (window.app.workspace as unknown as { saveLayout(): Promise<void> }).saveLayout())
  return agent
}

// A free Bot conversation has no visible task row. Use its run id for the same
// stop as the task list, never the composer stop that only interrupts a turn.
export async function stopRun(page: Page, session: string): Promise<void> {
  await page.evaluate(({ id, session }) => {
    const manager = (window.app.plugins.plugins[id] as {
      aiTaskManager: { getRuns(): { id: string; sessionId?: string; mode: string; origin?: { bot?: string } }[]; stopRun(id: string): void }
    }).aiTaskManager
    const matches = manager.getRuns().filter(r => r.mode === "chat" && r.origin?.bot && r.sessionId === session)
    if (matches.length !== 1) throw new Error("Expected exactly one matching Bot run")
    manager.stopRun(matches[0].id)
  }, { id: PLUGIN_ID, session })
}

export async function restart(obsidian: ObsidianSession, agent: FakeAgent, exit: Exit): Promise<Page> {
  if (exit === "reload") {
    await obsidian.page.reload()
    await obsidian.page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  } else {
    await obsidian.reopen({ killed: exit === "kill" })
  }
  const page = obsidian.page
  await page.setViewportSize({ width: 1440, height: 900 })
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  return page
}

export async function center(page: Page): Promise<Locator> {
  if (!(await botView(page).isVisible())) await click(page.locator('.taskchute-view-root [data-screen="bots"]:visible'))
  const course = bot(page, "Course site")
  await expect(course).toBeVisible()
  if (!(await course.locator('[aria-current="page"]').isVisible())) await click(course.getByRole("button").first())
  await expect(middle(page)).toBeVisible()
  return middle(page)
}

export async function right(page: Page, session?: string): Promise<Locator> {
  const chat = page.locator(".mod-right-split .ai-chat:visible")
  const list = chat.locator(".ai-chat__list:visible")
  if (!(await list.isVisible())) {
    const back = chat.locator(".ai-chat__back:visible")
    if (await back.isVisible()) await click(back)
    else await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
  }
  await expect(list).toBeVisible()
  const all = list.locator(".ai-chat__list-tabs button:visible", { hasText: /^All/ })
  if (await all.isVisible()) await click(all)
  const which = session ? '[data-session="' + session + '"]' : "[data-run]"
  await click(list.locator(".ai-chat__row" + which + ":visible .ai-chat__row-self:visible"))
  return chat
}

// Leave both what was on screen and the entire list from the stand-in.
export async function observe(op: string, step: string, chat: Locator, agent: FakeAgent, expected: Record<string, number>): Promise<void> {
  const dir = process.env.TC281_EVIDENCE!
  await expect(chat).toBeVisible()
  if (step === "end") await chat.page().waitForTimeout(1_000)
  await chat.page().screenshot({ path: path.join(dir, "shots", op + "-" + step + ".png") })
  const sent = deliveries(agent)
  const rows = await chat.locator(".ai-chat__queued:visible").allInnerTexts()
  // innerText alone cannot tell a readable caption from one shrunk to zero.
  const widths = await chat.locator(".ai-chat__queued:visible").evaluateAll(items => items.map(item =>
    [item, ...Array.from(item.children)].map(node => ({ width: node.clientWidth, height: node.clientHeight, scrollWidth: node.scrollWidth, scrollHeight: node.scrollHeight })),
  ))
  const inputs = await box(chat).evaluateAll(nodes => nodes.map(node => (node as HTMLTextAreaElement).value))
  fs.appendFileSync(path.join(dir, "observations.jsonl"), JSON.stringify({ op, step, expected, deliveries: sent, rows, widths, inputs }) + "\n")
  expect(new Set(sent.map(each => each.session)).size).toBe(op === "f" ? { original: 1, other: 2, end: 3 }[step] : 1)
  for (const [token, count] of Object.entries(expected)) {
    expect(sent.reduce((n, each) => n + each.text.split(token).length - 1, 0), token).toBe(count)
  }
}
