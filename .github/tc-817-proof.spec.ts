import { execFileSync, spawn } from "node:child_process"
import { createHash } from "node:crypto"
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
    await page.waitForTimeout(650)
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

test("sidebar opening, plus, typing and first send with saved defaults", async ({ obsidian: { page, vaultDir }, home }) => {
  const hashes: Record<string, string> = {}
  for (const file of ["main.js", "styles.css", "manifest.json"]) {
    const installed = readFileSync(vaultDir + "/.obsidian/plugins/" + PLUGIN_ID + "/" + file)
    expect(installed.equals(readFileSync(process.env.TASKCHUTE_E2E_PLUGIN_DIR + "/" + file))).toBe(true)
    hashes[file] = createHash("sha256").update(installed).digest("hex")
  }
  save("installed", hashes)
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
  await record(page, async click => {
    await reveal(page)
    expect(await input(page).isVisible()).toBe(candidate)
    await wait(page)
    await page.evaluate(() => (window.app.workspace as unknown as Workspace).rightSplit.setSize(540))
    expect(await snapshot(page, "open", agent)).toMatchObject({ input: candidate, list: !candidate, starts: 0, prompts: 0 })
    if (candidate) await expect(input(page)).toHaveAttribute("placeholder", /Antigravity/)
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

async function history(page: Page, home: string, readable: boolean, first = "Help with Packing") {
  const cwd = await page.evaluate(() => (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath())
  const dir = home + "/.claude/projects/p"
  mkdirSync(dir, { recursive: true })
  for (const [i, id] of ids.entries()) {
    const lines = [
      { type: "user", cwd, ...(readable && { uuid: i + "-a", parentUuid: null }), message: { role: "user", content: i ? "Help with " + titles[i] : first } },
      { type: "assistant", cwd, ...(readable && { uuid: i + "-b", parentUuid: i + "-a" }),
        message: { role: "assistant", id: "m" + i, content: [{ type: "text", text: answers[i] }] } },
      { type: "ai-title", aiTitle: titles[i] },
    ]
    writeFileSync(dir + "/" + id + ".jsonl", lines.map(line => JSON.stringify(line)).join("\n") + "\n")
  }
  const agent = writeFakeAgent(home, { past: { [ids[0]]: [
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: first } },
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

test("right list Enter targets the live chat and the original history session", async ({ obsidian: { page }, home }) => {
  const win = mouse("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
  expect(win).toMatch(/^\d+$/)
  mouse("windowmove", win, "0", "0", "windowsize", win, "1440", "900", "windowfocus", win)
  await page.setViewportSize({ width: 1440, height: 900 })
  const agent = await history(page, home!, true)
  const root = pane(page)
  const list = root.locator(".ai-chat__list")
  const toggle = root.locator(".ai-chat__toggle-list")
  const log: object[] = []
  const sample = async (step: string) => {
    log.push({ step, active: await active(page).evaluateAll(rows => rows.map(row => row.getAttribute("data-tab"))),
      input: await input(page).evaluateAll(els => els.map(el => (el as HTMLTextAreaElement).value)),
      focused: await input(page).evaluateAll(els => els.some(el => el === document.activeElement)),
      starts: agent.starts().length, received: prompts(agent).length })
  }
  try {
    await reveal(page)
    await page.evaluate(() => (window.app.workspace as unknown as Workspace).rightSplit.setSize(800))
    await expect(root).toHaveCSS("width", "800px")
    await expect(list).toBeVisible()
    await sample("opened")
    expect(events(agent)).toEqual([])
    await root.locator(".ai-chat__new").click()
    await page.locator(".menu-item", { hasText: "Claude" }).first().click()
    await expect(input(page)).toBeVisible()
    const chat = (await root.locator(".ai-chat__chat").boundingBox())!
    const right = (await list.boundingBox())!
    save("wide-layout", { chat, right })
    expect(right.width).toBe(240)
    expect(right.x).toBe(chat.x + chat.width)
    expect(await snapshot(page, "wide-open", agent)).toMatchObject({ starts: candidate ? 0 : 1, prompts: 0 })
    await toggle.click()
    await expect(list).toBeHidden()
    await say(page, "Current outline")
    await expect(replies(page)).toHaveText(["Done."], { timeout: 20000 })
    const live = await recipient(page)
    expect(live.session).toBeTruthy()
    expect(live.host).toBe("claude")
    expect(prompts(agent).map(p => p.sessionId)).toEqual([live.session])
    const sent = ["Current outline"]
    for (const kind of ["run", "session"]) {
      const past = kind === "session"
      const id = past ? ids[0] : live.run
      const text = past ? "Pack a second box" : "Next lesson"
      await page.evaluate(id => window.app.commands.executeCommandById(id + ":open-session-history"), PLUGIN_ID)
      const row = list.locator('.ai-chat__row[data-' + kind + '="' + id + '"]:visible .ai-chat__row-self').first()
      await expect(row).toBeVisible()
      await expect(toggle).toBeDisabled()
      await row.focus()
      await expect(row).toBeFocused()
      await root.screenshot({ path: out + "wide-" + kind + "-row.png" })
      await expect(row).toBeFocused()
      const trace = await root.evaluateHandle(el => {
        const inputs: string[] = []
        el.addEventListener("beforeinput", e => inputs.push((e as InputEvent).inputType), { once: true })
        return inputs
      })
      await page.keyboard.press("Enter")
      await expect(list).toBeHidden()
      await expect(input(page)).toBeFocused()
      await sample(kind + " Enter")
      await expect(input(page)).toHaveValue("")
      await expect(active(page)).toHaveAttribute("data-tab", past ? "claude:" + id : id!)
      if (past) await expect(replies(page)).toHaveText([answers[0]])
      else expect(await recipient(page)).toEqual(live)
      await page.keyboard.type(text)
      await expect(input(page)).toHaveValue(text)
      expect(await trace.jsonValue()).not.toContain("insertLineBreak")
      if (past) await attach(page)
      await sample(kind + " draft")
      expect(await snapshot(page, "wide-" + kind + "-draft", agent)).toMatchObject({ starts: 1, prompts: sent.length })
      expect(agent.messages()).toEqual(sent)
      await input(page).press("Enter")
      sent.push(text)
      await expect.poll(() => agent.messages(), { timeout: 20000 }).toEqual(sent)
      await expect(replies(page).last()).toHaveText("Done.")
      await expect(root.locator(".ai-chat__user-text").last()).toHaveText(text)
      await expect(input(page)).toHaveValue("")
      await sample(kind + " sent")
      expect(await snapshot(page, "wide-" + kind + "-sent", agent)).toMatchObject({ starts: past ? 2 : 1, prompts: sent.length })
      expect(prompts(agent).at(-1)?.sessionId).toBe(past ? ids[0] : live.session)
    }
    expect(agent.received().filter(r => r.method === "session/load").map(r => r.params.sessionId)).toEqual([ids[0]])
    expect(prompts(agent)[2].prompt).toEqual([expect.objectContaining({ type: "text", text: sent[2] }),
      expect.objectContaining({ type: "image", data: draftImage, mimeType: "image/png" })])
    await expect(composerImages(page)).toHaveCount(0)
    await expect(root.locator(".ai-chat__messages .ai-chat__attachment img")).toHaveCount(1)
  } catch (error) {
    await page.screenshot({ path: out + "wide-failed.png" }).catch(() => {})
    throw error
  } finally {
    save("wide", { log, order: events(agent), received: prompts(agent),
      loads: agent.received().filter(r => r.method === "session/load").map(r => r.params.sessionId) })
  }
})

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
async function changeAI(page: Page, host: "claude" | "cursor" | "codex") {
  await pane(page).locator(".ai-chat-model-picker__trigger").click()
  const dialog = page.getByRole("dialog", { name: "Choose AI model" })
  await dialog.locator('[data-host="' + host + '"]').click()
  await dialog.getByRole("button", { name: "Apply" }).click()
  await expect(input(page)).toHaveAttribute("placeholder", host === "claude" ? /Claude/ : host === "codex" ? /Codex/ : /Cursor/)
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

async function openProject(page: Page) {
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
  return { instruction, chooseProject }
}

const projectRoutes = ["restart", "close-plus", "switch", "rename-before", "rename-before-restart", "rename-after-restart"]
for (const route of projectRoutes) test("unsent project " + route, async ({ obsidian, home }) => {
  test.setTimeout(120000)
  let page = obsidian.page
  await page.setViewportSize({ width: 1600, height: 900 })
  const agent = writeFakeAgent(home!, { turns: [[reply("Review the course outline.")]] })
  const cursor = writeFakeAgent(home!, { host: "cursor" })
  await enableAiTasks(page, agent.cli)
  const { instruction, chooseProject } = await openProject(page)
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
    buffer: Buffer.from(draftImage, "base64"),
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

function peerScript(path: string, host: keyof typeof modes) {
  let script = readFileSync(path, "utf8")
  const { autoId, manualId, automatic, manual } = modes[host]
  const line = /^ +\{ id: "mode", category: "mode", .*$/gm
  expect(script.match(line)).toHaveLength(1)
  if (host === "codex") script = script.replace(line, JSON.stringify({
    id: "mode", category: "mode", name: "Mode", type: "select", currentValue: manualId,
    options: [{ value: manualId, name: manual }, { value: autoId, name: automatic }],
  }) + ",")
  return script
}

function gatedAgent(home: string, host: keyof typeof modes, scenario: string) {
  const agent = writeFakeAgent(home, { turns: [[reply("Ready.")]] })
  const bin = home + "/.local/bin"
  const path = bin + "/claude-agent-acp.js"
  const script = peerScript(path, host)
  const { autoId, manualId } = modes[host]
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

const draftImage = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
async function attach(page: Page) {
  await pane(page).locator('input[type="file"]').setInputFiles({
    name: "draft.png", mimeType: "image/png",
    buffer: Buffer.from(draftImage, "base64"),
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

async function openToggle(page: Page) {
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
  return enabled
}

async function toggle(page: Page, on: boolean, mark = (_event: string) => {}) {
  mark(on ? "reopen settings" : "open settings")
  const enabled = await openToggle(page)
  if (on) await expect(enabled).not.toHaveClass(/is-enabled/)
  else await expect(enabled).toHaveClass(/is-enabled/)
  mark(on ? "checked off, click on" : "checked on, click off")
  await enabled.click()
  if (on) await expect(enabled).toHaveClass(/is-enabled/)
  else {
    await expect(tabs(page)).toHaveCount(0)
    await expect(enabled).not.toHaveClass(/is-enabled/)
  }
  mark(on ? "checked on, close" : "checked off, close")
  await page.evaluate(() => window.app.setting.close())
  mark("settings closed")
  await wait(page)
}

// Only sample fields of the generated fixture. No page logs, settings objects or raw stack traces.
async function observeC2(page: Page, vault: string, agent: FakeAgent, name: string) {
  const timeline: object[] = []
  const mark = (event: string, data?: object) => timeline.push({ at: Date.now(), event, ...data })
  const source = (url = "") => url.includes("plugin:taskchute-plus") ? "plugin"
    : url.includes("app.js") ? "app" : url.includes("electron") ? "electron" : "unknown"
  const errors = (target: Page, where: string) => {
    target.on("pageerror", error => mark("pageerror", { where,
      kind: /illegal access/i.test(error.message) ? "illegal access" : "other",
      stack: (error.stack ?? "").split("\n").slice(1, 9).map(line => ({
        source: source(line), position: line.match(/\d+:\d+\)?$/)?.[0],
      })),
    }))
    target.on("close", () => mark("window closed", { where }))
  }
  errors(page, "main")
  page.context().on("page", popup => { mark("window opened"); errors(popup, "popup") })
  const cdp = await page.context().newCDPSession(page)
  cdp.on("Runtime.exceptionThrown", ({ exceptionDetails: d }) => {
    mark("exception", { source: source(d.url), line: d.lineNumber, column: d.columnNumber,
      kind: /illegal access/i.test(d.exception?.description ?? d.text) ? "illegal access" : "other",
      frames: d.stackTrace?.callFrames.slice(0, 10).map(f => ({
        source: source(f.url), line: f.lineNumber, column: f.columnNumber,
        fn: /^[A-Za-z0-9_.$ ]{1,70}$/.test(f.functionName) ? f.functionName : undefined,
      })),
    })
  })
  await cdp.send("Runtime.enable")
  const monitor = await page.evaluateHandle(({ id, key }) => {
    type Tab = { id: string; sessionId?: string; draft?: { text: string; attachments: unknown[] } }
    type View = { paneTabs?: Tab[]; closed?: Set<Tab>; manager?: object; chatTab?: Tab; restoringTabs?: object }
    const plugin = window.app.plugins.plugins[id] as {
      settings: { aiTaskEnabled: boolean }; aiTaskManager?: object; aiTaskManagersPendingDisposal?: Set<object>
    }
    const original = plugin.aiTaskManager
    const changes: object[] = []
    let previous = ""
    const describe = (tab: Tab) => ({ id: tab.id, session: tab.sessionId,
      draft: tab.draft?.text, images: tab.draft?.attachments.length })
    const sample = (event?: string) => {
      try {
        const leaves = window.app.workspace.getLeavesOfType("taskchute-ai-chat") as { view: View }[]
        const view = leaves[0]?.view
        const root = document.querySelector(".mod-right-split .ai-chat")
        const state = {
          enabled: plugin.settings.aiTaskEnabled, pending: plugin.aiTaskManagersPendingDisposal?.size,
          manager: !plugin.aiTaskManager ? "none" : plugin.aiTaskManager === original ? "original" : "new",
          bound: !!view?.manager && view.manager === plugin.aiTaskManager, restoring: !!view?.restoringTabs,
          leaves: leaves.length, exists: !!root, visible: !!root?.getClientRects().length,
          selected: view?.chatTab?.id, tabs: Array.from(root?.querySelectorAll<HTMLElement>(".ai-chat__open-tab") ?? [],
            t => ({ id: t.dataset.tab, active: t.classList.contains("is-active"), title: t.textContent })),
          open: view?.paneTabs?.map(describe), closed: Array.from(view?.closed ?? [], describe),
          input: root?.querySelector<HTMLTextAreaElement>(".ai-chat__input")?.value,
          images: root?.querySelectorAll(".ai-chat__attachment img").length,
          replies: Array.from(root?.querySelectorAll(".ai-chat__reply") ?? [], r => r.textContent),
          saved: window.app.loadLocalStorage(key),
        }
        const value = JSON.stringify(state)
        if (event || value !== previous) changes.push({ at: Date.now(), event: event ?? "state", ...state })
        previous = value
        return state
      } catch { changes.push({ at: Date.now(), event: "read failed" }) }
    }
    sample("initial")
    const timer = window.setInterval(sample, 75)
    return { sample, finish: () => { window.clearInterval(timer); sample("end"); return changes } }
  }, { id: PLUGIN_ID, key })
  let previous = ""
  const io = () => {
    let disk: boolean | null = null
    try {
      const data = JSON.parse(readFileSync(vault + "/.obsidian/plugins/" + PLUGIN_ID + "/data.json", "utf8"))
      if (typeof data.aiTaskEnabled === "boolean") disk = data.aiTaskEnabled
    } catch { /* Initial settings may only be in memory. */ }
    const state = { disk, starts: agent.starts().length, prompts: agent.messages().length }
    if (JSON.stringify(state) !== previous) mark("disk and ACP", state)
    previous = JSON.stringify(state)
    return state
  }
  io()
  const timer = setInterval(io, 75)
  const capture = async (stage: string) => {
    await monitor.evaluate((m, label) => m.sample(label), stage)
    io()
    await page.screenshot({ path: out + name + "-" + stage + ".png" })
  }
  return { mark(event: string, data?: object) {
    mark(event, data)
    if (event.startsWith("checked")) io()
  }, capture, io, current: () => monitor.evaluate(m => m.sample("automatic state")), async finish() {
    clearInterval(timer)
    io()
    const changes = await monitor.evaluate(m => m.finish()).catch(() => [])
    save(name + "-timeline", [...timeline, ...changes].sort((a, b) => (a as {at:number}).at - (b as {at:number}).at))
    save(name + "-acp", { ...io(), order: events(agent), received: prompts(agent) })
    await cdp.detach().catch(() => {})
  } }
}

for (const route of ["continuous", "reopen"]) test("C2 " + route, async ({ obsidian: { page, vaultDir }, home }) => {
  const agent = await history(page, home!, true)
  const name = "c2-" + route
  const { mark, capture, io, current, finish } = await observeC2(page, vaultDir, agent, name)
  try {
    await reveal(page)
    const text = "Check the draft"
    await input(page).fill(text)
    await expect(modeButton(page)).toHaveText("Mode: Auto", { timeout: 20000 })
    await attach(page)
    await snapshot(page, name + "-before", agent)
    await expect(input(page)).toHaveValue(text)
    await expect(pane(page).locator(".ai-chat__attachment img")).toHaveCount(1)
    await selectRow(page, 0)
    await expect(replies(page)).toHaveText([answers[0]])
    await expect(active(page)).toHaveText(titles[0])
    await capture("packing")
    if (route === "continuous") {
      mark("open settings")
      const enabled = await openToggle(page)
      await expect(enabled).toHaveClass(/is-enabled/)
      mark("checked on, click off")
      await enabled.click()
      await expect(tabs(page)).toHaveCount(0)
      await expect(enabled).not.toHaveClass(/is-enabled/)
      mark("checked off, click on")
      await enabled.click()
      await expect(enabled).toHaveClass(/is-enabled/)
      mark("checked on, close")
      await page.evaluate(() => window.app.setting.close())
      mark("settings closed")
    } else {
      await toggle(page, false, mark)
      await toggle(page, true, mark)
    }
    mark("automatic check")
    let automaticFailure: unknown
    try {
      await expect(tabs(page)).toHaveCount(2)
      await expect(replies(page)).toHaveText([answers[0]])
      await expect(input(page)).toHaveValue("")
      await expect(pane(page).locator(".ai-chat__attachment img")).toHaveCount(0)
      await expect(active(page)).toHaveText(titles[0])
      await expect(active(page)).toHaveAttribute("data-tab", "claude:" + ids[0])
      expect(await input(page).isVisible()).toBe(true)
      expect(io()).toEqual({ disk: true, starts: 1, prompts: 0 })
      const packing = "claude:" + ids[0]
      const draft = await tabs(page).first().getAttribute("data-tab")
      expect(draft).toMatch(/^new:claude:/)
      expect(await current()).toMatchObject({
        enabled: true, manager: "new", bound: true, selected: packing,
        open: [{ id: draft, draft: text, images: 1 }, { id: packing, session: ids[0] }],
        saved: { ids: [draft, packing], active: packing },
      })
      await capture("automatic")
    } catch (failure) {
      automaticFailure = failure
      mark("automatic failed")
      await capture("automatic-failed")
      if (!(await tabs(page).first().isVisible())) {
        const existing = await page.evaluate(() => window.app.workspace.getLeavesOfType("taskchute-ai-chat").length)
        mark("manual reveal", { existing })
        const ws = await reveal(page)
        mark(ws ? "revealed existing" : "created view")
        await capture("manual")
      } else mark("manual use of visible tabs")
      if (!(await pane(page).locator('.ai-chat__open-tab[data-tab^="new:claude:"]').isVisible())) throw failure
    }
    mark("select original draft")
    await pane(page).locator('.ai-chat__open-tab[data-tab^="new:claude:"]').getByRole("tab").click()
    const after = await snapshot(page, name + "-after", agent)
    await expect(input(page)).toHaveValue(text)
    await expect(pane(page).locator(".ai-chat__attachment img")).toHaveCount(1)
    await expect(active(page)).toHaveAttribute("data-tab", /^new:claude:/)
    expect(after).toMatchObject({ starts: 1, prompts: 0 })
    mark("draft restored")
    mark("explicit send", io())
    await sendImage(page, agent, "claude", text, name, 2)
    mark("delivered", io())
    if (automaticFailure) throw automaticFailure
  } catch (error) {
    await capture("failure").catch(() => mark("capture failed"))
    throw error
  } finally { await finish() }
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

const prompts = (agent: FakeAgent) => agent.received().filter(r => r.method === "session/prompt").map(r => r.params)
const composerImages = (page: Page) => pane(page).locator(".ai-chat__composer .ai-chat__attachment img")
async function recipient(page: Page) {
  const run = await active(page).getAttribute("data-tab")
  return page.evaluate(({id, run}) => {
    const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: {
      getRun(run: string): { host: string } | undefined
      getConversation(run: string): { sessionId?: string } | undefined
    } }
    return { run, host: manager.getRun(run!)?.host, session: manager.getConversation(run!)?.sessionId }
  }, { id: PLUGIN_ID, run })
}

async function sendImage(page: Page, agent: FakeAgent, host: "claude" | "codex", text: string, name: string, starts: number) {
  await input(page).press("Enter")
  await expect(replies(page)).toHaveText(["Done."], { timeout: 20000 })
  const after = await snapshot(page, name + "-sent", agent)
  const target = await recipient(page)
  save(name + "-delivery", { target, received: prompts(agent), order: events(agent) })
  expect(after).toMatchObject({ starts, prompts: 1 })
  expect(target.host).toBe(host)
  expect(target.session).toBeTruthy()
  expect(ids).not.toContain(target.session)
  expect(events(agent)).not.toContain("session/load")
  expect(prompts(agent)).toEqual([expect.objectContaining({
    sessionId: target.session, prompt: [
      expect.objectContaining({ type: "text", text }),
      expect.objectContaining({ type: "image", mimeType: "image/png", data: draftImage }),
    ],
  })])
  await expect(input(page)).toHaveValue("")
  await expect(composerImages(page)).toHaveCount(0)
  await expect(pane(page).locator(".ai-chat__user-text")).toHaveText([text])
  await expect(pane(page).locator(".ai-chat__messages .ai-chat__attachment img")).toHaveCount(1)
}

// Use the stock fake ACP implementation with a second, disjoint config, log and sessions.
function installCodex(home: string) {
  const root = home + "/codex-peer"
  const codex = writeFakeAgent(root, { models: ["gpt-5"] })
  const bin = home + "/.local/bin"
  writeNodeCli(bin, "codex-acp", peerScript(root + "/.local/bin/claude-agent-acp.js", "codex"))
  writeNodeCli(bin, "codex", readFileSync(root + "/.local/bin/claude.js", "utf8"))
  return codex
}

for (const started of [false, true]) test("redirect " + (started ? "after global restart" : "before first input"), async ({ obsidian: { page, vaultDir }, home }) => {
  const name = started ? "redirect-restart" : "redirect-first"
  const text = "Check the draft"
  const claude = writeFakeAgent(home!)
  const codex = installCodex(home!)
  await page.evaluate(id => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, { aiTaskEnabledHosts: ["claude", "codex"], aiTaskDefaultHost: "claude" })
  }, PLUGIN_ID)
  await enableAiTasks(page, claude.cli)
  const { mark, capture, finish } = await observeC2(page, vaultDir, claude, name)
  const check = async (stage: string, host: "claude" | "codex") => {
    await capture(stage)
    const counts = { claude: claude.starts().length, codex: codex.starts().length, received: [prompts(claude), prompts(codex)] }
    mark(stage, counts)
    expect(counts).toEqual({ claude: Number(started), codex: 0, received: [[], []] })
    await expect(active(page)).toHaveAttribute("data-tab", new RegExp("^new:" + host + ":"))
    await expect(input(page)).toHaveValue(text)
    await expect(composerImages(page)).toHaveCount(1)
    await expect(tabs(page)).toHaveCount(1)
  }
  try {
    await reveal(page)
    await expect(input(page)).toHaveAttribute("placeholder", /Claude/)
    if (started) {
      await input(page).fill(text)
      await expect(modeButton(page)).toHaveText("Mode: Auto", { timeout: 20000 })
      await attach(page)
    }
    await capture("before")
    const enabled = await openToggle(page)
    const useClaude = enabled.page().locator('[data-ai-host-toggle="claude"]')
    await expect(useClaude).toHaveClass(/is-enabled/)
    await useClaude.click()
    await expect(useClaude).not.toHaveClass(/is-enabled/)
    await expect(enabled.page().locator('.taskchute-ai-agent-row[data-ai-host="claude"]')).toHaveAttribute("data-ai-enabled", "false")
    await page.evaluate(() => window.app.setting.close())
    if (started) {
      await toggle(page, false, mark)
      await toggle(page, true, mark)
    } else {
      await attach(page)
      await input(page).fill(text)
    }
    const data = JSON.parse(readFileSync(vaultDir + "/.obsidian/plugins/" + PLUGIN_ID + "/data.json", "utf8"))
    mark("saved", { enabled: data.aiTaskEnabledHosts, defaultHost: data.aiTaskDefaultHost })
    expect(data.aiTaskEnabledHosts).toEqual(["codex"])
    expect(data.aiTaskDefaultHost).toBe("codex")
    await check("retained", "claude")
    const original = await active(page).getAttribute("data-tab")
    await input(page).press("Enter")
    await wait(page)
    await check("blocked", "claude")
    await expect(active(page)).toHaveAttribute("data-tab", original!)
    await expect(page.locator(".notice", { hasText: "This AI is turned off. Choose an enabled AI." }).last()).toBeVisible()
    await changeAI(page, "codex")
    await wait(page)
    await check("selected", "codex")
    await sendImage(page, codex, "codex", text, name, 1)
    expect(claude.starts()).toHaveLength(Number(started))
    expect(prompts(claude)).toEqual([])
  } catch (error) {
    await capture("failure").catch(() => mark("capture failed"))
    throw error
  } finally {
    save(name + "-codex", { starts: codex.starts().length, order: events(codex), received: prompts(codex) })
    await finish()
  }
})

const tabById = (page: Page, id: string) => pane(page).locator('.ai-chat__open-tab[data-tab="' + id + '"]')
const say = async (page: Page, text: string) => {
  await input(page).fill(text)
  await input(page).press("Enter")
}
const moved = "Projects/Lessons.md"
for (const route of ["closed", "closed-image", "off", "off-draft"]) {
  test("repair rename " + route, async ({ obsidian: { page }, home }) => {
    test.setTimeout(120000)
    await page.setViewportSize({ width: 1600, height: 900 })
    const agent = writeFakeAgent(home!)
    await enableAiTasks(page, agent.cli)
    const { instruction } = await openProject(page)
    const closed = route.startsWith("closed")
    const typed = route === "off-draft"
    const reused = typed || route === "closed-image"
    const name = "rename-" + route
    const message = "Check this lesson."
    if (typed) {
      await input(page).fill(message)
      await expect(modeButton(page)).toHaveText("Mode: Auto", { timeout: 20000 })
    }
    if (reused) await attach(page)
    const before = await snapshot(page, name + "-before", agent)
    expect(before).toMatchObject({ starts: Number(typed), prompts: 0 })
    if (closed) {
      await page.evaluate(() => (window.app.workspace as unknown as {
        getLeavesOfType(type: string): { detach(): void }[]
      }).getLeavesOfType("taskchute-ai-chat")[0].detach())
      await expect(pane(page)).toHaveCount(0)
    } else await toggle(page, false)
    await renameProject(page, name)
    if (reused) await createNotes(page, {
      [PROJECT]: '---\nstatus: in-progress\nai_instructions: "[[Rooms/Other]]"\n---\n',
      "Rooms/Other.md": "---\ntitle: Other\n---\nOTHER ONLY",
    })
    const saved = await page.evaluate(k => window.app.loadLocalStorage(k), key)
    save(name + "-saved", saved)
    expect(JSON.stringify(saved)).toContain(moved)
    expect(JSON.stringify(saved)).not.toContain(PROJECT)
    if (!closed) await toggle(page, true)
    await reveal(page)
    await expect(input(page)).toHaveValue(typed ? message : "")
    await expect(pane(page).locator(".ai-chat__attachment img")).toHaveCount(Number(reused))
    if (!reused) await attach(page)
    expect(await snapshot(page, name + "-back", agent)).toMatchObject({ starts: before.starts, prompts: 0 })
    if (!typed) await input(page).fill(message)
    expect(agent.messages()).toEqual([])
    await input(page).press("Enter")
    await expect(replies(page)).toHaveText(["Done."], { timeout: 20000 })
    await expect(pane(page).locator(".ai-chat__user-text")).toHaveText([message])
    const sent = await snapshot(page, name + "-sent", agent)
    expect(sent).toMatchObject({ starts: before.starts + 1, prompts: 1 })
    const current = await active(page).getAttribute("data-tab")
    const [{ sessionId, prompt }] = prompts(agent)
    const thread = await page.evaluate(({id, current, session}) => {
      const { aiTaskManager: manager } = window.app.plugins.plugins[id] as { aiTaskManager: {
        getRun(run: string): { origin?: { project?: string } }
        getChatThreads(): { find(host: string, session: string): { id: string; project?: string; passed?: object[] } }
      } }
      const record = manager.getChatThreads().find("claude", session)
      return { origin: manager.getRun(current!)?.origin?.project, id: record?.id, project: record?.project, passed: record?.passed }
    }, {id: PLUGIN_ID, current, session: String(sessionId)})
    const blocks = prompt as { type: string; text?: string }[]
    const images = blocks.filter(b => b.type === "image").length
    const [actual] = agent.messages()
    save(name, { current, thread, images, actual, sessionId, order: sent.order })
    expect(thread).toMatchObject({ id: current, origin: moved, project: moved, passed: [{kind: "instructions", path: "Rooms/AGENTS.md"}] })
    expect(images).toBe(1)
    expect(actual.split(message)).toHaveLength(2)
    expect(actual.split(instruction)).toHaveLength(2)
    expect(actual).toContain('project "Lessons"')
    expect(actual).not.toMatch(/OTHER ONLY|Course site/)
  })
}

test("repair independent reopened AI tab keeps an empty Claude chat", async ({ obsidian: { page }, home }) => {
  const claude = writeFakeAgent(home!, { models: ["sonnet", "opus"] })
  instrumentPeer(home!, 'if (method === "session/prompt") return',
    'if (method === "session/prompt") record({method:"proof/effective",params:{sessionId:params.sessionId,values:config.map(o => o.currentValue)}})')
  const codex = installCodex(home!)
  await enableAiTasks(page, claude.cli)
  await page.evaluate(id => {
    const {aiTaskManager: manager} = window.app.plugins.plugins[id] as {aiTaskManager: {stopRun(run: string): void}}
    const stop = manager.stopRun.bind(manager)
    const calls: string[] = []
    manager.stopRun = run => { calls.push(run); return stop(run) }
    Object.assign(window, {proofStops: calls})
  }, PLUGIN_ID)
  await reveal(page)
  await say(page, "C-original")
  await expect(replies(page)).toHaveText(["Done."], {timeout: 20000})
  const c = (await active(page).getAttribute("data-tab"))!
  await pane(page).locator(".ai-chat__new").click()
  await page.locator(".menu .menu-item", {hasText: "Claude"}).first().click()
  await expect(input(page)).toHaveValue("")
  await input(page).fill("work")
  await expect(modeButton(page)).toHaveText("Mode: Auto", {timeout: 20000})
  const picker = pane(page).locator(".ai-chat-model-picker__trigger")
  await picker.click()
  const dialog = page.getByRole("dialog", { name: "Choose AI model" })
  await dialog.locator('[data-effort="high"]').click()
  await dialog.locator('[data-model-id="opus"]').click()
  await expect.poll(() => claude.chosen("model")).toEqual(["opus"])
  await expect(picker).toContainText("Opus · High")
  await input(page).fill("")
  const a = (await active(page).getAttribute("data-tab"))!
  const before = await recipient(page)
  expect(before.session).toBeTruthy()
  await tabById(page, c).getByRole("tab").click()
  await changeAI(page, "codex")
  await expect(tabs(page)).toHaveCount(3)
  const blank = (await active(page).getAttribute("data-tab"))!
  expect(blank).toMatch(/^new:codex:/)
  const saved = await snapshot(page, "independent-before", claude)
  expect(saved.saved).toMatchObject({ active: blank, blanks: { [blank]: { independent: true } } })
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-ai-chat"))
  await expect(pane(page)).toHaveCount(0)
  await reveal(page)
  await expect(active(page)).toHaveAttribute("data-tab", blank)
  await expect(input(page)).toHaveAttribute("placeholder", /Codex/)
  await expect(tabs(page)).toHaveCount(3)
  expect(await snapshot(page, "independent-reopened", claude)).toMatchObject({ starts: 2, prompts: 1 })
  expect(codex.starts()).toHaveLength(0)
  await input(page).fill("B")
  await expect.poll(() => events(codex)).toContain("session/new")
  expect(codex.messages()).toEqual([])
  const stopped = () => page.evaluate(() => (window as unknown as {proofStops: string[]}).proofStops)
  save("independent-typing", { before, stopped: await stopped(), claude: events(claude), codex: events(codex) })
  expect(await stopped()).toEqual([])
  await input(page).press("Enter")
  await expect(replies(page)).toHaveText(["Done."])
  const b = await recipient(page)
  await snapshot(page, "independent-b", codex)
  expect(b.host).toBe("codex")
  expect(b.session).toBeTruthy()
  expect(prompts(codex).map(p => p.sessionId)).toEqual([b.session])
  await tabById(page, a).getByRole("tab").click()
  await expect(active(page)).toHaveAttribute("data-tab", a)
  await expect(picker).toContainText("Opus · High")
  await expect(input(page)).toHaveValue("")
  expect(await recipient(page)).toEqual(before)
  await snapshot(page, "independent-back", claude)
  await say(page, "A-return")
  await expect(replies(page)).toHaveText(["Done."])
  const sent = await snapshot(page, "independent-sent", claude)
  const ids = prompts(claude).map(p => p.sessionId)
  const effective = claude.received().filter(r => r.method === "proof/effective").map(r => r.params)
  const proof = { a, b, c, before, effective, stopped: await stopped(), ids, claude: claude.messages(), codex: codex.messages(), order: sent.order }
  save("independent", proof)
  expect(proof).toMatchObject({ stopped: [], claude: ["C-original", "A-return"], codex: ["B"] })
  expect(ids[1]).toBe(before.session)
  expect(new Set(ids).size).toBe(2)
  expect(effective[1]).toEqual({sessionId: ids[1], values: ["opus", "high", "auto"]})
  expect(sent.starts).toBe(2)
  expect(codex.starts()).toHaveLength(1)
  expect(claude.chosen("model")).toEqual(["opus"])
})

function instrumentPeer(home: string, anchor: string, before: string) {
  const peer = home + "/.local/bin/claude-agent-acp.js"
  const script = readFileSync(peer, "utf8")
  expect(script.split(anchor)).toHaveLength(2)
  writeFileSync(peer, script.replace(anchor, before + "\n" + anchor))
}

test("repair stop during load and explicitly resend to the same chat", async ({ obsidian: { page }, home }) => {
  test.setTimeout(90000)
  const agent = await history(page, home!, true, "one")
  instrumentPeer(home!, 'if (method === "session/new" || method === "session/load") {',
    'if (method === "session/load") while (!fs.existsSync(path.join(process.env.HOME,"release"))) await new Promise(resolve => setTimeout(resolve,20))')
  await reveal(page)
  await selectRow(page, 0)
  const said = pane(page).locator(".ai-chat__user-text")
  const held = pane(page).locator(".ai-chat__queued-text")
  await expect(replies(page)).toHaveText([answers[0]])
  await expect(said).toHaveText(["one"])
  const original = (await active(page).getAttribute("data-tab"))!
  // The cached transcript remains visible but its file can no longer supply the body.
  writeFileSync(home + "/.claude/projects/p/" + ids[0] + ".jsonl", '{"type":"brand-new"}\n', {flag: "a"})
  await say(page, "one")
  await expect.poll(() => events(agent), {timeout: 20000}).toContain("session/load")
  await say(page, "two")
  await expect(held).toHaveText(["two"])
  await snapshot(page, "stop-loading", agent)
  await selectRow(page, 1)
  await expect(replies(page)).toHaveText([answers[1]])
  await page.evaluate(({id, session}) => {
    const {aiTaskManager: manager} = window.app.plugins.plugins[id] as {aiTaskManager: {
      getRuns(): {id: string; sessionId?: string}[]
      getConversation(run: string): {sessionId?: string} | undefined
      stopRun(run: string): void
    }}
    const runs = manager.getRuns().filter(r => manager.getConversation(r.id)?.sessionId === session)
    if (runs.length !== 1) throw Error("expected a single running chat")
    manager.stopRun(runs[0].id)
  }, {id: PLUGIN_ID, session: ids[0]})
  await expect(page.locator(".notice", {hasText: "was not sent"})).toBeVisible()
  await tabById(page, original).getByRole("tab").click()
  await expect(input(page)).toHaveValue("one")
  await expect(said).toHaveText(["one"])
  await expect(replies(page)).toHaveText([answers[0]])
  await expect(held).toHaveText(["two"])
  await expect(pane(page).locator(".ai-chat__queued-label")).toHaveText(["Not sent"])
  expect(await snapshot(page, "stop-return", agent)).toMatchObject({ starts: 1, prompts: 0 })
  await input(page).press("Enter")
  const loads = () => agent.received().filter(r => r.method === "session/load").map(r => r.params.sessionId)
  await expect.poll(loads, {timeout: 20000}).toEqual([ids[0], ids[0]])
  expect(agent.messages()).toEqual([])
  writeFileSync(home + "/release", "ready")
  await expect(replies(page).filter({hasText: "Done."})).toHaveCount(1)
  await expect(held).toHaveText(["two"])
  expect(agent.messages()).toEqual(["one"])
  await pane(page).locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" }).click()
  await expect(replies(page).filter({hasText: "Done."})).toHaveCount(2)
  await expect(held).toHaveCount(0)
  await expect(said).toHaveText(["one", "one", "two"])
  const sent = await snapshot(page, "stop-resent", agent)
  const delivery = { original, loads: loads(), destinations: prompts(agent).map(p => p.sessionId), messages: agent.messages() }
  save("stop", delivery)
  expect(delivery).toMatchObject({ destinations: [ids[0], ids[0]], messages: ["one", "two"] })
  expect(sent).toMatchObject({ starts: 2, prompts: 2 })
})

test("repair pending Task close and return by run ID", async ({ obsidian: { page }, home }) => {
  const agent = writeFakeAgent(home!, {startsWith: home + "/release"})
  await enableAiTasks(page, agent.cli)
  await reveal(page)
  const run = await page.evaluate(async id => {
    const {aiTaskManager: manager} = window.app.plugins.plugins[id] as {aiTaskManager: {
      startAgentSession(options: object): Promise<{id: string}>
    }}
    const cwd = (window.app.vault.adapter as unknown as {getBasePath(): string}).getBasePath()
    const {id: run} = await manager.startAgentSession({host: "claude", cwd, name: "Task", prompt: "automatic"})
    const ws = window.app.workspace as unknown as {getLeavesOfType(type: string): {view: {openRun(run: string): void}}[]}
    ws.getLeavesOfType("taskchute-ai-chat")[0].view.openRun(run)
    return run
  }, PLUGIN_ID)
  await expect.poll(() => events(agent)).toContain("initialize")
  await expect(active(page)).toHaveAttribute("data-tab", run)
  await say(page, "two")
  await expect(pane(page).locator(".ai-chat__queued-text")).toHaveText(["two"])
  const tab = tabById(page, run)
  await tab.locator(".ai-chat__open-tab-close").click()
  await page.locator(".taskchute-confirm-modal").getByRole("button", {name: "Stop and close"}).click()
  const notice = page.locator(".notice", {hasText: "was not sent"})
  await expect(notice).toHaveCount(1)
  const notification = await notice.textContent()
  await tab.getByRole("tab").click()
  await expect(input(page)).toHaveValue("two")
  await expect(pane(page)).not.toContainText("automatic")
  expect(await snapshot(page, "task-back", agent)).toMatchObject({starts: 1, prompts: 0})
  await input(page).press("Enter")
  await expect.poll(() => agent.starts().length, {timeout: 20000}).toBe(2)
  expect(agent.messages()).toEqual([])
  writeFileSync(home + "/release", "ready")
  await expect(replies(page)).toHaveText(["Done."], {timeout: 20000})
  await expect(pane(page).locator(".ai-chat__user-text")).toHaveText(["two"])
  const sent = await snapshot(page, "task-sent", agent)
  const next = await active(page).getAttribute("data-tab")
  save("task", { run, next, notification, messages: agent.messages(), order: sent.order })
  expect(next).not.toBe(run)
  expect(sent).toMatchObject({starts: 2, prompts: 1})
  expect(events(agent).filter(x => x === "session/new")).toHaveLength(1)
  expect(events(agent)).not.toContain("session/load")
  expect(agent.messages()).toEqual(["two"])
})
