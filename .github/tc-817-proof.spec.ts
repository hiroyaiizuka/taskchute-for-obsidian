import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
import { botView, makeBot, PROJECT } from "../../helpers/bots"
import { type FakeAgent, reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

const candidate = process.env.EDITION === "candidate"
const out = process.env.PROOF + "/" + process.env.EDITION + "-"
const key = "taskchute-plus.right-chat-tabs.v1"
const mouse = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()
const wait = (page: Page) => page.waitForTimeout(700)
const pane = (page: Page) => page.locator(".mod-right-split .ai-chat")
const input = (page: Page) => pane(page).locator(".ai-chat__input")
const tabs = (page: Page) => pane(page).locator(".ai-chat__open-tab")
const active = (page: Page) => pane(page).locator(".ai-chat__open-tab.is-active")
const replies = (page: Page) => pane(page).locator(".ai-chat__reply")
const save = (name: string, data: unknown) => writeFileSync(out + name + ".json", JSON.stringify(data, null, 2))

function events(agent: FakeAgent) {
  return agent.received().flatMap(({ method, params }) => {
    if (method === "session/set_config_option") return [params.configId + "=" + params.value]
    return ["started", "initialize", "session/new", "session/load", "session/prompt"].includes(method) ? [method] : []
  })
}

// The history command explicitly requests the list. Reveal the registered view as Obsidian does.
async function reveal(page: Page) {
  const existing = await page.evaluate(async () => {
    const ws = window.app.workspace
    const type = "taskchute-ai-chat"
    const old = ws.getLeavesOfType(type)[0]
    const leaf = old ?? ws.getRightLeaf(false)!
    if (!old) await leaf.setViewState({ type })
    await ws.revealLeaf(leaf)
    ws.rightSplit.setSize(540)
    return !!old
  })
  await expect(pane(page)).toBeVisible()
  await expect(pane(page)).not.toHaveClass(/is-wide/)
  return existing
}

async function snapshot(page: Page, name: string, agent: FakeAgent) {
  await wait(page)
  const state = {
    input: await input(page).isVisible(), list: await pane(page).locator(".ai-chat__list").isVisible(),
    width: (await pane(page).boundingBox())!.width, tabs: await tabs(page).allTextContents(),
    active: await active(page).allTextContents(), replies: await replies(page).allTextContents(),
    saved: await page.evaluate(k => window.app.loadLocalStorage(k) ?? null, key),
    starts: agent.starts().length, prompts: agent.messages().length, order: events(agent),
  }
  save(name, state)
  await pane(page).screenshot({ path: out + name + ".png" })
  return state
}

async function record(page: Page, action: (click: (el: Locator) => Promise<void>) => Promise<void>) {
  if (!candidate) return action(el => el.click())
  const origin = await page.evaluate(() => ({ x: screenX, y: screenY + outerHeight - innerHeight }))
  const video = spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1", "-framerate", "20",
    "-video_size", "600x800", "-i", process.env.DISPLAY + "+600,0", "-c:v", "libx264", "-preset", "ultrafast",
    "-crf", "12", "-pix_fmt", "yuv420p", "../lazy.mkv"], { stdio: ["pipe", "ignore", "inherit"] })
  const closed = once(video, "close")
  try {
    await page.waitForTimeout(1600)
    await action(async el => {
      await expect(el).toBeVisible()
      const box = (await el.boundingBox())!
      mouse("mousemove", String(Math.round(origin.x + box.x + box.width / 2)), String(Math.round(origin.y + box.y + box.height / 2)))
      await page.waitForTimeout(320)
      mouse("mousedown", "1")
      await page.waitForTimeout(120)
      mouse("mouseup", "1")
      await wait(page)
    })
    mouse("mousemove", "730", "420")
    await page.waitForTimeout(1500)
  } finally {
    video.stdin.end("q")
    expect((await closed)[0]).toBe(0)
  }
}

