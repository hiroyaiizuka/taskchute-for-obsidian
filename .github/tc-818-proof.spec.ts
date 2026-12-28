import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey, writeNodeCli } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"
import { type FakeAgent, reply, writeFakeAgent } from "../../helpers/fakeAgent"

const candidate = process.env.EDITION === "candidate"
const out = process.env.PROOF + "/" + process.env.EDITION + "-"
const message = "Plan a short team meeting."
const answer = "Start with updates, then agree on next steps."
const mouse = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()
const save = (name: string, data: unknown) => writeFileSync(out + name + ".json", JSON.stringify(data, null, 2))

function received(agent: FakeAgent) {
  return agent.received().flatMap(({ method, params }) => {
    if (method === "session/prompt") return ["prompt"]
    if (method === "session/set_config_option" && ["model", "effort"].includes(String(params.configId))) {
      return [params.configId + "=" + params.value]
    }
    return []
  })
}

// Change only the generated adapter in the test's disposable home.
function refuseModel(home: string) {
  const file = home + "/.local/bin/claude-agent-acp.js"
  const script = readFileSync(file, "utf8")
  const anchor = 'if (message.method === "session/cancel")'
  expect(script.split(anchor)).toHaveLength(2)
  writeFileSync(file, script.replace(anchor, `
    if (message.method === "session/set_config_option" && ["sonnet", "archive"].includes(message.params.value)) {
      const timer = setInterval(() => {
        if (!fs.existsSync(path.join(process.env.HOME, "reject"))) return
        clearInterval(timer)
        record({ method: "rejected", params: {} })
        send({ id: message.id, error: { code: -32602, message: message.params.value === "sonnet" ? "Sonnet unavailable" : "Archive retired" } })
      }, 20)
      continue
    }
    ` + anchor))
}

function listModels(cli: string) {
  const file = cli + ".js"
  writeFileSync(file, `if (process.argv[2] === "models") {
    const fs = require("node:fs")
    fs.appendFileSync(process.env.HOME + "/listed", "1")
    const timer = setInterval(() => {
      if (!fs.existsSync(process.env.HOME + "/list-ready")) return
      clearInterval(timer)
      console.log("gemini-4-neon-low  Neon")
      console.log("gemini-4-carbon-medium  Carbon Updated")
    }, 20)
  } else {
    ${readFileSync(file, "utf8")}
  }`)
}

function changeEfforts(home: string) {
  const file = home + "/.local/bin/claude-agent-acp.js"
  const script = readFileSync(file, "utf8")
  const anchor = 'if (method === "session/set_config_option") {'
  expect(script.split(anchor)).toHaveLength(2)
  writeFileSync(file, script.replace(anchor, anchor + `
    if (params.value === "sonnet") {
      while (!fs.existsSync(path.join(process.env.HOME, "changed"))) await new Promise(resolve => setTimeout(resolve, 20))
      const effort = config.find(option => option.id === "effort")
      effort.options = effort.options.filter(option => option.value !== "low")
    }
  `))
}

test.afterEach(async ({ home }, info) => {
  const prompts = [".fake-claude", ".fake-antigravity", "mock-codex/.fake-claude"].map(folder => {
    const path = home + "/" + folder + "/received.jsonl"
    if (!existsSync(path)) return 0
    return readFileSync(path, "utf8").split("\n").slice(0, -1).filter(line => JSON.parse(line).method === "session/prompt").length
  })
  writeFileSync(out + "prompts.txt", info.title + " " + prompts.reduce((a, b) => a + b, 0) + "\n", { flag: "a" })
})

// Hold the two ACP responses independently, without freezing the agent's input loop.
function gateReplies(home: string) {
  const file = home + "/.local/bin/claude-agent-acp.js"
  const script = readFileSync(file, "utf8")
  const anchor = 'if (message.method === "session/cancel")'
  expect(script.split(anchor)).toHaveLength(2)
  writeFileSync(file, script.replace("let buffer =", "let prompts = 0; let buffer =").replace(anchor, `
    const model = message.method === "session/set_config_option" && message.params.configId === "model"
    const turn = message.method === "session/prompt" ? ++prompts : 0
    if (model || turn === 1 || turn === 2) {
      const gate = model ? "model" : "reply-" + turn
      const timer = setInterval(async () => {
        const file = path.join(process.env.HOME, gate)
        if (!fs.existsSync(file)) return
        clearInterval(timer)
        if (fs.readFileSync(file, "utf8") === "fail") {
          send({ id: message.id, error: { code: -32603, message: "Sample reply interrupted" } })
          return
        }
        if (model) config.find(o => o.id === "model").options.find(o => o.value === "sonnet").name = "Sonnet Ready"
        send({ id: message.id, result: await answer(message) })
      }, 20)
      continue
    }
    ` + anchor))
}

