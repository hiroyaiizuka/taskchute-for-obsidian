// Item 205, throwaway: past chats opened, stopped and closed in a real Obsidian with a stand-in AI and made-up chats.
// It records what happens; the JSON is judged outside. It asserts only that the scene was set up.
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { reply, writeFakeAgent, type FakeAgent } from "../../helpers/fakeAgent"

test.use({ language: "ja", isolatedHome: true })
test.setTimeout(240_000)

const MEDIA = process.env.HOME205_MEDIA ?? ""
const isAfter = process.env.PRODUCT === "after"
/** How long the real Claude Code took to be ready on a Mac, measured earlier for this PR. */
const START_MS = 2100

const CHATS = [
  { id: "77777777-7777-4777-8777-777777777777", title: "引っ越しの準備", said: [["やることを洗い出して", "荷造り、掃除、住所変更の3つです。"], ["いつまでに終える？", "荷造りは前日までに終えると安心です。"]] },
  { id: "88888888-8888-4888-8888-888888888888", title: "観葉植物の世話", said: [["水やりの間隔は？", "土が乾いてから、週に1回が目安です。"]] },
]

const save = (name: string, data: unknown) => fs.writeFileSync(path.join(MEDIA, `${name}.json`), JSON.stringify(data, null, 1))
const shot = async (page: Page, name: string) => fs.writeFileSync(path.join(MEDIA, `${name}.png`), await page.screenshot())
const pause = (page: Page, ms = 1200) => page.waitForTimeout(ms)
const box = (page: Page) => page.locator(".ai-chat__input")
const answer = (page: Page, text: string) => page.locator(".ai-chat__reply", { hasText: text })
const row = (page: Page, title: string) => page.locator(".ai-chat__row:visible", { hasText: title }).first()

function startRecording(name: string): () => Promise<void> {
  const child = spawn(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-f", "x11grab", "-framerate", "12", "-video_size", "1280x800", "-i", `${process.env.DISPLAY}+0,0`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "24", "-movflags", "+faststart", path.join(MEDIA, `${name}.mp4`)],
    { stdio: ["pipe", "ignore", "inherit"] },
  )
  const ended = new Promise<void>((resolve) => child.on("exit", () => resolve()))
  return async () => {
    child.stdin.write("q")
    await ended
  }
}

async function say(page: Page, text: string): Promise<void> {
  await box(page).click()
  for (const letter of text) {
    await page.keyboard.insertText(letter)
    await page.waitForTimeout(60)
  }
  await page.waitForTimeout(300)
  await box(page).press("Enter")
}

function writeChats(home: string, vault: string): void {
  CHATS.forEach(({ id, title, said }, index) => {
    const file = path.join(home, ".claude", "projects", "p", `${id}.jsonl`)
    const lines: unknown[] = []
    let parentUuid: string | null = null
    said.forEach(([ask, reply], turn) => {
      const user = `${index}-${turn}-a`
      const assistant = `${index}-${turn}-b`
      lines.push({ type: "user", uuid: user, parentUuid, cwd: vault, message: { role: "user", content: ask } })
      lines.push({ type: "assistant", uuid: assistant, parentUuid: user, cwd: vault, message: { id: `m${index}-${turn}`, role: "assistant", content: [{ type: "text", text: reply }] } })
      parentUuid = assistant
    })
    lines.push({ type: "ai-title", aiTitle: title })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n")
    const at = Date.now() / 1000 - 3600 * (index + 1)
    fs.utimesSync(file, at, at)
  })
}

interface Stage {
  agent: FakeAgent
  /** The AI answers its start from now on, or no longer. */
  gate(isOpen: boolean): void
}