test("sidebar opening, plus, typing and first send with saved defaults", async ({ obsidian: { page }, home }) => {
  const win = mouse("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
  expect(win).toMatch(/^\d+$/)
  mouse("windowmove", win, "0", "0", "windowsize", win, "1200", "800", "windowfocus", win)
  await page.setViewportSize({ width: 1200, height: 800 })
  const message = "Plan our team meeting."
  const answer = "Start with updates and agree on next steps."
  const claude = writeFakeAgent(home!)
  const agent = writeFakeAgent(home!, {
    host: "antigravity", models: ["gemini-4-neon", "gemini-4-carbon"], turns: [[reply(answer)]],
  })
  await page.evaluate(({ id, path }) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      aiTaskEnabledHosts: ["claude", "antigravity"], aiTaskAntigravityPath: path,
      aiTaskDefaultHost: "antigravity", aiTaskAgentDefaults: { antigravity: { modelId: "gemini-4-carbon", effort: "medium" } },
    })
  }, { id: PLUGIN_ID, path: agent.cli })
  await enableAiTasks(page, claude.cli)
  mouse("mousemove", "730", "420")
  await reveal(page)
  expect(await input(page).isVisible()).toBe(candidate)
  await wait(page)
  await page.evaluate(() => window.app.workspace.rightSplit.setSize(540))
  expect(await snapshot(page, "open", agent)).toMatchObject({ input: candidate, list: !candidate, starts: 0, prompts: 0 })
  if (candidate) await expect(input(page)).toHaveAttribute("placeholder", /Antigravity/)
  await record(page, async click => {
    await click(pane(page).locator(".ai-chat__new"))
    await click(page.locator(".menu-item", { hasText: "Antigravity" }).first())
    await expect(input(page)).toHaveAttribute("placeholder", /Antigravity/)
    if (!candidate) await expect.poll(() => agent.starts().length).toBe(1)
    expect(await snapshot(page, "plus", agent)).toMatchObject({ input: true, starts: candidate ? 0 : 1, prompts: 0 })
    await click(input(page))
    await expect(input(page)).toBeFocused()
    expect(agent.starts()).toHaveLength(candidate ? 0 : 1)
    await page.keyboard.type(message, { delay: 95 })
    await expect(input(page)).toHaveValue(message)
    await expect(input(page)).toBeFocused()
    await expect.poll(() => events(agent), { timeout: 20000 }).toContain("session/new")
    expect(await snapshot(page, "typed", agent)).toMatchObject({ starts: 1, prompts: 0 })
    expect(agent.messages()).toEqual([])
    await click(pane(page).locator(".ai-chat__send"))
    await expect(replies(page)).toHaveText([answer], { timeout: 20000 })
    await expect(pane(page).locator(".ai-chat__user-text")).toHaveText([message])
  })
  const sent = await snapshot(page, "sent", agent)
  expect(sent).toMatchObject({ starts: 1, prompts: 1, replies: [answer] })
  expect(sent.order).toEqual(["started", "initialize", "session/new", "model=gemini-4-carbon", "effort=medium", "session/prompt"])
  expect(agent.messages()).toEqual([message])
  expect(claude.starts()).toEqual([])
})

const ids = ["77777777-7777-4777-8777-777777777777", "88888888-8888-4888-8888-888888888888"]
const titles = ["Packing", "Garden"]
const answers = ["Pack the books first.", "Water the plants on Monday."]

async function history(page: Page, home: string, readable: boolean) {
  const cwd = await page.evaluate(() => window.app.vault.adapter.getBasePath())
  const dir = home + "/.claude/projects/p"
  mkdirSync(dir, { recursive: true })
  for (const [i, id] of ids.entries()) {
    const lines = [
      { type: "user", cwd, ...(readable && { uuid: i + "-a", parentUuid: null }), message: { role: "user", content: "Help with " + titles[i] } },
      { type: "assistant", cwd, ...(readable && { uuid: i + "-b", parentUuid: i + "-a" }),
        message: { role: "assistant", id: "m" + i, content: [{ type: "text", text: answers[i] }] } },
      { type: "ai-title", aiTitle: titles[i] },
    ]
    writeFileSync(dir + "/" + id + ".jsonl", lines.map(line => JSON.stringify(line)).join("\n") + "\n")
  }
  const agent = writeFakeAgent(home, { past: { [ids[0]]: [
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "Help with Packing" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fetched by ACP." } },
  ] } })
  await enableAiTasks(page, agent.cli)
  return agent
}

async function selectRow(page: Page, i: number) {
  const list = pane(page).locator(".ai-chat__list")
  if (!(await list.isVisible())) await pane(page).locator(".ai-chat__back").click()
  await expect(list).toBeVisible()
  await list.locator(".ai-chat__row[data-session]", { hasText: titles[i] }).click()
}