type ChatOptions = {
  gateReplies?: boolean
  gate?: string
  defaults?: boolean
  refuse?: boolean
  list?: boolean
  stale?: boolean
  changeEfforts?: boolean
  cachedMax?: boolean
  codex?: boolean
}

async function chat(page: Page, home: string, options: ChatOptions = {}) {
  const claude = writeFakeAgent(home, { startsWith: options.gate, models: ["opus", "sonnet", "haiku"], turns: [[reply(answer)]] })
  const other = writeFakeAgent(home, {
    host: "antigravity", models: ["gemini-4-neon", "gemini-4-carbon"], turns: [[reply("Agenda ready.")]],
  })
  if (options.refuse || options.stale) refuseModel(home)
  if (options.gateReplies) gateReplies(home)
  if (options.changeEfforts) changeEfforts(home)
  if (options.list) listModels(other.cli)
  await page.evaluate(({ id, path, defaults, stale, codex, cachedMax }) => {
    const app = window.app as typeof window.app & { saveLocalStorage(key: string, value: unknown): void }
    const plugin = app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      aiTaskEnabledHosts: codex ? ["codex"] : ["claude", "antigravity"],
      aiTaskAntigravityPath: path,
      aiTaskDefaultHost: codex ? "codex" : defaults ? "antigravity" : "claude",
      aiTaskAgentDefaults: stale ? { claude: { modelId: "archive", effort: "automatic" } }
        : defaults ? { antigravity: { modelId: "gemini-4-carbon", effort: "medium" } } : {},
    })
    app.saveLocalStorage("taskchute-plus.ai-model-catalog", {
      version: 1, hosts: { claude: { fetchedAt: Date.now(), models: [
        { id: "sonnet", label: "Sonnet (cached)", reasoningLevels: cachedMax ? ["low", "high", "max"] : ["low", "high"] },
        { id: "archive", label: "Archive (cached)", reasoningLevels: ["low", "high"] },
      ] } },
    })
  }, { id: PLUGIN_ID, path: other.cli, defaults: options.defaults, stale: options.stale, codex: options.codex, cachedMax: options.cachedMax })
  await enableAiTasks(page, claude.cli)
  await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
  await page.locator(".ai-chat__list").getByRole("button", { name: "New chat" }).first().click()
  const input = page.locator(".ai-chat__input")
  await expect(input).toBeVisible()
  const buttons = page.locator(".ai-chat__pickers button")
  const dialog = page.getByRole("dialog", { name: "Choose AI model" })
  const trigger = page.locator(".ai-chat-model-picker__trigger")
  const replies = page.locator(".ai-chat__reply")
  if (options.gate) {
    await expect.poll(() => claude.received().some(r => r.method === "initialize")).toBe(true)
  } else {
    await expect(buttons.filter({ hasText: "Mode:" })).toBeVisible({ timeout: 20000 })
  }
  return { claude, other, input, buttons, dialog, trigger, replies }
}

async function capture(page: Page, name: string) {
  await page.waitForTimeout(300)
  await page.screenshot({ path: out + name + ".png", clip: { x: 600, y: 0, width: 600, height: 800 } })
}

