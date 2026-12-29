import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, writeNodeCli } from "../../helpers/aiTask"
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
type Workspace = {
  getLeavesOfType(type: string): { setViewState(state: object): Promise<void> }[]
  getRightLeaf(split: boolean): { setViewState(state: object): Promise<void> }
  revealLeaf(leaf: unknown): Promise<void>
  rightSplit: { setSize(width: number): void }
}

function events(agent: FakeAgent) {
  return agent.received().flatMap(({ method, params }) => {
    if (method === "session/set_config_option") return [params.configId + "=" + params.value]
    return ["started", "initialize", "session/new", "session/load", "session/prompt"].includes(method) ? [method] : []
  })
}

// The history command explicitly requests the list. Reveal the registered view as Obsidian does.
async function reveal(page: Page) {
  const existing = await page.evaluate(async () => {
    const ws = window.app.workspace as unknown as Workspace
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
  await page.evaluate(() => (window.app.workspace as unknown as Workspace).rightSplit.setSize(540))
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
  const cwd = await page.evaluate(() => (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath())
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
  await obsidian.page.evaluate(({ key, id }) => (window.app as unknown as {
    saveLocalStorage(key: string, data: object): void
  }).saveLocalStorage(key, { ids: [id], active: id }), { key, id: "claude:" + ids[0] })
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

const modeButton = (page: Page) => pane(page).locator(".ai-chat__picker", { hasText: /^Mode: / })
async function changeAI(page: Page, host: "claude" | "cursor") {
  await pane(page).locator(".ai-chat-model-picker__trigger").click()
  const dialog = page.getByRole("dialog", { name: "Choose AI model" })
  await dialog.locator('[data-host="' + host + '"]').click()
  await dialog.getByRole("button", { name: "Apply" }).click()
  await expect(input(page)).toHaveAttribute("placeholder", host === "claude" ? /Claude/ : /Cursor/)
}

async function renameProject(page: Page, name: string) {
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Course site" }).locator(".project-board-card__menu").click()
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  const dialog = page.locator(".modal.project-edit-modal")
  await dialog.locator(".project-edit-title").fill("Lessons")
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.locator(".project-board-card", { hasText: "Lessons" })).toBeVisible()
  await page.screenshot({ path: out + name + "-board.png" })
}

const projectRoutes = ["restart", "close-plus", "switch", "rename-before", "rename-before-restart", "rename-after-restart"]
for (const route of projectRoutes) test("unsent project " + route, async ({ obsidian, home }) => {
  test.setTimeout(120000)
  let page = obsidian.page
  await page.setViewportSize({ width: 1600, height: 900 })
  const agent = writeFakeAgent(home!, { turns: [[reply("Review the course outline.")]] })
  const cursor = writeFakeAgent(home!, { host: "cursor" })
  await enableAiTasks(page, agent.cli)
  await page.evaluate(async id => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    Object.assign(plugin.settings, { projectsFolder: "Projects", projectBoardView: "board" })
    await plugin.saveSettings()
  }, PLUGIN_ID)
  const instruction = "Use the course checklist."
  await createNotes(page, {
    [PROJECT]: '---\nstatus: in-progress\nai_instructions: "[[Rooms/AGENTS]]"\n---\n',
    "Rooms/AGENTS.md": "---\ntitle: Course instructions\n---\n" + instruction,
  })
  await reveal(page)
  const chooseProject = async () => {
    await pane(page).locator(".ai-chat__back").click()
    await pane(page).locator(".ai-chat__list-heading").getByRole("button", { name: "New chat" }).click()
    await page.locator(".menu .menu-item", { hasText: "Course site" }).click()
    await expect(input(page)).toBeVisible()
  }
  await chooseProject()
  expect(agent.starts()).toHaveLength(0)
  const name = "project-" + route
  const renamed = route.startsWith("rename")
  const pretyped = !route.startsWith("rename-before")
  const project = renamed ? "Projects/Lessons.md" : PROJECT
  if (pretyped) {
    await input(page).fill("Unsent notes")
    await expect(modeButton(page)).toHaveText("Mode: Auto", { timeout: 20000 })
    await pane(page).locator(".ai-chat-model-picker__trigger").click()
    const dialog = page.getByRole("dialog", { name: "Choose AI model" })
    await dialog.locator('[data-effort="low"]').click()
    await dialog.locator('[data-model-id="sonnet"]').click()
    await expect.poll(() => agent.chosen("effort")).toEqual(["low"])
    const original = await active(page).getAttribute("data-tab")
    if (route === "close-plus") {
      await input(page).fill("")
      await active(page).locator(".ai-chat__open-tab-close").click()
      await expect(active(page)).not.toHaveAttribute("data-tab", original!)
      await chooseProject()
    }
    if (route === "switch") {
      await changeAI(page, "cursor")
      await expect(input(page)).toHaveValue("Unsent notes")
      await changeAI(page, "claude")
    }
    await expect(active(page)).toHaveAttribute("data-tab", original!)
  }
  if (renamed) await renameProject(page, name)
  const before = await snapshot(page, name + "-before", agent)
  expect(before).toMatchObject({ starts: Number(pretyped), prompts: 0 })
  expect(JSON.stringify(before.saved)).not.toContain("Unsent notes")
  expect.soft(JSON.stringify(before.saved)).toContain(project)
  if (route !== "rename-before") {
    await obsidian.reopen()
    page = obsidian.page
    await enableAiTasks(page, agent.cli)
    await reveal(page)
    const restored = await snapshot(page, name + "-restored", agent)
    expect(restored).toMatchObject({ starts: before.starts, prompts: 0, order: before.order })
    await expect(input(page)).toHaveValue("")
  }
  const message = "How should we start?"
  await input(page).fill(message)
  await expect(modeButton(page)).toHaveText("Mode: Auto", { timeout: 20000 })
  if (pretyped) await expect.poll(() => agent.chosen("effort")).toEqual(["low", "low"])
  const typed = await snapshot(page, name + "-typed", agent)
  expect(typed).toMatchObject({ starts: before.starts + 1, prompts: 0 })
  await pane(page).locator(".ai-chat__send").click()
  await expect(replies(page)).toHaveText(["Review the course outline."])
  await expect(pane(page).locator(".ai-chat__user-text")).toHaveText([message])
  const sent = await snapshot(page, name + "-sent", agent)
  const current = await active(page).getAttribute("data-tab")
  const origin = await page.evaluate(({ id, current }) => {
    const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { getRun(id: string): { origin?: {project?: string} } } }
    return plugin.aiTaskManager.getRun(current!)?.origin?.project
  }, { id: PLUGIN_ID, current })
  const [prompt] = agent.messages()
  save(name, { origin, prompt, order: sent.order, startsAfter: sent.starts - before.starts })
  expect(origin).toBe(project)
  expect(prompt.split(instruction)).toHaveLength(2)
  expect(prompt.split(message)).toHaveLength(2)
  expect(prompt).not.toContain("Unsent notes")
  expect(sent.prompts).toBe(1)
  expect(sent.order.filter(x => x === "session/new")).toHaveLength(before.starts + 1)
  expect(sent.order).not.toContain("session/load")
  expect(sent.order.at(-1)).toBe("session/prompt")
  expect(agent.chosen("mode")).toEqual(Array(before.starts + 1).fill("auto"))
  if (pretyped) {
    expect(agent.chosen("model")).toEqual(["sonnet", "sonnet"])
    expect(agent.chosen("effort")).toEqual(["low", "low"])
  }
  expect(cursor.starts()).toHaveLength(0)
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

const modes = {
  claude: { label: "Claude", automatic: "Auto", manual: "Manual", autoId: "auto", manualId: "default" },
  codex: { label: "Codex", automatic: "Auto review", manual: "Workspace access", autoId: "agent", manualId: "workspace-write" },
}

function gatedAgent(home: string, host: keyof typeof modes, scenario: string) {
  const agent = writeFakeAgent(home, { turns: [[reply("Ready.")]] })
  const bin = home + "/.local/bin"
  const path = bin + "/claude-agent-acp.js"
  let script = readFileSync(path, "utf8")
  const { autoId, manualId, automatic, manual } = modes[host]
  const line = /^ +\{ id: "mode", category: "mode", .*$/gm
  expect(script.match(line)).toHaveLength(1)
  if (host === "codex") script = script.replace(line, JSON.stringify({
    id: "mode", category: "mode", name: "Mode", type: "select", currentValue: manualId,
    options: [{ value: manualId, name: manual }, { value: autoId, name: automatic }],
  }) + ",")
  const dispatch = "void answer(message).then((result) => send({ id: message.id, result }))"
  expect(script.split(dispatch)).toHaveLength(2)
  const target = scenario === "auto" ? autoId : manualId
  const monitored = script.replace(dispatch, `void (async () => {
    const { method, params, id } = message
    const mode = () => config.find(o => o.id === "mode").currentValue
    const trace = stage => record({method: "proof/" + stage, params: { host: "${host}", mode: mode() }})
    if (method === "session/set_config_option" && params.configId === "mode" && params.value === "${target}") {
      trace("waiting")
      while (!fs.existsSync(path.join(process.env.HOME, "release"))) await new Promise(resolve => setTimeout(resolve, 20))
      if (${scenario === "refuse"}) {
        trace("refused")
        send({ id, error: { code: -32602, message: "Mode refused" } })
        return
      }
    }
    if (method === "session/prompt") trace("received")
    const result = await answer(message)
    if (method === "session/set_config_option" && params.configId === "mode") trace("applied")
    send({ id, result })
  })()`)
  if (host === "codex") writeNodeCli(bin, "codex-acp", monitored)
  else writeFileSync(path, monitored)
  return agent
}

for (const host of ["claude", "codex"] as const) for (const scenario of ["auto", "manual", "refuse"]) {
  test("permission gate " + host + " " + scenario, async ({ obsidian: { page }, home }) => {
    const agent = gatedAgent(home!, host, scenario)
    const name = host + "-" + scenario
    const { label, automatic, manual, autoId, manualId } = modes[host]
    const trace = (stage: string) => agent.received().filter(r => r.method === "proof/" + stage).map(r => r.params)
    await page.evaluate(({id, host}) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.aiTaskDefaultHost = host
    }, {id: PLUGIN_ID, host})
    await enableAiTasks(page, agent.cli)
    await reveal(page)
    await pane(page).locator(".ai-chat__new").click()
    await page.locator(".menu-item", { hasText: label }).first().click()
    await expect(input(page)).toBeVisible()
    const opened = await snapshot(page, name + "-new", agent)
    if (candidate) expect(opened.starts).toBe(0)
    expect(opened.prompts).toBe(0)
    const message = "Check the outline."
    await input(page).fill(message)
    const picker = modeButton(page)
    await expect(picker).toHaveText("Mode: " + automatic, { timeout: 20000 })
    if (scenario !== "auto") {
      await expect.poll(() => trace("applied")).toEqual([{ host, mode: autoId }])
      await wait(page)
      await picker.click()
      await page.locator(".menu .menu-item-title", { hasText: manual }).first().click()
    }
    await expect.poll(() => trace("waiting").length).toBe(1)
    const selected = scenario === "auto" ? automatic : manual
    await expect(picker).toHaveText("Mode: " + selected)
    expect(agent.messages()).toHaveLength(0)
    await pane(page).locator(".ai-chat__send").click()
    await expect(input(page)).toHaveValue("")
    const pending = await snapshot(page, name + "-pending", agent)
    expect(pending).toMatchObject({ starts: 1, prompts: 0 })
    writeFileSync(home + "/release", "ready")
    if (scenario === "refuse") {
      await expect(pane(page).locator(".ai-chat__queued-label")).toHaveText("Not sent")
      await expect(pane(page).locator(".ai-chat__queued-text")).toHaveText(message)
      await expect(pane(page).locator(".ai-chat__notice", { hasText: "Mode refused" })).toBeVisible()
    } else {
      await expect(replies(page)).toHaveText(["Ready."])
      await expect(picker).toHaveText("Mode: " + selected)
    }
    const final = await snapshot(page, name + "-final", agent)
    save(name, { label: await picker.textContent(), order: final.order, applied: trace("applied"),
      received: trace("received"), refused: trace("refused"), beforeRelease: pending.prompts })
    expect(final.starts).toBe(1)
    expect(agent.chosen("mode")).toEqual(scenario === "auto" ? [autoId] : [autoId, manualId])
    expect(trace("received")).toEqual(scenario === "refuse" ? [] : [{ host, mode: scenario === "auto" ? autoId : manualId }])
    expect(agent.messages()).toEqual(scenario === "refuse" ? [] : [message])
  })
}

async function attach(page: Page) {
  await pane(page).locator('input[type="file"]').setInputFiles({
    name: "draft.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
  })
  await expect(pane(page).getByRole("img", { name: "draft.png" })).toBeVisible()
}

test("boundary attachment and selection start only at explicit send", async ({ obsidian: { page }, home }) => {
  const agent = writeFakeAgent(home!)
  await page.evaluate(() => (window.app as unknown as { saveLocalStorage(k: string, v: object): void })
    .saveLocalStorage("taskchute-plus.ai-model-catalog", { version: 1, hosts: { claude: { fetchedAt: Date.now(),
      models: [{ id: "sonnet", label: "Sonnet", reasoningLevels: ["low", "high"] }] } } }))
  await enableAiTasks(page, agent.cli)
  await reveal(page)
  await pane(page).locator(".ai-chat-model-picker__trigger").click()
  const dialog = page.getByRole("dialog", { name: "Choose AI model" })
  await dialog.locator('[data-effort="low"]').click()
  await dialog.locator('[data-model-id="sonnet"]').click()
  await attach(page)
  expect(await snapshot(page, "attachment", agent)).toMatchObject({ starts: 0, prompts: 0 })
  await pane(page).locator(".ai-chat__send").click()
  await expect(replies(page)).toHaveText(["Done."], { timeout: 20000 })
  const sent = await snapshot(page, "attachment-sent", agent)
  expect(sent).toMatchObject({ starts: 1, prompts: 1 })
  expect(sent.order.at(-1)).toBe("session/prompt")
  expect(agent.chosen("mode")).toEqual(["auto"])
  expect(agent.chosen("model")).toEqual(["sonnet"])
  expect(agent.chosen("effort")).toEqual(["low"])
  const blocks = agent.received().find(r => r.method === "session/prompt")!.params.prompt as { type: string }[]
  expect(blocks.filter(b => b.type === "image")).toHaveLength(1)
})

test("boundary AI off and on keeps one draft and image", async ({ obsidian: { page }, home }) => {
  const agent = await history(page, home!, true)
  await reveal(page)
  const text = "Check the draft"
  await input(page).fill(text)
  await expect(modeButton(page)).toHaveText("Mode: Auto", { timeout: 20000 })
  await attach(page)
  await snapshot(page, "toggle-before", agent)
  await selectRow(page, 0)
  await expect(replies(page)).toHaveText([answers[0]])
  const popup = page.context().waitForEvent("page", { timeout: 5000 }).catch(() => null)
  await page.evaluate(id => {
    const plugin = window.app.plugins.plugins[id] as { licenseManager: { syncFromServer(): Promise<unknown> } }
    plugin.licenseManager.syncFromServer = async () => ({ status: "active" })
    window.app.setting.open()
    window.app.setting.openTabById(id)
    const tab = window.app.setting.activeTab as { update?: () => void } | null
    tab?.update?.()
  }, PLUGIN_ID)
  const settings = (await popup) ?? page
  const enabled = settings.locator(".setting-item", { hasText: "Enable AI tasks" }).locator(".checkbox-container")
  const pro = settings.locator(".setting-item", { hasText: "Pro settings" }).first()
  await expect(enabled.or(pro).first()).toBeVisible()
  if (!(await enabled.isVisible())) await pro.click()
  await expect(enabled).toHaveClass(/is-enabled/)
  await enabled.click()
  await expect(tabs(page)).toHaveCount(0)
  await expect(enabled).not.toHaveClass(/is-enabled/)
  await enabled.click()
  await expect(enabled).toHaveClass(/is-enabled/)
  await page.evaluate(() => window.app.setting.close())
  await expect(tabs(page)).toHaveCount(2)
  await expect(replies(page)).toHaveText([answers[0]])
  await expect(input(page)).toHaveValue("")
  await expect(pane(page).locator(".ai-chat__attachment img")).toHaveCount(0)
  await tabs(page).first().getByRole("tab").click()
  const after = await snapshot(page, "toggle-after", agent)
  await expect(input(page)).toHaveValue(text)
  await expect(pane(page).locator(".ai-chat__attachment img")).toHaveCount(1)
  await expect(active(page)).toHaveAttribute("data-tab", /^new:claude:/)
  expect(after).toMatchObject({ starts: 1, prompts: 0 })
})

test("boundary AI round trip leaves both drafts separate", async ({ obsidian: { page }, home }) => {
  const claude = await history(page, home!, true)
  const cursor = writeFakeAgent(home!, { host: "cursor" })
  await reveal(page)
  await input(page).fill("Claude draft")
  await expect(modeButton(page)).toHaveText("Mode: Auto", { timeout: 20000 })
  await attach(page)
  const first = await active(page).getAttribute("data-tab")
  await selectRow(page, 0)
  await expect(replies(page)).toHaveText([answers[0]])
  await pane(page).locator(".ai-chat__new").click()
  await page.locator(".menu-item", { hasText: "Cursor" }).first().click()
  await expect(input(page)).toHaveValue("")
  await input(page).fill("Cursor draft")
  await expect.poll(() => events(cursor), { timeout: 20000 }).toContain("session/new")
  const second = await active(page).getAttribute("data-tab")
  await changeAI(page, "claude")
  await expect(active(page)).toHaveAttribute("data-tab", first!)
  await expect(input(page)).toHaveValue("Claude draft")
  await expect(pane(page).locator(".ai-chat__attachment img")).toHaveCount(1)
  expect(await snapshot(page, "draft-claude", claude)).toMatchObject({ starts: 1, prompts: 0 })
  await pane(page).locator('[data-tab="' + second + '"] [role="tab"]').click()
  await expect(input(page)).toHaveValue("Cursor draft")
  await expect(pane(page).locator(".ai-chat__attachment img")).toHaveCount(0)
  expect(await snapshot(page, "draft-cursor", cursor)).toMatchObject({ starts: 1, prompts: 0 })
  expect(claude.messages()).toEqual([])
})