test("history tabs switch, restore the last conversation on restart and close", async ({ obsidian, home }) => {
  test.setTimeout(120000)
  let page = obsidian.page
  const agent = await history(page, home!, true)
  await reveal(page)
  for (const i of [0, 1]) {
    await selectRow(page, i)
    await expect(replies(page)).toHaveText([answers[i]])
  }
  await expect(tabs(page)).toHaveText(titles)
  await tabs(page).first().getByRole("tab").click()
  await expect(replies(page)).toHaveText([answers[0]])
  const before = await snapshot(page, "switched", agent)
  expect(before).toMatchObject({ starts: 0, prompts: 0, active: [titles[0]] })
  if (candidate) expect(before.saved).toEqual({ ids: ids.map(id => "claude:" + id), active: "claude:" + ids[0] })
  await obsidian.reopen()
  page = obsidian.page
  await enableAiTasks(page, agent.cli)
  const existingLeaf = await reveal(page)
  await expect(tabs(page)).toHaveCount(candidate ? 2 : 0)
  if (candidate) await expect(replies(page)).toHaveText([answers[0]])
  const restored = await snapshot(page, "restart", agent)
  save("restore", { existingLeaf, before, restored })
  expect(restored).toMatchObject({ tabs: candidate ? titles : [], active: candidate ? [titles[0]] : [], starts: 0, prompts: 0 })
  if (!candidate) await selectRow(page, 1)
  else {
    await active(page).locator(".ai-chat__open-tab-close").click()
    await expect(replies(page)).toHaveText([answers[1]])
  }
  await expect(active(page)).toHaveText(titles[1])
  await active(page).locator(".ai-chat__open-tab-close").click()
  await expect(tabs(page)).toHaveCount(candidate ? 1 : 0)
  expect(await snapshot(page, "closed", agent)).toMatchObject({ starts: 0, prompts: 0, input: candidate, list: !candidate })
  if (candidate) {
    await expect(input(page)).toHaveValue("")
    await pane(page).locator(".ai-chat__back").click()
  }
  await expect(pane(page).locator(".ai-chat__list")).toBeVisible()
  expect(await snapshot(page, "list", agent)).toMatchObject({ starts: 0, prompts: 0, input: false, list: true })
})

test("history without locally readable messages loads only on explicit row selection", async ({ obsidian, home }) => {
  test.setTimeout(120000)
  const agent = await history(obsidian.page, home!, false)
  await obsidian.page.evaluate(({ key, id }) => window.app.saveLocalStorage(key, { ids: [id], active: id }), { key, id: "claude:" + ids[0] })
  await obsidian.reopen()
  const page = obsidian.page
  await enableAiTasks(page, agent.cli)
  await reveal(page)
  if (candidate) {
    await expect(active(page)).toHaveText(titles[0])
    await active(page).getByRole("tab").click()
    await expect(pane(page).locator(".ai-chat__messages").getByText("Back to the list")).toBeVisible()
  }
  expect(await snapshot(page, "passive", agent)).toMatchObject({ starts: 0, prompts: 0, replies: [] })
  await selectRow(page, 0)
  await expect(replies(page)).toHaveText(["Fetched by ACP."], { timeout: 20000 })
  expect(await snapshot(page, "explicit", agent)).toMatchObject({ starts: 1, prompts: 0 })
  expect(agent.received().filter(r => r.method === "session/load").map(r => r.params.sessionId)).toEqual([ids[0]])
})