test("same message with Sonnet and Low", async ({ obsidian: { page }, home }) => {
  const win = mouse("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
  expect(win).toMatch(/^\d+$/)
  mouse("windowmove", win, "0", "0", "windowsize", win, "1200", "800", "windowfocus", win)
  await page.setViewportSize({ width: 1200, height: 800 })
  const { claude, input, buttons, dialog, trigger, replies } = await chat(page, home!)
  await page.evaluate(() => (window.app.workspace as unknown as { rightSplit: { setSize(n: number): void } }).rightSplit.setSize(540))
  await input.fill(message)
  await expect(buttons).toHaveCount(candidate ? 2 : 4)
  await expect(buttons.filter({ hasText: "Opus" })).toBeVisible()
  const before = await buttons.allTextContents()
  mouse("mousemove", "720", "380")
  await capture(page, "before")
  if (candidate) {
    const origin = await page.evaluate(() => ({ x: screenX, y: screenY + outerHeight - innerHeight }))
    const video = spawn("ffmpeg", ["-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1", "-framerate", "20",
      "-video_size", "600x800", "-i", process.env.DISPLAY + "+600,0", "-c:v", "libx264", "-preset", "ultrafast",
      "-crf", "12", "-pix_fmt", "yuv420p", "../picker.mkv"], { stdio: ["pipe", "ignore", "inherit"] })
    const closed = once(video, "close")
    const click = async (el: Locator) => {
      await expect(el).toBeVisible()
      const box = (await el.boundingBox())!
      mouse("mousemove", String(Math.round(origin.x + box.x + box.width / 2)), String(Math.round(origin.y + box.y + box.height / 2)))
      await page.waitForTimeout(320)
      mouse("mousedown", "1")
      await page.waitForTimeout(120)
      mouse("mouseup", "1")
      await page.waitForTimeout(600)
    }
    try {
      await page.waitForTimeout(1600)
      await click(trigger)
      await expect(dialog).toHaveCount(1)
      await expect(dialog.locator("[data-host]")).toHaveCount(2)
      await expect(dialog.locator("[data-model-id]")).toHaveCount(3)
      await expect(dialog.locator("[data-effort]")).toHaveCount(3)
      await capture(page, "open")
      await dialog.locator("input").pressSequentially("son", { delay: 230 })
      await expect(dialog.locator("[data-model-id]")).toHaveText(["Sonnet"])
      await click(dialog.locator('[data-effort="low"]'))
      await click(dialog.locator('[data-model-id="sonnet"]'))
      await expect(trigger).toHaveText(/Claude.*Sonnet.*Low/)
      await expect(input).toHaveValue(message)
      await click(page.locator(".ai-chat__send"))
      await expect(replies).toHaveText(answer)
      mouse("mousemove", "720", "380")
      await page.waitForTimeout(1600)
    } finally {
      video.stdin.end("q")
      expect((await closed)[0]).toBe(0)
    }
  } else {
    await buttons.filter({ hasText: "Opus" }).click()
    const menu = page.locator(".menu .menu-item")
    await expect(menu.filter({ hasText: "Sonnet" })).toBeVisible()
    await expect(dialog).toHaveCount(0)
    await capture(page, "open")
    await menu.filter({ hasText: "Sonnet" }).click()
    await expect(buttons.filter({ hasText: "Sonnet" })).toBeVisible()
    await buttons.filter({ hasText: "Effort:" }).click()
    await menu.filter({ hasText: "Low" }).click()
    await expect(buttons.filter({ hasText: "Effort: Low" })).toBeVisible()
    await page.locator(".ai-chat__send").click()
    await expect(replies).toHaveText(answer)
  }
  await capture(page, "after")
  save("same", { before, after: await buttons.allTextContents(), order: received(claude), replies: await replies.count() })
  expect(claude.messages()).toEqual([message])
  expect(received(claude)).toEqual(["model=sonnet", "effort=low", "prompt"])
})

test("saved defaults apply to a new chat", async ({ obsidian: { page }, home }) => {
  const { other, input, buttons, replies } = await chat(page, home!, { defaults: true })
  await expect(input).toHaveAttribute("placeholder", /Antigravity/)
  await input.fill("Suggest an agenda.")
  await input.press("Enter")
  await expect(replies).toHaveText("Agenda ready.")
  save("defaults", { controls: await buttons.allTextContents(), order: received(other) })
  expect(received(other)).toEqual(candidate ? ["model=gemini-4-carbon", "effort=medium", "prompt"] : ["prompt"])
  expect(other.messages()).toEqual(["Suggest an agenda."])
})

test("cached search stays focused as live choices arrive", async ({ obsidian: { page }, home }) => {
  const gate = home + "/ready"
  const { trigger, dialog, buttons } = await chat(page, home!, { gate })
  await trigger.click()
  const search = dialog.locator("input")
  const rows = dialog.locator("[data-model-id]")
  await expect(rows).toHaveText(["Default model", "Sonnet (cached)", "Archive (cached)"])
  const cached = await rows.allTextContents()
  await search.fill("SON")
  await expect(rows).toHaveText(["Sonnet (cached)"])
  const original = await search.elementHandle()
  writeFileSync(gate, "ready")
  await expect(rows).toHaveText(["Sonnet"])
  expect(await original!.evaluate(node => node === document.activeElement)).toBe(true)
  await expect(search).toHaveValue("SON")
  await search.fill("")
  await expect(rows).toHaveText(["Opus", "Sonnet", "Haiku"])
  await expect(buttons).toHaveCount(2)
  save("refresh", { cached, live: await rows.allTextContents(), focusRetained: true })
})

test("settings during startup precede the prompt and a second AI leaves the draft in its tab", async ({ obsidian: { page }, home }) => {
  const gate = home + "/ready"
  const { claude, other, input, trigger, dialog, replies } = await chat(page, home!, { gate })
  await trigger.click()
  await dialog.locator('[data-effort="low"]').click()
  await dialog.locator('[data-model-id="sonnet"]').click()
  await input.fill(message)
  await input.press("Enter")
  await expect(input).toHaveValue("")
  expect(received(claude)).toEqual([])
  writeFileSync(gate, "ready")
  await expect(replies).toHaveText(answer, { timeout: 20000 })
  save("startup", { order: received(claude), control: await trigger.textContent() })
  expect(received(claude)).toEqual(["model=sonnet", "effort=low", "prompt"])
  expect(claude.messages()).toEqual([message])
  const tabs = page.locator(".ai-chat__open-tab")
  await expect(tabs).toHaveCount(1)
  const original = await tabs.getAttribute("data-tab")
  const draft = "Keep this follow-up here."
  await input.fill(draft)
  await trigger.click()
  await dialog.locator('[data-host="antigravity"]').click()
  await dialog.locator('[data-effort="medium"]').click()
  await dialog.locator('[data-model-id="gemini-4-carbon"]').click()
  await expect(tabs).toHaveCount(2)
  await expect(input).toHaveValue("")
  await expect(input).toHaveAttribute("placeholder", /Antigravity/)
  await input.fill("Make an agenda.")
  await input.press("Enter")
  await expect(replies).toHaveText("Agenda ready.", { timeout: 20000 })
  expect(received(other)).toEqual(["model=gemini-4-carbon", "effort=medium", "prompt"])
  expect(other.messages()).toEqual(["Make an agenda."])
  await page.locator('[data-tab="' + original + '"] [role="tab"]').click()
  await expect(replies).toHaveText(answer)
  await expect(input).toHaveValue(draft)
  await expect(trigger).toHaveText(/Claude.*Sonnet.*Low/)
  expect(claude.messages()).toEqual([message])
  save("tabs", { count: await tabs.count(), originalDraftRestored: true, secondOrder: received(other) })
})

for (const phase of ["opening", "idle", "superseded"]) {
  test("model refusal while " + phase, async ({ obsidian: { page }, home }) => {
    const gate = phase === "opening" ? home + "/ready" : undefined
    const { claude, input, trigger, dialog, replies } = await chat(page, home!, { gate, refuse: true })
    await trigger.click()
    await dialog.locator('[data-effort="low"]').click()
    await dialog.locator('[data-model-id="sonnet"]').click()
    if (gate) writeFileSync(gate, "ready")
    await expect.poll(() => received(claude)).toEqual(["model=sonnet"])
    const chooseOpus = async () => {
      await trigger.click()
      await dialog.locator('[data-effort="medium"]').click()
      await dialog.locator('[data-model-id="opus"]').click()
    }
    if (phase === "superseded") await chooseOpus()
    await input.fill(message)
    await input.press("Enter")
    const queued = page.locator(".ai-chat__queued-text")
    await expect(queued).toHaveText(message)
    expect(claude.messages()).toEqual([])
    writeFileSync(home + "/reject", "now")
    await expect.poll(() => claude.received().some(r => r.method === "rejected")).toBe(true)
    const name = "refusal-" + phase
    if (phase !== "superseded") {
      await expect(page.locator(".ai-chat__notice.is-error")).toContainText("Sonnet unavailable")
      await expect(page.locator(".ai-chat__queued-label")).toHaveText("Not sent")
      save(name + "-held", { order: received(claude), prompts: claude.messages().length,
        labels: await page.locator(".ai-chat__queued-label").allTextContents() })
      await expect(trigger).toHaveText(/Claude.*Opus.*High/)
      await page.locator(".mod-right-split .ai-chat").screenshot({ path: out + name + ".png" })
      expect(received(claude)).toEqual(["model=sonnet"])
      await chooseOpus()
      await expect.poll(() => received(claude)).toEqual(["model=sonnet", "effort=medium"])
      await expect(queued).toHaveText(message)
      await expect(page.locator(".ai-chat__queued-label")).toHaveText("Not sent")
      expect(claude.messages()).toEqual([])
      await page.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" }).click()
    }
    await expect(replies).toHaveText(answer)
    await expect(queued).toHaveCount(0)
    await expect(trigger).toHaveText(/Claude.*Opus.*Medium/)
    expect(claude.messages()).toEqual([message])
    expect(received(claude)).toEqual(["model=sonnet", "effort=medium", "prompt"])
    save(name, { order: received(claude), prompts: claude.messages().length, userResent: phase !== "superseded", final: await trigger.textContent() })
  })
}

test("other catalog refresh keeps the filter and uses Low offered by live ACP", async ({ obsidian: { page }, home }) => {
  const { other, input, trigger, dialog, replies } = await chat(page, home!, { list: true })
  await trigger.click()
  expect(existsSync(home + "/listed")).toBe(false)
  await dialog.locator('[data-host="antigravity"]').click()
  const search = dialog.locator("input")
  await search.fill("carbon")
  const rows = dialog.locator("[data-model-id]")
  await expect(rows).toHaveText(["Gemini 4 Carbon"])
  await expect.poll(() => existsSync(home + "/listed")).toBe(true)
  writeFileSync(home + "/list-ready", "now")
  await expect(rows).toHaveText(["Carbon Updated"])
  await expect(search).toHaveValue("carbon")
  await expect(search).toBeFocused()
  expect(readFileSync(home + "/listed", "utf8")).toBe("1")
  const updated = await rows.allTextContents()
  await dialog.locator('[data-effort="low"]').click()
  await rows.click()
  await expect(input).toHaveAttribute("placeholder", /Antigravity/)
  await input.fill(message)
  await input.press("Enter")
  await expect(replies).toHaveText("Agenda ready.")
  await trigger.click()
  await expect(dialog.locator('[data-effort="low"]')).toHaveAttribute("aria-pressed", "true")
  save("other", { updated, cliLowForNeonOnly: true, live: await dialog.locator("[data-effort]").allTextContents(), order: received(other) })
  expect(other.messages()).toEqual([message])
  expect(received(other)).toEqual(["model=gemini-4-carbon", "effort=low", "prompt"])
})

test("Haiku ignores Low despite generic ACP options", async ({ obsidian: { page }, home }) => {
  const { claude, trigger, dialog, input, replies } = await chat(page, home!)
  await trigger.click()
  await dialog.locator('[data-effort="low"]').click()
  await dialog.locator('[data-model-id="haiku"]').click()
  await input.fill(message)
  await input.press("Enter")
  await expect(replies).toHaveText(answer)
  await expect(trigger).toHaveText("Claude · Haiku")
  await trigger.click()
  await expect(dialog).toBeVisible()
  await expect(dialog.locator("[data-effort]")).toHaveCount(0)
  save("haiku", { title: await trigger.textContent(), order: received(claude) })
  expect(received(claude)).toEqual(["model=haiku", "prompt"])
  expect(claude.messages()).toEqual([message])
})

for (const selection of ["saved", "explicit"]) {
  test("stale model " + selection, async ({ obsidian: { page }, home }) => {
    const gate = home + "/ready"
    const { claude, trigger, dialog, input, replies } = await chat(page, home!, { gate, stale: true })
    await expect(trigger).toContainText("Archive")
    if (selection === "explicit") {
      await trigger.click()
      const archive = dialog.locator('[data-model-id="archive"]')
      await expect(archive).toHaveAttribute("aria-pressed", "true")
      await archive.click()
    }
    await input.fill(message)
    await input.press("Enter")
    await expect(page.locator(".ai-chat__queued-text")).toHaveText(message)
    writeFileSync(gate, "ready")
    await expect.poll(() => received(claude)).toEqual(["model=archive"])
    writeFileSync(home + "/reject", "now")
    const notice = page.locator(".ai-chat__notice")
    if (selection === "saved") {
      await expect(notice).toContainText("The chosen model is not available. The default one is used.")
      await expect(replies).toHaveText(answer)
      expect(claude.messages()).toEqual([message])
      expect(received(claude)).toEqual(["model=archive", "prompt"])
    } else {
      await expect(notice).toContainText("Archive retired")
      await expect(page.locator(".ai-chat__queued-label")).toHaveText("Not sent")
      await expect(page.locator(".ai-chat__queued-text")).toHaveText(message)
      expect(claude.messages()).toEqual([])
    }
    await expect(trigger).toHaveText(/Claude.*Opus.*High/)
    save("stale-" + selection, { notice: await notice.innerText(), order: received(claude), prompts: claude.messages().length })
    await page.locator(".mod-right-split .ai-chat").screenshot({ path: out + "stale-" + selection + ".png" })
  })
}

for (const stage of ["startup", "switch"]) {
  test("unavailable effort after " + stage, async ({ obsidian: { page }, home }) => {
    const gate = stage === "startup" ? home + "/ready" : undefined
    const { claude, trigger, dialog, input, replies } = await chat(page, home!, { gate, changeEfforts: !gate, cachedMax: !!gate })
    const effort = gate ? "max" : "low"
    await trigger.click()
    const levels = dialog.locator("[data-effort]")
    const before = await levels.allTextContents()
    await dialog.locator('[data-effort="' + effort + '"]').click()
    await dialog.locator('[data-model-id="sonnet"]').click()
    if (!gate) await expect.poll(() => received(claude)).toEqual(["model=sonnet"])
    await input.fill(message)
    await input.press("Enter")
    const queued = page.locator(".ai-chat__queued-text")
    await expect(queued).toHaveText(message)
    expect(claude.messages()).toEqual([])
    writeFileSync(gate ?? home + "/changed", "ready")
    await expect(page.locator(".ai-chat__notice.is-error")).toContainText("The selected effort is unavailable")
    await expect(page.locator(".ai-chat__queued-label")).toHaveText("Not sent")
    await expect(queued).toHaveText(message)
    expect(received(claude)).toEqual(["model=sonnet"])
    const name = "effort-" + stage
    await page.locator(".mod-right-split .ai-chat").screenshot({ path: out + name + ".png" })
    await trigger.click()
    await expect(levels).toHaveText(gate ? ["Low", "Medium", "High"] : ["Medium", "High"])
    const after = await levels.allTextContents()
    await dialog.locator('[data-effort="medium"]').click()
    await dialog.getByRole("button", { name: "Apply" }).click()
    await expect.poll(() => received(claude)).toEqual(["model=sonnet", "effort=medium"])
    await expect(queued).toHaveText(message)
    await expect(page.locator(".ai-chat__queued-label")).toHaveText("Not sent")
    const held = claude.messages().length
    expect(held).toBe(0)
    await page.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" }).click()
    await expect(replies).toHaveText(answer)
    await expect(queued).toHaveCount(0)
    expect(claude.messages()).toEqual([message])
    expect(received(claude)).toEqual(["model=sonnet", "effort=medium", "prompt"])
    save(name, { before, effort, after, heldPrompts: held, finalPrompts: claude.messages().length, order: received(claude) })
  })
}

test("unavailable effort warning clears on replacement", async ({ obsidian: { page }, home }) => {
  const gate = home + "/ready"
  const { claude, trigger, dialog } = await chat(page, home!, { gate, cachedMax: true })
  await trigger.click()
  await dialog.locator('[data-effort="max"]').click()
  writeFileSync(gate, "ready")
  const warning = "The selected effort is unavailable. Choose another effort."
  await expect(dialog).toContainText(warning)
  await dialog.locator('[data-effort="medium"]').click()
  await expect(dialog).toBeVisible()
  await expect(dialog).not.toContainText(warning)
  await expect(dialog.locator('[data-effort="medium"]')).toHaveAttribute("aria-pressed", "true")
  expect(received(claude)).toEqual([])
})

function installCodex(home: string, dropXHigh = false) {
  const dir = home + "/mock-codex"
  const codex = writeFakeAgent(dir, { models: ["gpt-5.6-sol", "gpt-5.6-terra"], turns: [[reply("Outline ready.")]] })
  const adapter = readFileSync(dir + "/.local/bin/claude-agent-acp.js", "utf8")
  const anchor = "const waiting = new Map()"
  expect(adapter.split(anchor)).toHaveLength(2)
  const extra = dropXHigh ? `
    const level = config.find(option => option.id === "effort")
    level.options.push({ value: "xhigh", name: "Extra high" })
    level.currentValue = "xhigh"
  ` : 'config.find(option => option.id === "effort").options.push({ value: "ultra", name: "Ultra" })'
  let script = adapter.replace(anchor, extra + "\n" + anchor)
  if (dropXHigh) {
    const change = 'if (method === "session/set_config_option") {'
    expect(script.split(change)).toHaveLength(2)
    script = script.replace(change, change + `
      if (params.value === "gpt-5.6-terra") {
        while (!fs.existsSync(path.join(process.env.HOME, "changed"))) await new Promise(resolve => setTimeout(resolve, 20))
        level.options = level.options.filter(option => option.value !== "xhigh")
        level.currentValue = "low"
      }
    `)
  }
  writeNodeCli(home + "/.local/bin", "codex-acp", script)
  return codex
}

test("Codex Ultra from live ACP reaches the new model before the prompt", async ({ obsidian: { page }, home }) => {
  const codex = installCodex(home!)
  const { claude, trigger, dialog, input, replies } = await chat(page, home!, { codex: true })
  await expect(trigger).toHaveText(/Codex.*sol.*High/i)
  await trigger.click()
  const levels = await dialog.locator("[data-effort]").allTextContents()
  await dialog.locator('[data-effort="ultra"]').click()
  await dialog.locator('[data-model-id="gpt-5.6-terra"]').click()
  await input.fill(message)
  await input.press("Enter")
  await expect(replies).toHaveText("Outline ready.")
  await expect(trigger).toHaveText(/Codex.*terra.*Ultra/i)
  expect(received(codex)).toEqual(["model=gpt-5.6-terra", "effort=ultra", "prompt"])
  expect(codex.messages()).toEqual([message])
  expect(claude.messages()).toEqual([])
  save("codex", { levels, final: await trigger.textContent(), order: received(codex), prompts: codex.messages().length })
})

// On the pre-fix build the untouched XHigh and the saved model both wrongly hold the message.
for (const pressed of [false, true]) {
  test("source check XHigh pressed=" + pressed, async ({ obsidian: { page }, home }) => {
    const codex = installCodex(home!, true)
    const { trigger, dialog, input, replies } = await chat(page, home!, { codex: true })
    // The shared fake exposes Claude permission modes. Distinguish its startup notice from a failed pick.
    const notices = page.locator(".ai-chat__notice")
    const startup = await notices.allTextContents()
    for (const text of startup) expect(text).toContain("The chosen way of asking for permission is not available.")
    await trigger.click()
    const level = dialog.locator('[data-effort="xhigh"]')
    await expect(level).toHaveAttribute("aria-pressed", "true")
    const before = await dialog.locator("[data-effort]").allTextContents()
    if (pressed) await level.click()
    await dialog.locator('[data-model-id="gpt-5.6-terra"]').click()
    const model = "model=gpt-5.6-terra"
    await expect.poll(() => received(codex)).toEqual([model])
    await input.fill(message)
    await input.press("Enter")
    const queued = page.locator(".ai-chat__queued-text")
    await expect(queued).toHaveText(message)
    expect(codex.messages()).toEqual([])
    writeFileSync(home + "/changed", "now")
    const held = pressed || !candidate
    if (held) {
      await expect(page.locator(".ai-chat__notice.is-error")).toContainText("The selected effort is unavailable")
      await expect(page.locator(".ai-chat__queued-label")).toHaveText("Not sent")
      await expect(queued).toHaveText(message)
      expect(received(codex)).toEqual([model])
    } else {
      await expect(replies).toHaveText("Outline ready.")
      await expect(notices).toHaveText(startup)
    }
    const initial = codex.messages().length
    const afterPick = await notices.allTextContents()
    await trigger.click()
    const after = await dialog.locator("[data-effort]").allTextContents()
    expect(after).toEqual(["Low", "Medium", "High"])
    if (held) {
      await dialog.locator('[data-effort="high"]').click()
      await dialog.getByRole("button", { name: "Apply" }).click()
      await expect.poll(() => received(codex)).toEqual([model, "effort=high"])
      await expect(queued).toHaveText(message)
      expect(codex.messages()).toEqual([])
      await page.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" }).click()
    }
    await expect(replies).toHaveText("Outline ready.")
    await expect(queued).toHaveCount(0)
    expect(codex.messages()).toEqual([message])
    expect(received(codex)).toEqual([model, ...(held ? ["effort=high"] : []), "prompt"])
    save("xhigh-" + pressed, { before, after, startup, afterPick, pressed, initial, userResent: held, order: received(codex), messages: codex.messages() })
  })
}

test("source check saved model after changing AI with Apply", async ({ obsidian: { page }, home }) => {
  const { trigger, dialog, claude, other, input, replies } = await chat(page, home!, { defaults: true, stale: true })
  await trigger.click()
  await dialog.locator('[data-host="claude"]').click()
  await expect(dialog.locator('[data-model-id="archive"]')).toHaveAttribute("aria-pressed", "true")
  await dialog.getByRole("button", { name: "Apply" }).click()
  await expect(input).toHaveAttribute("placeholder", /Claude/)
  await expect.poll(() => received(claude), { timeout: 20000 }).toEqual(["model=archive"])
  await input.fill(message)
  await input.press("Enter")
  const queued = page.locator(".ai-chat__queued-text")
  await expect(queued).toHaveText(message)
  expect(claude.messages()).toEqual([])
  writeFileSync(home + "/reject", "now")
  const notice = page.locator(".ai-chat__notice")
  if (candidate) {
    await expect(notice).toContainText("The chosen model is not available. The default one is used.")
    await expect(replies).toHaveText(answer)
    await expect(queued).toHaveCount(0)
    expect(claude.messages()).toEqual([message])
  } else {
    await expect(notice).toContainText("Archive retired")
    await expect(page.locator(".ai-chat__queued-label")).toHaveText("Not sent")
    await expect(queued).toHaveText(message)
    expect(claude.messages()).toEqual([])
  }
  expect(other.messages()).toEqual([])
  expect(received(claude)).toEqual(candidate ? ["model=archive", "prompt"] : ["model=archive"])
  save("switch-default", { notice: await notice.innerText(), queued: await queued.allTextContents(), order: received(claude), messages: claude.messages() })
})

test("source check task model during sign in", async ({ obsidian: { page }, home }) => {
  const agent = writeFakeAgent(home!, { signedIn: false })
  await enableAiTasks(page, agent.cli)
  const task = TASK_FOLDER + "/Plan the meeting.md"
  await createNotes(page, {
    [task]: ["---", "tags: [task]", 'target_date: "' + await todayKey(page) + '"', "ai_task: true", "ai_task_host: claude",
      'ai_task_args: ["--model=sonnet"]', "---", "", "## Prompt", "", message, ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, task).locator(".play-stop-button").click()
  const card = page.locator(".ai-chat__card.is-sign-in")
  await expect(card).toBeVisible({ timeout: 20000 })
  const trigger = page.locator(".ai-chat-model-picker__trigger")
  const before = await trigger.innerText()
  await trigger.click()
  const dialog = page.getByRole("dialog", { name: "Choose AI model" })
  await dialog.locator('[data-effort="medium"]').click()
  await dialog.getByRole("button", { name: "Apply" }).click()
  expect(agent.messages()).toEqual([])
  writeFakeAgent(home!)
  await card.getByRole("button", { name: "Sign in" }).click()
  await expect(page.locator(".ai-chat__reply")).toHaveText("Done.", { timeout: 20000 })
  save("signin", { before, after: await trigger.innerText(), order: received(agent), messages: agent.messages() })
  expect(received(agent)).toEqual([...(candidate ? ["model=sonnet"] : []), "effort=medium", "prompt"])
  expect(agent.messages()).toEqual([message])
  await expect(trigger).toHaveText(candidate ? /Sonnet.*Medium/ : /Opus.*Medium/)
})

for (const scenario of ["after-error", "during-error", "send-now", "new-text", "no-change", "normal", "first"]) {
  test("queue order " + scenario, async ({ obsidian: { page }, home }) => {
    const { claude, trigger, dialog, input, replies } = await chat(page, home!, { gateReplies: true })
    const waiting = "Check the agenda."
    const fresh = "Draft the invitation."
    const queued = page.locator(".ai-chat__queued-text")
    const sendNow = page.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" })
    const error = page.locator(".ai-chat__notice.is-error")
    const stages: object[] = []
    const record = async (step: string) => {
      stages.push({ step, order: received(claude), messages: claude.messages(), queued: await queued.allTextContents(),
        labels: await page.locator(".ai-chat__queued-label").allTextContents(), replies: await replies.count() })
      save("queue-" + scenario, stages)
    }
    const say = async (text: string) => {
      await input.fill(text)
      await input.press("Enter")
    }
    const change = async () => {
      await trigger.click()
      await dialog.locator('[data-model-id="sonnet"]').click()
      await expect.poll(() => claude.chosen("model")).toEqual(["sonnet"])
      await record("model requested")
    }
    const apply = async () => {
      writeFileSync(home + "/model", "ok")
      await expect(trigger).toContainText("Sonnet Ready")
      await record("model accepted")
    }
    if (scenario === "first") {
      await change()
      await say(message)
      await expect(queued).toHaveText(message)
      expect(claude.messages()).toEqual([])
      await apply()
      await expect.poll(() => claude.messages()).toEqual([message])
      writeFileSync(home + "/reply-1", "ok")
      await expect(replies).toHaveText(answer)
      await record("first reply")
      expect(received(claude)).toEqual(["model=sonnet", "prompt"])
      return
    }

    await say(message)
    await expect.poll(() => claude.messages()).toEqual([message])
    await say(waiting)
    await expect(queued).toHaveText(waiting)
    await record("waiting during first reply")
    const during = scenario === "during-error" || scenario === "normal"
    if (during) await change()
    writeFileSync(home + "/reply-1", scenario === "normal" ? "ok" : "fail")
    if (scenario === "normal") {
      await expect(replies).toHaveText(answer)
      await expect(error).toHaveCount(0)
    } else {
      await expect(error).toContainText("Sample reply interrupted")
    }
    await expect(sendNow).toBeVisible()
    await record(scenario === "normal" ? "first reply finished" : "injected error shown")
    if (!during && scenario !== "no-change") await change()
    if (scenario === "send-now") {
      await sendNow.click()
      await record("Send now during change")
    }
    const newText = scenario === "new-text" || scenario === "no-change"
    if (newText) {
      await say(fresh)
      if (scenario === "new-text") await expect(queued).toHaveText([waiting, fresh])
      await record("new text submitted")
    }
    if (scenario !== "no-change") {
      expect(claude.messages()).toEqual([message])
      await apply()
    }
    if (candidate && scenario.endsWith("-error")) {
      await expect(sendNow).toBeVisible()
      await expect(queued).toHaveText(waiting)
      expect(claude.messages()).toEqual([message])
      await record("still waiting before Send now")
      await sendNow.click()
    }
    const freshFirst = newText && (candidate || scenario === "no-change")
    await expect.poll(() => claude.messages()).toEqual([message, freshFirst ? fresh : waiting])
    await expect(queued).toHaveText(newText ? [freshFirst ? waiting : fresh] : [])
    await record("second received before its reply")
    writeFileSync(home + "/reply-2", "ok")
    await expect(replies).toHaveCount(scenario === "normal" || newText ? 2 : 1)
    await expect(page.locator(".ai-chat__working")).toHaveCount(0)
    await record("after successful replies")
    await expect(queued).toHaveCount(0)
    expect(claude.messages()).toEqual([message, freshFirst ? fresh : waiting, ...(newText ? [freshFirst ? waiting : fresh] : [])])
    expect(received(claude)).toEqual(["prompt", ...(scenario === "no-change" ? [] : ["model=sonnet"]), "prompt", ...(newText ? ["prompt"] : [])])
  })
}
