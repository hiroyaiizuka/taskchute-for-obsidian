import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, writeNodeCli } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent, type FakeStep } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

const hosts = {
  claude: { name: "Claude", old: "Manual", next: "Auto", mode: "auto", manual: "default" },
  codex: { name: "Codex", old: "Workspace access", next: "Auto review", mode: "agent", manual: "workspace-write" },
  cursor: { name: "Cursor", old: null, next: "Manual", mode: null, manual: null },
  antigravity: { name: "Antigravity", old: null, next: "Manual", mode: null, manual: null },
}
type Host = keyof typeof hosts
const candidate = process.env.EDITION === "candidate"
type Scenario = Host | "claude-offline" | "claude-model"

function configureClaude(home: string, scenario: "claude-offline" | "claude-model") {
  const path = join(home, ".local", "bin", "claude-agent-acp.js")
  const script = readFileSync(path, "utf8")
  const offline = scenario === "claude-offline"
  const anchor = offline ? "return { sessionId, configOptions: config }" : "return { configOptions: config }"
  expect(script.split(anchor)).toHaveLength(2)
  const change = offline
    ? 'if (method === "session/load") mode.currentValue = "auto"'
    : 'if (params.configId === "model" && params.value === "sonnet") mode.currentValue = "default"'
  writeFileSync(path, script.replace(anchor, `
      const mode = config.find(option => option.id === "mode")
      ${change}
      record({ method: "proof/response", params: { source: params.configId || method, mode: mode.currentValue } })
      ${anchor}`))
}

function reportedMode(currentValue: "plan" | "default"): FakeStep {
  return { update: { sessionUpdate: "config_option_update", configOptions: [{
    id: "mode", category: "mode", name: "Mode", type: "select", currentValue,
    options: [{ value: "default", name: "Manual" }, { value: "auto", name: "Auto" }, { value: "plan", name: "Plan" }],
  }] } }
}