async function setUp(page: Page, home: string): Promise<Stage> {
  const vault = await page.evaluate(() => (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath())
  writeChats(home, vault)
  const go = path.join(home, "go")
  const agent = writeFakeAgent(home, {
    startsWith: go,
    turns: [["until-stopped"]],
    answersTo: { "トラックを予約して": "トラックを予約しました。", "段ボールも頼んで": "段ボールを10枚頼みました。" },
    past: Object.fromEntries(
      CHATS.map(({ id, said }) => [
        id,
        said.flatMap(([ask, text]) => [
          { sessionUpdate: "user_message_chunk" as const, content: { type: "text" as const, text: ask } },
          { sessionUpdate: "agent_message_chunk" as const, content: { type: "text" as const, text } },
        ]),
      ]),
    ),
  })
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await expect(page.locator(".ai-chat__list")).toBeVisible()
  await expect(row(page, CHATS[0].title)).toBeVisible()
  // The right side takes about half of the window, so that the chat can be read in the recording.
  await page.evaluate(() => (window.app as unknown as { workspace: { rightSplit: { setSize?(size: number): void } } }).workspace.rightSplit.setSize?.(560))
  await pause(page, 600)
  return { agent, gate: (isOpen) => (isOpen ? fs.writeFileSync(go, "") : fs.rmSync(go, { force: true })) }
}

const state = async (page: Page, agent: FakeAgent) => ({
  said: await page.locator(".ai-chat__user-text:visible").allTextContents(),
  replies: await page.locator(".ai-chat__reply:visible").allTextContents(),
  waiting: await page.locator(".ai-chat__queued-text:visible").allTextContents(),
  labels: await page.locator(".ai-chat__queued-label:visible").allTextContents(),
  input: await box(page).first().inputValue().catch(() => null),
  tabs: await page.locator(".ai-chat__open-tab-name:visible").allTextContents(),
  notices: await page.locator(".notice").allTextContents(),
  starts: agent.starts().length,
  messages: agent.messages(),
})

test("open three times", async ({ obsidian, home }) => {
  const { page } = obsidian
  const { agent, gate } = await setUp(page, home!)
  const stop = startRecording("open")
  await pause(page)
  const opened: { title: string; ms: number; starts: number }[] = []
  for (const [turn, chat] of [CHATS[0], CHATS[1], CHATS[0]].entries()) {
    gate(false)
    const from = Date.now()
    await row(page, chat.title).click()
    const shown = answer(page, chat.said[0][1])
    const isEarly = await shown.waitFor({ timeout: START_MS / 2 }).then(() => true, () => false)
    if (turn === 0) await shot(page, "open-half-way")
    if (!isEarly) {
      await page.waitForTimeout(Math.max(0, START_MS - (Date.now() - from)))
      gate(true)
      await expect(shown).toBeVisible({ timeout: 20_000 })
    }
    opened.push({ title: chat.title, ms: Date.now() - from, starts: agent.starts().length })
    await pause(page)
    await page.locator(".ai-chat__back").click()
    await pause(page, 700)
  }
  await stop()
  save("open", { opened, ...(await state(page, agent)) })
})

test("stop at the start, look at another chat, send again, close", async ({ obsidian, home }) => {
  test.skip(!isAfter, "Before, the AI already runs while a chat is only read.")
  const { page } = obsidian
  const { agent, gate } = await setUp(page, home!)
  const seen: Record<string, unknown> = {}
  const look = async (name: string) => {
    await pause(page)
    seen[name] = await state(page, agent)
    await shot(page, `stop-${name}`)
  }
  try {
    const stop = startRecording("stop")
    gate(false)
    await row(page, CHATS[0].title).click()
    await expect(answer(page, CHATS[0].said[0][1])).toBeVisible()
    await look("1-read")
    await say(page, "トラックを予約して")
    await say(page, "段ボールも頼んで")
    await look("2-sent-while-starting")
    await page.locator(".ai-chat__send[aria-label='停止']").click()
    await look("3-stopped")
    await page.locator(".ai-chat__back").click()
    await pause(page, 700)
    await row(page, CHATS[1].title).click()
    await expect(answer(page, CHATS[1].said[0][1])).toBeVisible()
    await look("4-another-chat")
    await page.locator(".ai-chat__open-tab-button", { hasText: CHATS[0].title }).click()
    await look("5-back")
    gate(true)
    await page.locator(".ai-chat__card").getByRole("button", { name: "続ける" }).click()
    await expect(answer(page, "トラックを予約しました。")).toBeVisible({ timeout: 20_000 })
    await look("6-continued")
    await page.locator(".ai-chat__queue-send").getByRole("button", { name: "今すぐ送る" }).click()
    await expect(answer(page, "段ボールを10枚頼みました。")).toBeVisible({ timeout: 20_000 })
    await look("7-sent-now")
    await stop()

    const stopClosing = startRecording("close")
    await say(page, "見積もりを3社で比べて")
    await say(page, "結果は表にして")
    await look("8-at-work")
    const tab = page.locator(".ai-chat__open-tab", { hasText: CHATS[0].title })
    await tab.hover()
    await tab.locator(".ai-chat__open-tab-close").click()
    await expect(page.getByRole("button", { name: "止めて閉じる" })).toBeVisible()
    await look("9-asked")
    await page.getByRole("button", { name: "止めて閉じる" }).click()
    await look("10-closed")
    if ((await page.locator(".ai-chat__back:visible").count()) > 0) await page.locator(".ai-chat__back").click()
    await pause(page, 700)
    await row(page, CHATS[0].title).click()
    await expect(answer(page, CHATS[0].said[0][1])).toBeVisible({ timeout: 20_000 })
    await look("11-opened-again")
    await stopClosing()
  } finally {
    seen.last = await state(page, agent)
    save("stop", seen)
  }
})

test("facts: can the AI pane be on the right twice", async ({ obsidian, home }) => {
  test.skip(!isAfter, "One version is enough.")
  const { page } = obsidian
  await setUp(page, home!)
  const type = await page.evaluate(() => {
    const el = document.querySelector(".ai-chat")
    return el?.closest(".workspace-leaf-content")?.getAttribute("data-type") ?? ""
  })
  expect(type).not.toBe("")
  const leaves = () =>
    page.evaluate((wanted) => {
      const workspace = (window.app as unknown as { workspace: { getLeavesOfType(type: string): { getRoot(): unknown }[]; rightSplit: unknown } }).workspace
      return workspace.getLeavesOfType(wanted).map((leaf) => (leaf.getRoot() === workspace.rightSplit ? "right" : "elsewhere"))
    }, type)
  const facts: Record<string, unknown> = { type, start: await leaves() }
  await page.locator(`.workspace-tab-header[data-type="${type}"]`).first().click({ button: "right" })
  await pause(page, 600)
  facts.menu = await page.locator(".menu .menu-item-title").allTextContents()
  await shot(page, "panes-menu")
  await page.keyboard.press("Escape")
  for (const command of ["workspace:split-vertical", "workspace:split-horizontal"]) {
    await box(page).first().click({ timeout: 3000 }).catch(() => page.locator(".ai-chat__list").first().click())
    facts[command] = { ran: await page.evaluate((id) => window.app.commands.executeCommandById(id), command) }
    await pause(page, 800)
    ;(facts[command] as Record<string, unknown>).leaves = await leaves()
    await shot(page, `panes-${command.split(":")[1]}`)
  }
  save("panes", facts)
})