test("unsent project input starts fresh after restart with its explicit choices", async ({ obsidian, home }) => {
  test.setTimeout(120000)
  let page = obsidian.page
  const agent = writeFakeAgent(home!, { turns: [[reply("Review the course outline.")]] })
  await enableAiTasks(page, agent.cli)
  await page.evaluate(async id => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.projectsFolder = "Projects"
    await plugin.saveSettings()
  }, PLUGIN_ID)
  const instruction = "Use the course checklist."
  await createNotes(page, {
    [PROJECT]: '---\nstatus: in-progress\nai_instructions: "[[Rooms/AGENTS]]"\n---\n',
    "Rooms/AGENTS.md": "---\ntitle: Course instructions\n---\n" + instruction,
  })
  await reveal(page)
  await pane(page).locator(".ai-chat__back").click()
  await pane(page).locator(".ai-chat__list-heading").getByRole("button", { name: "New chat" }).click()
  await page.locator(".menu .menu-item", { hasText: "Course site" }).click()
  await expect(input(page)).toBeVisible()
  expect(agent.starts()).toHaveLength(0)
  await input(page).fill("Unsent notes")
  await expect(pane(page).locator(".ai-chat__pickers button", { hasText: "Mode:" })).toBeVisible({ timeout: 20000 })
  await pane(page).locator(".ai-chat-model-picker__trigger").click()
  const dialog = page.getByRole("dialog", { name: "Choose AI model" })
  await dialog.locator('[data-effort="low"]').click()
  await dialog.locator('[data-model-id="sonnet"]').click()
  const startup = ["started", "initialize", "session/new", "model=sonnet", "effort=low"]
  await expect.poll(() => events(agent)).toEqual(startup)
  const before = await snapshot(page, "unsent", agent)
  expect(before).toMatchObject({ starts: 1, prompts: 0 })
  expect(JSON.stringify(before.saved)).not.toContain("Unsent notes")
  await obsidian.reopen()
  page = obsidian.page
  await enableAiTasks(page, agent.cli)
  await reveal(page)
  const restored = await snapshot(page, "unsent-restored", agent)
  expect(restored).toMatchObject({ starts: 1, prompts: 0, order: startup })
  await expect(input(page)).toHaveValue("")
  const message = "How should we start?"
  await input(page).fill(message)
  await expect.poll(() => events(agent), { timeout: 20000 }).toEqual([...startup, ...startup])
  expect(await snapshot(page, "unsent-retyped", agent)).toMatchObject({ starts: 2, prompts: 0 })
  await pane(page).locator(".ai-chat__send").click()
  await expect(replies(page)).toHaveText(["Review the course outline."])
  await expect(pane(page).locator(".ai-chat__user-text")).toHaveText([message])
  const sent = await snapshot(page, "unsent-sent", agent)
  const [prompt] = agent.messages()
  const payload = JSON.stringify(agent.received().find(r => r.method === "session/prompt")?.params)
  const proof = { instruction: payload.includes(instruction), occurrences: prompt.split(message).length - 1,
    oldText: payload.includes("Unsent notes"), startsAfterRestart: sent.starts - before.starts }
  save("project", proof)
  expect(sent).toMatchObject({ prompts: 1, order: [...startup, ...startup, "session/prompt"] })
  expect(proof).toEqual({ instruction: true, occurrences: 1, oldText: false, startsAfterRestart: 1 })
})

test("middle Bot keeps its draft and attachment while a new right chat sends", async ({ obsidian: { page }, home }) => {
  const agent = writeFakeAgent(home!, { turns: [[reply("The page is ready.")]] })
  await enableAiTasks(page, agent.cli)
  await makeBot(page)
  await page.setViewportSize({ width: 1920, height: 900 })
  const middle = botView(page).locator(".ai-chat")
  await botView(page).getByRole("button", { name: "Talk to the bot" }).click()
  const draft = "Check the course plan later"
  await middle.locator("textarea").fill(draft)
  await middle.locator('input[type="file"]').setInputFiles({
    name: "plan.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
  })
  const image = middle.getByRole("img", { name: "plan.png" })
  await expect(image).toBeVisible()
  await expect.poll(() => events(agent)).toContain("session/new")
  const initial = agent.starts().length
  await reveal(page)
  await pane(page).getByRole("button", { name: "Back to the list" }).click()
  await pane(page).locator(".ai-chat__list-nav").getByRole("button", { name: "New chat" }).click()
  await expect(input(page)).toHaveValue("")
  await expect(pane(page).locator(".ai-chat__attachments img")).toHaveCount(0)
  const opened = await snapshot(page, "bot-new", agent)
  expect(opened).toMatchObject({ starts: initial, prompts: 0 })
  const message = "Check the page."
  await input(page).fill(message)
  await expect.poll(() => agent.starts().length).toBe(initial + 1)
  expect(agent.messages()).toEqual([])
  await pane(page).locator(".ai-chat__send").click()
  await expect(replies(page)).toHaveText(["The page is ready."])
  await expect(middle.locator("textarea")).toHaveValue(draft)
  await expect(image).toBeVisible()
  await page.screenshot({ path: out + "bot-both.png" })
  const sent = await snapshot(page, "bot-sent", agent)
  const payload = JSON.stringify(agent.received().find(r => r.method === "session/prompt")?.params)
  const proof = { rightOnOpen: opened.starts - initial, rightOnSend: sent.starts - initial, prompts: sent.prompts,
    middleDraft: await middle.locator("textarea").inputValue() === draft, middleAttachment: await image.isVisible(),
    crossed: payload.includes(draft) || payload.includes('"type":"image"') }
  save("bot", proof)
  expect(agent.messages()).toEqual([message])
  expect(proof).toEqual({ rightOnOpen: 0, rightOnSend: 1, prompts: 1, middleDraft: true, middleAttachment: true, crossed: false })
})