function fake(home: string, host: Host, reconnect: boolean, planning: boolean) {
  const first: FakeStep[] = []
  if (planning) first.push(reportedMode("plan"))
  if (reconnect) first.push({ ask: "Review the outline" })
  if (planning) first.push(reportedMode("default"))
  const agent = writeFakeAgent(home, {
    host: host === "codex" ? "claude" : host,
    turns: [
      [...first, reply("Outline ready.")],
      [{ crash: "Sample disconnect" }],
      [{ ask: "Review after reconnect" }, reply("Review complete.")],
    ],
  })
  if (host === "claude") return agent
  const bin = join(home, ".local", "bin")
  const source = host === "codex" ? join(bin, "claude-agent-acp") : agent.cli
  const script = readFileSync(source + ".js", "utf8")
  const modeLine = /^ +\{ id: "mode", category: "mode", .*$/m
  expect(script).toMatch(modeLine)
  const mode = {
    id: "mode", category: "mode", name: "Mode", type: "select", currentValue: "workspace-write",
    options: [{ value: "workspace-write", name: "Workspace access" }, { value: "agent", name: "Auto review" }],
  }
  const adapted = script.replace(modeLine, host === "codex" ? JSON.stringify(mode) + "," : "")
  if (host === "codex") writeNodeCli(bin, "codex-acp", adapted)
  else writeFileSync(source + ".js", adapted)
  return agent
}

const xdo = (...args: string[]) => execFileSync("xdotool", args, { encoding: "utf8" }).trim()

async function frame(page: Page) {
  const win = xdo("search", "--onlyvisible", "--class", "obsidian").split("\n").at(-1)!
  expect(win).toMatch(/^\d+$/)
  xdo("windowmove", win, "0", "0", "windowsize", win, "1440", "900", "windowfocus", win)
  await page.setViewportSize({ width: 1440, height: 900 })
  xdo("mousemove", "0", "0")
}

async function record(page: Page) {
  const origin = await page.evaluate(() => ({ x: window.screenX, y: window.screenY + window.outerHeight - window.innerHeight }))
  xdo("mousemove", "1000", "370")
  const video = spawn("ffmpeg", [
    "-loglevel", "error", "-f", "x11grab", "-draw_mouse", "1", "-framerate", "24",
    "-video_size", "760x900", "-i", process.env.DISPLAY + "+680,0",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "chat.mkv",
  ], { stdio: ["pipe", "ignore", "inherit"] })
  const closed = once(video, "close")
  let x = 1000, y = 370
  await page.waitForTimeout(1500)
  return {
    async click(el: Locator) {
      await expect(el).toBeVisible()
      const r = (await el.boundingBox())!
      const endX = Math.round(origin.x + r.x + r.width / 2)
      const endY = Math.round(origin.y + r.y + r.height / 2)
      for (let i = 1; i <= 14; i++) {
        xdo("mousemove", String(Math.round(x + (endX - x) * i / 14)), String(Math.round(y + (endY - y) * i / 14)))
        await page.waitForTimeout(27)
      }
      x = endX
      y = endY
      await page.waitForTimeout(330)
      xdo("mousedown", "1")
      await page.waitForTimeout(125)
      xdo("mouseup", "1")
      await page.waitForTimeout(850)
    },
    async stop() {
      await page.waitForTimeout(1350)
      video.stdin.end("q")
      expect((await closed)[0]).toBe(0)
    },
  }
}

async function slash(root: Locator, value: string) {
  const input = root.locator("textarea")
  await input.pressSequentially("/mode", { delay: 100 })
  const rows = root.locator(".ai-chat__slash-row:visible")
  await rows.getByText("Mode", { exact: true }).click()
  await root.page().waitForTimeout(700)
  await rows.getByText(value, { exact: true }).click()
  await expect(input).toHaveValue("")
  await expect(rows).toHaveCount(0)
}

async function send(root: Locator, text: string) {
  const input = root.locator("textarea")
  await input.fill(text)
  await input.press("Enter")
}

for (const surface of ["right", "project", "bot"]) {
  const scenarios: Scenario[] = Object.keys(hosts) as Host[]
  if (candidate && surface === "right") scenarios.push("claude-offline", "claude-model")
  for (const scenario of scenarios) {
    test(surface + " plus " + scenario, async ({ obsidian: { page }, home }) => {
      const file = join(process.env.EVIDENCE!, [process.env.EDITION, surface, scenario].join("-"))
      const offline = scenario === "claude-offline"
      const modelChange = scenario === "claude-model"
      const host = offline || modelChange ? "claude" : scenario
      const { name, old, next, mode, manual } = hosts[host]
      const planning = candidate && surface === "project" && host === "claude"
      const reconnect = planning || (candidate && surface === "right" && host !== "codex")
      const agent = fake(home!, host, reconnect, planning)
      if (offline || modelChange) configureClaude(home!, scenario)
      const claude = host === "claude" || host === "codex" ? agent.cli : writeFakeAgent(home!).cli
      await frame(page)
      await page.evaluate(([id, host]) => {
        const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
        Object.assign(plugin.settings, { aiTaskDefaultHost: host, projectsFolder: "Projects" })
      }, [PLUGIN_ID, host])
      await enableAiTasks(page, claude)
      const root = surface === "bot" ? botView(page) : page.locator(".mod-right-split .ai-chat")
      const pickers = root.locator(".ai-chat__picker")
      const picker = pickers.filter({ hasText: /^Mode: / })
      const replies = root.locator(".ai-chat__reply")
      const menu = (text: string) => page.locator(".menu .menu-item-title").filter({ hasText: text }).first()
      if (surface === "bot") {
        await makeBot(page)
        await root.getByRole("button", { name: "Talk to the bot" }).click()
        await send(root, "Plan the course")
        await expect(replies).toHaveText("Outline ready.")
      } else {
        if (surface === "project") {
          await createNotes(page, { "Projects/Course site.md": "---\nstatus: todo\n---\n" })
          await openTaskChute(page)
        }
        await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
        await expect(root.locator(".ai-chat__new")).toBeVisible()
        await page.evaluate(() => {
          const ws = window.app.workspace as unknown as { rightSplit: { setSize(n: number): void } }
          ws.rightSplit.setSize(620)
        })
      }
      const plus = surface === "bot" ? root.locator(".ai-chat__tabs").getByRole("button", { name: "New chat", exact: true })
        : surface === "project" ? root.locator(".ai-chat__list-heading").getByRole("button", { name: "New chat" })
        : root.locator(".ai-chat__new")
      await expect(plus).toBeVisible()
      await page.waitForTimeout(450)
      const start = agent.received().length
      const calls = () => agent.received().slice(start)
      const modes = (requests: ReturnType<typeof calls>) => requests
        .filter(r => r.method === "session/set_config_option" && r.params.configId === "mode")
        .map(r => r.params.value)
      const journal: unknown[] = []
      async function measure(stage: string) {
        const requests = calls()
        const load = requests.findIndex(r => r.method === "session/load")
        const firstPrompt = requests.find(r => r.method === "session/prompt")
        const item = {
          stage, pickers: await pickers.allTextContents(), modes: modes(requests),
          models: agent.chosen("model"),
          responses: requests.filter(r => r.method === "proof/response").map(r => r.params),
          sameSession: load < 0 ? null : !!firstPrompt?.params.sessionId && requests[load].params.sessionId === firstPrompt.params.sessionId,
          modesAfterLoad: load < 0 ? null : modes(requests.slice(load)),
          opened: requests.map(r => r.method).filter(m => m === "session/new" || m === "session/load"),
          notices: await root.locator(".ai-chat__notice").count(), answers: agent.answers(), replies: await replies.count(),
        }
        journal.push(item)
        writeFileSync(file + ".json", JSON.stringify(journal, null, 2))
        console.log(surface, scenario, JSON.stringify(item))
        return item
      }
      const film = candidate && surface === "right" && scenario === "claude" ? await record(page) : null
      const click = film?.click ?? ((el: Locator) => el.click({ timeout: 8000 }))
      try {
        await click(plus)
        if (surface === "bot") await expect(root.getByRole("tab")).toHaveCount(2)
        else await click(menu(surface === "project" ? "Course site" : name))
        if (surface === "project") await expect(root.locator(".ai-chat__name")).toContainText("Course site")
        await expect.poll(() => calls().some(r => r.method === "session/new")).toBe(true)
        await expect(pickers.first()).toHaveText(name)
        await expect(root.locator(".ai-chat__pickers")).toContainText("Opus")
        await page.waitForTimeout(450)
        const initial = await measure("new")
        await root.screenshot({ path: file + ".png" })
        expect(initial.opened).toEqual(["session/new"])
        expect(initial.modes).toEqual(candidate && mode ? [mode] : [])
        expect(initial.notices).toBe(0)
        const label = candidate ? next : old
        if (label) await expect(picker).toHaveText("Mode: " + label)
        else await expect(picker).toHaveCount(0)
        if (candidate && surface === "right" && scenario === host && mode && manual && old) {
          await page.waitForTimeout(750)
          await click(picker)
          await click(menu(old))
          await expect(picker).toHaveText("Mode: " + old)
          expect((await measure("picker")).modes).toEqual([mode, manual])
          await slash(root, next)
          await expect(picker).toHaveText("Mode: " + next)
          expect((await measure("slash")).modes).toEqual([mode, manual, mode])
        }
      } finally {
        await film?.stop()
      }
      if (!reconnect) return
      if (!planning && !offline && !modelChange) {
        if (host === "claude") {
          await picker.click()
          await menu("Manual").click()
        } else await slash(root, "Manual")
        await expect(picker).toHaveText("Mode: Manual")
      }
      const expectedModes = planning || offline || modelChange ? ["auto"] : host === "claude" ? ["auto", "default", "auto", "default"] : []
      const afterLoad = offline ? ["default"] : []
      await test.step("Permission before disconnect", async () => {
        await send(root, "Check the outline")
        const card = root.locator(".ai-chat__card", { hasText: "Review the outline" })
        await expect(card).toBeVisible()
        await expect(picker).toHaveText(planning ? "Mode: Plan" : offline || modelChange ? "Mode: Auto" : "Mode: Manual")
        const waiting = await measure("waiting")
        expect(waiting.answers).toEqual([])
        expect(waiting.modes).toEqual(expectedModes)
        await card.getByRole("button", { name: "Allow", exact: true }).click()
        await expect(replies).toHaveText("Outline ready.")
        if (modelChange) {
          const model = pickers.filter({ hasText: /^(Opus|Sonnet)$/ })
          for (const choice of ["Sonnet", "Opus"]) {
            await model.click()
            await menu(choice).click()
            await expect(model).toHaveText(choice)
            await expect(picker).toHaveText("Mode: Manual")
            await measure("model-" + choice)
          }
          expect(agent.chosen("model")).toEqual(["sonnet", "opus"])
          await root.screenshot({ path: file + "-manual.png" })
        }
        await expect(picker).toHaveText(offline ? "Mode: Auto" : "Mode: Manual")
        expect((await measure("before-disconnect")).answers).toEqual(["allow"])
      })
      await test.step("Manual still waits after Continue", async () => {
        await send(root, "Review again")
        const interrupted = root.locator(".ai-chat__card.is-interrupted")
        await expect(interrupted).toContainText("Sample disconnect")
        if (offline) {
          await picker.click()
          await menu("Manual").hover()
          await root.screenshot({ path: file + "-choice.png" })
          await menu("Manual").click()
          await expect(interrupted).toBeVisible()
          await expect(picker).toHaveText("Mode: Manual")
          const chosen = await measure("manual-while-disconnected")
          expect(chosen.opened).toEqual(["session/new"])
          expect(chosen.modes).toEqual(["auto"])
        }
        await interrupted.getByRole("button", { name: "Continue" }).click()
        const allow = root.locator(".ai-chat__card", { hasText: "Review after reconnect" })
          .getByRole("button", { name: "Allow", exact: true })
        await expect(allow).toBeVisible()
        await page.waitForTimeout(600)
        const pending = await measure("waiting-after-load")
        await root.screenshot({ path: file + "-waiting.png" })
        expect(pending.sameSession).toBe(true)
        expect(pending.answers).toEqual(["allow"])
        expect(pending.replies).toBe(1)
        expect(pending.modesAfterLoad).toEqual(afterLoad)
        if (offline) expect(pending.responses).toContainEqual({ source: "session/load", mode: "auto" })
        if (modelChange) expect(pending.responses).toContainEqual({ source: "model", mode: "default" })
        await expect(picker).toHaveText("Mode: Manual")
        await allow.click()
        await expect(replies).toHaveText(["Outline ready.", "Review complete."])
        await expect(interrupted).toHaveCount(0)
        const resumed = await measure("resumed")
        expect(resumed.opened).toEqual(["session/new", "session/load"])
        expect(resumed.modes).toEqual([...expectedModes, ...afterLoad])
        expect(resumed.modesAfterLoad).toEqual(afterLoad)
        expect(resumed.answers).toEqual(["allow", "allow"])
        expect(resumed.notices).toBe(0)
        await expect(picker).toHaveText("Mode: Manual")
        await root.screenshot({ path: file + "-resumed.png" })
      })
    })
  }
}

// Only the generated Claude process in this test's home waits for release files.
function holdClaudeResponses(home: string) {
  const script = join(home, ".local", "bin", "claude-agent-acp.js")
  const source = readFileSync(script, "utf8")
  const dispatch = "void answer(message).then((result) => send({ id: message.id, result }))"
  expect(source.split(dispatch)).toHaveLength(2)
  const send = "const send = (message) =>"
  expect(source.split(send)).toHaveLength(2)
  const wire = `
const trace = (...parts) => record({ method: "proof", params: { parts } })
const send = message => {
  if (message.method === "session/update") trace("notification", message.params.update.sessionUpdate)
  if (message.method === "session/request_permission") trace("permission", message.params.toolCall.title)
  transmit(message)
}
const transmit = (message) =>`
  const handler = `
  const mode = config.find(option => option.id === "mode")
  mode.options.push({ value: "plan", name: "Plan" })
  const flag = name => fs.existsSync(path.join(path.dirname(CONFIG), name))
  const hold = async name => {
    trace("holding", name, mode.currentValue)
    while (!flag("release-" + name)) await new Promise(resolve => setTimeout(resolve, 15))
  }
  const respond = async message => {
    const { id, method, params } = message
    const setting = method === "session/set_config_option" ? params.configId : ""
    const stage = method === "session/load" ? "load" : method
    if (method === "session/prompt") {
      const body = params.prompt.map(block => block.text).join("")
      const safe = ["Continue", "Check the outline", "Review again"].includes(body)
      trace("prompt", mode.currentValue, safe ? body : "unexpected content")
    } else trace("request", method, setting, setting ? params.value : "")
    if ((stage === "initialize" || stage === "load") && flag("wait-" + stage)) await hold(stage)
    if (method === "session/load" && flag("load-auto")) mode.currentValue = "auto"
    const firstSend = setting === "mode" && flag("first-send") && !flag("retry")
    if (firstSend && params.value === "default") {
      await hold("apply")
      if (flag("disconnect")) {
        trace("disconnect", mode.currentValue)
        process.exit(1)
      }
      if (flag("reject")) {
        trace("refusal", "default", mode.currentValue)
        send({ id, error: { code: -32602, message: "Mode refused" } })
        return
      }
    }
    if (setting && flag("refuse-" + params.value)) {
      await hold("refusal")
      trace("refusal", params.value, mode.currentValue)
      send({ id, error: { code: -32602, message: "Mode refused" } })
      return
    }
    if (setting === "model" && flag("model-manual")) mode.currentValue = "default"
    // Freeze the response before a concurrent mode request can mutate the config.
    const result = structuredClone(await answer(message))
    if (flag("mock-login")) {
      if (method === "initialize") result.authMethods = [{ id: "mock", name: "Sample sign in" }]
      if (method === "authenticate") fs.writeFileSync(path.join(path.dirname(CONFIG), "authenticated"), "1")
      if (method === "auth/status") {
        result.state = flag("authenticated") ? "authenticated" : "unauthenticated"
        trace("auth", result.state)
      }
    }
    if (firstSend) await hold(params.value)
    if (setting && flag("wait-" + setting) && !flag("release-" + setting)) await hold(setting)
    const reported = result.configOptions?.find(option => option.id === "mode")?.currentValue
    trace("response", method, reported || "", setting, mode.currentValue)
    send({ id, result })
  }
  let buffer = ""`
  expect(source.split('let buffer = ""')).toHaveLength(2)
  writeFileSync(script, source.replace(send, wire).replace('let buffer = ""', handler).replace(dispatch, "void respond(message)"))
}

if (candidate) for (const scenario of [
  "initialize", "load", "success-first", "refusal-first",
  "restore-model-first", "restore-mode-first", "undo-offline", "undo-load",
  "model-plan-success-first", "model-plan-refusal-first", "model-effort-success-first", "model-effort-refusal-first",
  "first-opening", "first-stale", "first-ready", "first-login-opening", "first-login-stale", "first-login-ready",
  "first-reject", "first-disconnect", "first-plan-earlier", "first-plan-later",
]) {
  test("Claude " + scenario, async ({ obsidian: { page }, home }) => {
    const file = join(process.env.EVIDENCE!, "timing-" + scenario)
    const opening = scenario === "initialize" || scenario === "load"
    const restore = scenario.startsWith("restore-")
    const undo = scenario.startsWith("undo-")
    const modelChange = scenario.startsWith("model-")
    const refusal = modelChange || scenario === "success-first" || scenario === "refusal-first"
    const firstSend = scenario.startsWith("first-")
    const signIn = scenario.startsWith("first-login-")
    const agent = writeFakeAgent(home!, { turns: [
      firstSend ? [{ ask: "Review the outline" }, reply("Outline ready.")] : [reply("Outline ready.")],
      [{ crash: "Sample disconnect" }], [{ ask: "Review after reconnect" }, reply("Review complete.")],
    ] })
    holdClaudeResponses(home!)
    const flag = (name: string) => writeFileSync(join(home!, ".fake-claude", name), "1")
    if (firstSend) flag("first-send")
    if (signIn) flag("mock-login")
    const events = () => agent.received().flatMap(x => {
      if (x.method === "proof") return [x.params.parts as string[]]
      if (x.method === "answered") return [["consent", String(x.params.optionId)]]
      return []
    })
    const held = async (name: string) => expect.poll(() => events().some(([type, key]) => type === "holding" && key === name)).toBe(true)
    const pane = page.locator(".mod-right-split .ai-chat")
    const pickers = pane.locator(".ai-chat__picker")
    const picker = pickers.filter({ hasText: /^Mode: / })
    const model = pickers.filter({ hasText: /^(Opus|Sonnet)$/ })
    const replies = pane.locator(".ai-chat__reply")
    const queued = pane.locator(".ai-chat__queued-text")
    const phase = () => page.evaluate(() => {
      const view = window.app.workspace.getLeavesOfType("taskchute-ai-chat")[0]?.view as
        { conversation?: { phase: { kind: string; state?: string } } }
      const current = view?.conversation?.phase
      return current?.state ?? current?.kind
    })
    const snapshots: unknown[] = []
    async function mark(stage: string) {
      const labels = await pickers.allTextContents()
      const history = events()
      const prompts = history.filter(([type]) => type === "prompt")
      const queue = firstSend ? (await queued.allTextContents()).map(text => text === "Check the outline" ? text : "unexpected content") : undefined
      snapshots.push({ stage, labels, queue, phase: firstSend ? await phase() : undefined, eventCount: history.length, prompts: prompts.length,
        continues: prompts.filter(([, , body]) => body === "Continue").length, answers: agent.answers(), replies: await replies.count() })
    }
    async function pick(value: string, button = picker) {
      await button.click()
      const option = page.locator(".menu .menu-item-title").filter({ hasText: value }).first()
      await option.hover()
      if (opening || (restore && value === "Manual")) await pane.screenshot({ path: file + "-select.png" })
      await option.click()
      await mark("picked " + value)
    }
    async function pending(stage: string, label: string) {
      await expect(picker).toHaveText("Mode: " + label)
      await page.waitForTimeout(350)
      await mark(stage)
      await pane.screenshot({ path: file + "-" + stage + ".png" })
      expect(agent.messages()).toHaveLength(2)
      expect(agent.answers()).toEqual([])
    }
    async function checkFirstSend() {
      const draft = "Check the outline"
      const duringOpen = scenario.endsWith("-opening")
      const stale = scenario.endsWith("-stale")
      const plan = scenario.startsWith("first-plan-")
      const disconnect = scenario === "first-disconnect"
      const rejected = scenario === "first-reject"
      const manual = page.locator(".menu .menu-item-title").filter({ hasText: /^Manual$/ })
      async function unsent(stage: string) {
        await expect(pane.locator(".ai-chat__queued-text, .ai-chat__user-text")).toHaveText(draft)
        await page.waitForTimeout(350)
        await mark(stage)
        await pane.screenshot({ path: file + "-" + stage + ".png" })
        expect(agent.messages()).toEqual([])
        expect(agent.answers()).toEqual([])
      }
      async function finishOpening() {
        flag("release-auto")
        await expect.poll(phase).toBe("idle")
        await mark("idle")
      }
      if (signIn) {
        await pane.locator(".is-sign-in").getByRole("button", { name: "Sign in", exact: true }).click()
      }
      await held("auto")
      await expect(picker).toHaveText("Mode: Auto")
      expect(await phase()).toBe(signIn ? "checking" : "opening")
      if (signIn) {
        expect(events().filter(([type]) => type === "auth")).toEqual([["auth", "unauthenticated"], ["auth", "authenticated"]])
        expect(events()).toContainEqual(["request", "authenticate", "", ""])
      }
      await mark("initial auto pending")
      await pane.locator("textarea").fill(draft)
      if (!duringOpen && !stale) await finishOpening()
      if (plan) {
        await pick("Plan")
        await held("plan")
      }
      if (disconnect) flag("disconnect")
      if (rejected) flag("reject")
      await picker.click()
      await expect(manual).toBeVisible()
      if (stale) {
        const previous = (await manual.elementHandle())!
        await mark("menu open before auto response")
        await finishOpening()
        expect(await previous.evaluate(el => el.isConnected)).toBe(true)
      }
      await manual.click()
      await pane.locator(".ai-chat__send").click()
      await held("apply")
      await unsent("before-apply")
      if (duringOpen) {
        await expect(picker).toHaveText("Mode: Manual")
        flag("release-auto")
        await unsent("auto-confirmed")
      }
      if (scenario === "first-plan-earlier") {
        flag("release-plan")
        await expect(picker).toHaveText("Mode: Plan")
        await unsent("plan-confirmed")
      }
      flag("release-apply")
      if (rejected || disconnect) {
        const interrupted = pane.locator(".ai-chat__card.is-interrupted")
        if (disconnect) await expect(interrupted).toBeVisible()
        else await expect(pane.locator(".ai-chat__notice")).toContainText("Mode refused")
        await expect(pane.locator(".ai-chat__queued-label")).toHaveText("Not sent")
        await expect(queued).toHaveText(draft)
        await unsent("held")
        flag("retry")
        if (disconnect) {
          await interrupted.getByRole("button", { name: "Continue" }).click()
          await expect.poll(phase).toBe("idle")
          await unsent("reconnected")
        }
        await expect(picker).toHaveText("Mode: Auto")
        await pick("Manual")
        await expect(picker).toHaveText("Mode: Manual")
        await expect(queued).toHaveText(draft)
        await expect(pane.locator(".ai-chat__queued-label")).toHaveText("Not sent")
        await unsent("before-explicit-resend")
        await pane.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" }).click()
      } else {
        await held("default")
        expect(events()).toContainEqual(["holding", "default", "default"])
        await unsent("applied-no-reply")
        flag("release-default")
      }
      const allow = pane.locator(".ai-chat__card", { hasText: "Review the outline" }).getByRole("button", { name: "Allow", exact: true })
      await expect(allow).toBeVisible()
      if (scenario === "first-plan-later") {
        flag("release-plan")
        await expect.poll(events).toContainEqual(["response", "session/set_config_option", "plan", "mode", "default"])
      }
      await expect(picker).toHaveText("Mode: Manual")
      await expect(queued).toHaveCount(0)
      await mark("before consent")
      const order = events()
      const confirmed = order.findIndex(([type, , value, key]) => type === "response" && key === "mode" && value === "default")
      expect(confirmed).toBeGreaterThan(0)
      expect(order.findIndex(([type]) => type === "prompt")).toBeGreaterThan(confirmed)
      expect(order.filter(([type]) => type === "prompt")).toEqual([["prompt", "default", draft]])
      expect(agent.answers()).toEqual([])
      await allow.click()
      await expect(replies).toHaveText("Outline ready.")
      expect(agent.messages()).toEqual([draft])
      expect(agent.answers()).toEqual(["allow"])
      await pane.screenshot({ path: file + "-done.png" })
    }
    await frame(page)
    await enableAiTasks(page, agent.cli)
    await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
    await expect(pane.locator(".ai-chat__new")).toBeVisible()
    await page.evaluate(() => (window.app.workspace as unknown as { rightSplit: { setSize(n: number): void } }).rightSplit.setSize(620))
    await pane.locator(".ai-chat__new").click()
    await page.locator(".menu .menu-item-title").filter({ hasText: "Claude" }).first().click()
    try {
      if (firstSend) {
        await checkFirstSend()
        return
      }
      await expect(picker).toHaveText("Mode: Auto")
      if (undo || (refusal && !modelChange)) {
        await pick("Manual")
        await expect(picker).toHaveText("Mode: Manual")
      }
      if (restore) {
        await pick("Sonnet", model)
        await expect(model).toHaveText("Sonnet")
      }
      if (refusal) {
        const effort = scenario.includes("effort")
        const rejected = modelChange ? effort ? "low" : "plan" : "default"
        const success = modelChange ? "model" : "mode"
        const expected = modelChange ? "Manual" : "Auto"
        flag("refuse-" + rejected)
        flag("wait-" + success)
        if (modelChange) {
          flag("model-manual")
          await pick("Sonnet", model)
        } else await pick("Auto")
        await held(success)
        if (effort) await pick("Low", pickers.filter({ hasText: /^Effort: / }))
        else if (modelChange) await pick("Plan")
        else await slash(pane, "Manual")
        await held("refusal")
        await mark("both pending")
        const notice = pane.locator(".ai-chat__notice", { hasText: "Mode refused" })
        for (const outcome of scenario.endsWith("success-first") ? [success, "refusal"] : ["refusal", success]) {
          flag("release-" + outcome)
          if (outcome === success) await expect(picker).toHaveText("Mode: " + expected)
          else await expect(notice).toBeVisible()
          await mark(outcome)
        }
        expect(agent.chosen("mode")).toEqual(modelChange ? effort ? ["auto"] : ["auto", "plan"] : ["auto", "default", "auto", "default"])
        expect(events()).toContainEqual(["refusal", rejected, modelChange ? "default" : "auto"])
        if (modelChange) {
          await expect(model).toHaveText("Sonnet")
          expect(events()).toContainEqual(["response", "session/set_config_option", "default", "model", "default"])
          expect(events()).not.toContainEqual(["notification", "config_option_update"])
        }
        await expect(picker).toHaveText("Mode: " + expected)
        await pane.screenshot({ path: file + "-refused.png" })
      }
      await send(pane, "Check the outline")
      await expect(replies).toHaveText("Outline ready.")
      const initialMode = undo || modelChange ? "default" : "auto"
      expect(events()).toContainEqual(["prompt", initialMode, "Check the outline"])
      if (refusal && !modelChange) return

      await send(pane, "Review again")
      const interrupted = pane.locator(".ai-chat__card.is-interrupted")
      await expect(interrupted).toContainText("Sample disconnect")
      expect(events()).toContainEqual(["prompt", initialMode, "Review again"])
      await mark("disconnected")
      const resume = () => interrupted.getByRole("button", { name: "Continue" }).click()
      const boundary = events().length
      if (undo) {
        if (scenario === "undo-load") {
          flag("wait-load")
          await resume()
          await held("load")
        }
        await expect(picker).toHaveText("Mode: Manual")
        await pick("Bypass permissions")
        await pending("bypass", "Bypass permissions")
        await pick("Manual")
        await pending("undo", "Manual")
        if (scenario === "undo-load") {
          expect(events().at(-1)?.slice(0, 2)).toEqual(["holding", "load"])
          flag("release-load")
        } else {
          expect(events()).toHaveLength(boundary)
          await resume()
        }
      } else if (modelChange) {
        await resume()
      } else {
        const gate = restore ? "model" : scenario
        flag("load-auto")
        flag("wait-" + gate)
        flag("wait-mode")
        await resume()
        await held(gate)
        await expect(picker).toHaveText("Mode: Auto")
        await pick("Manual")
        if (opening) {
          await pending("opening", "Manual")
          expect(events().at(-1)?.slice(0, 2)).toEqual(["holding", gate])
          expect(agent.chosen("mode")).toEqual(["auto"])
          flag("release-" + gate)
        }
        await held("mode")
        expect(agent.chosen("mode")).toEqual(["auto", "default"])
        await pending("config-pending", "Manual")
        if (restore) {
          const first = scenario === "restore-model-first" ? "model" : "mode"
          flag("release-" + first)
          await expect.poll(() => events().slice(boundary).some(([type, , , key]) => type === "response" && key === first)).toBe(true)
          await pending(first + "-confirmed", "Manual")
          flag(first === "model" ? "release-mode" : "release-model")
        } else flag("release-mode")
      }
      const allow = pane.locator(".ai-chat__card", { hasText: "Review after reconnect" })
        .getByRole("button", { name: "Allow", exact: true })
      await expect(allow).toBeVisible()
      await expect(picker).toHaveText("Mode: Manual")
      await page.waitForTimeout(600)
      await mark("before consent")
      await pane.screenshot({ path: file + "-waiting.png" })
      const sequence = events().slice(boundary).filter(([type, method]) => type !== "notification" && method !== "quota/status")
      const requests = sequence.filter(([type, method]) => type === "request" && method === "session/set_config_option")
      expect(requests.map(row => row.slice(2))).toEqual([
        ...(restore || modelChange ? [["model", "sonnet"]] : []),
        ...(restore || opening ? [["mode", "default"]] : []),
      ])
      expect(sequence.filter(([type, method]) => type === "response" && method === "session/set_config_option")).toHaveLength(requests.length)
      expect(sequence).toContainEqual(["response", "session/load", opening || restore ? "auto" : "default", "", opening || restore ? "auto" : "default"])
      expect(sequence.slice(-2)).toEqual([["prompt", "default", "Continue"], ["permission", "Review after reconnect"]])
      expect(agent.messages()).toHaveLength(3)
      expect(agent.answers()).toEqual([])
      await expect(replies).toHaveText("Outline ready.")
      await allow.click()
      await expect(replies).toHaveText(["Outline ready.", "Review complete."])
      await expect(picker).toHaveText("Mode: Manual")
      await expect(pane.locator(".ai-chat__notice")).toHaveCount(modelChange ? 1 : 0)
      expect(agent.answers()).toEqual(["allow"])
      expect(events().filter(([type]) => type === "prompt")).toHaveLength(3)
      await pane.screenshot({ path: file + "-allowed.png" })
    } finally {
      await mark("end")
      writeFileSync(file + ".json", JSON.stringify({ snapshots, events: events() }, null, 2))
    }
  })
}
