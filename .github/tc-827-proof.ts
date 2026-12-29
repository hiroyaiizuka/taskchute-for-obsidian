import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { chmodSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey, writeNodeCli } from "../../helpers/aiTask"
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
  const bin = join(home, ".local", "bin")
  const source = host === "codex" || host === "claude" ? join(bin, "claude-agent-acp") : agent.cli
  const script = readFileSync(source + ".js", "utf8")
  const modeLine = /^ +\{ id: "mode", category: "mode", .*$/m
  expect(script).toMatch(modeLine)
  const mode = {
    id: "mode", category: "mode", name: "Mode", type: "select", currentValue: "workspace-write",
    options: [{ value: "workspace-write", name: "Workspace access" }, { value: "agent", name: "Auto review" }],
  }
  const adapted = monitorPeer(host === "claude" ? script : script.replace(modeLine, host === "codex" ? JSON.stringify(mode) + "," : ""), host)
  if (host === "codex") writeNodeCli(bin, "codex-acp", adapted)
  else writeFileSync(source + ".js", adapted)
  return agent
}

// Record only synthetic labels, connection, request and effective settings.
function monitorPeer(script: string, host: Host) {
  const dispatch = "void answer(message).then((result) => send({ id: message.id, result }))"
  expect(script.split(dispatch)).toHaveLength(2)
  return script.replace(dispatch, `{
        const { id, method, params } = message
        const body = params?.prompt?.find(block => block.type === "text")?.text || ""
        const label = ["Fresh", "New", "Plan the course", "Check the outline", "Review again", "Continue"].find(x => body === x)
        const logPeer = (stage, result) => record({ method:"proof/peer", params:{
          stage, id, method, host:"${host}", label, session:result?.sessionId || params?.sessionId,
          connection:process.pid, stop:result?.stopReason, at:Date.now(),
          ...Object.fromEntries(config.map(x => [x.id, x.currentValue]))
        } })
        if (method.startsWith("session/")) logPeer("request")
        // Leave the scripted conversation and its turn count intact for the reconnect checks.
        const probe = method === "session/prompt" && (label === "Fresh" || label === "New")
        const respond = async () => {
          if (!probe) return answer(message)
          if (!config.some(item => item.id === "mode")) {
            const { outcome } = await ask("session/request_permission", { sessionId:params.sessionId,
              toolCall:{toolCallId:"confirm",title:"Review selection"},
              options:[{optionId:"allow",kind:"allow_once",name:"Allow"}, {optionId:"reject",kind:"reject_once",name:"Reject"}] })
            record({method:"answered", params:outcome})
          }
          return {stopReason:"end_turn"}
        }
        void respond().then(result => {
          if (method.startsWith("session/")) logPeer("response", result)
          send({ id, result })
        })
      }`)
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

async function slash(root: Locator, value: string, setting = "Mode", evidence?: string) {
  const input = root.locator("textarea")
  await input.pressSequentially("/" + setting.toLowerCase(), { delay: 100 })
  const rows = root.locator(".ai-chat__slash-row:visible")
  await rows.getByText(setting, { exact: true }).click()
  await root.page().waitForTimeout(700)
  if (evidence) {
    await expect(rows.getByText(value, { exact: true })).toBeVisible()
    await root.screenshot({ path: evidence + ".png" })
  }
  await rows.getByText(value, { exact: true }).click()
  await expect(input).toHaveValue("")
  await expect(rows).toHaveCount(0)
}

async function chooseModel(root: Locator, name: string, low = false) {
  const trigger = root.locator(".ai-chat-model-picker__trigger")
  await trigger.click()
  const dialog = root.page().getByRole("dialog", { name: "Choose AI model" })
  if (low) await dialog.locator('[data-effort="low"]').click()
  await dialog.locator(".ai-chat-model-picker__model").filter({ hasText: name }).click()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toContainText(name)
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
          peer: requests.filter(r => r.method === "proof/peer").map(r => r.params),
          firstSession: agent.received().slice(0, start).find(r => r.method === "session/prompt")?.params.sessionId,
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
      const click = (el: Locator) => film ? film.click(el) : el.click({ timeout: 8000 })
      try {
        await click(plus)
        if (surface === "bot") await expect(root.getByRole("tab")).toHaveCount(2)
        else await click(menu(surface === "project" ? "Course site" : name))
        if (surface === "project") await expect(root.locator(".ai-chat__name")).toContainText("Course site")
        await expect.poll(() => calls().some(r => r.method === "session/new")).toBe(true)
        await expect(root.locator(".ai-chat-model-picker__trigger")).toContainText(name + " · Opus")
        await page.waitForTimeout(450)
        const initial = await measure("new")
        await root.screenshot({ path: file + ".png" })
        expect(initial.opened).toEqual(["session/new"])
        expect(initial.modes).toEqual(candidate && mode ? [mode] : [])
        expect(initial.notices).toBe(0)
        const label = candidate ? next : old
        if (label) await expect(picker).toHaveText("Mode: " + label)
        else await expect(picker).toHaveCount(0)
        const session = initial.peer.find(x => x.method === "session/new" && x.stage === "response")?.session
        expect(session).toBeTruthy()
        if (surface === "bot") {
          expect(initial.firstSession).toBeTruthy()
          expect(session).not.toBe(initial.firstSession)
        }
        async function probe(body: string, effective: string | null) {
          await send(root, body)
          const packets = () => calls().filter(x => x.method === "proof/peer" && x.params.label === body).map(x => x.params)
          if (!effective) {
            const card = root.locator(".ai-chat__card", { hasText: "Review selection" })
            await expect(card).toBeVisible()
            expect((await measure("question")).answers).toEqual([])
            await card.getByRole("button", {name:"Allow", exact:true}).click()
            await expect.poll(() => agent.answers()).toEqual(["allow"])
          }
          await expect.poll(() => packets().length).toBe(2)
          const [receipt, done] = packets()
          expect(receipt).toMatchObject({stage:"request", session, host, model:"opus", effort:"high"})
          expect(receipt.mode ?? null).toBe(effective)
          expect(done).toMatchObject({stage:"response", session, id:receipt.id, connection:receipt.connection, stop:"end_turn"})
          await measure("received " + body)
          await root.screenshot({path:file + "-" + body + ".png"})
        }
        if (candidate && !mode && !reconnect) await probe("New", null)
        if (candidate && scenario === host && mode && manual && old) {
          await probe("Fresh", mode)
          await page.waitForTimeout(750)
          await click(picker)
          await click(menu(old))
          await expect(picker).toHaveText("Mode: " + old)
          expect((await measure("picker")).modes).toEqual([mode, manual])
          await probe("New", manual)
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
      const expectedModes = planning ? ["auto", "default", "auto"] : offline || modelChange ? ["auto"] : host === "claude" ? ["auto", "default", "auto", "default"] : []
      const afterLoad = offline ? ["default"] : []
      await test.step("Permission before disconnect", async () => {
        await send(root, "Check the outline")
        const card = root.locator(".ai-chat__card", { hasText: "Review the outline" })
        await expect(card).toBeVisible()
        await expect(picker).toHaveText(planning ? "Mode: Plan" : offline || modelChange ? "Mode: Auto" : "Mode: Manual")
        const waiting = await measure("waiting")
        expect(waiting.answers).toEqual([])
        const check = waiting.peer.filter(x => x.stage === "request" && x.label === "Check the outline")
        expect(check).toHaveLength(1)
        expect(check[0]).toMatchObject({host, session:waiting.peer.find(x => x.method === "session/new" && x.stage === "response")?.session, model:"opus"})
        expect(waiting.modes).toEqual(expectedModes)
        await card.getByRole("button", { name: "Allow", exact: true }).click()
        await expect(replies).toHaveText("Outline ready.")
        if (modelChange) {
          for (const choice of ["Sonnet", "Opus"]) {
            await chooseModel(root, choice)
            await expect.poll(() => agent.chosen("model").at(-1)).toBe(choice.toLowerCase())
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
const trace = (...parts) => record({ method: "proof", params: { parts, at: Date.now() } })
const replyTo = new Map()
const send = message => {
  if (!message.method && replyTo.has(message.id)) {
    replyTo.get(message.id)(message)
    replyTo.delete(message.id)
  }
  if (message.method === "session/update") trace("notification", message.params.update.sessionUpdate)
  if (message.method === "session/request_permission") trace("permission", message.params.toolCall.title)
  transmit(message)
}
const transmit = (message) =>`
  const handler = `
  const mode = config.find(option => option.id === "mode")
  mode.options.push({ value: "plan", name: "Plan" })
  const flag = name => fs.existsSync(path.join(path.dirname(CONFIG), name))
  const model = config.find(option => option.id === "model")
  const connection = flag("track-peer") ? String(fs.readFileSync(log, "utf8").split("\\n").filter(line => line && JSON.parse(line).method === "started").length) : ""
  const effort = config.find(option => option.id === "effort")
  const observe = flag("observe-effort")
  if (flag("initial-low")) effort.currentValue = "low"
  if (flag("saved-opus")) {
    effort.currentValue = "low"
    if (flag("restore-sonnet")) model.currentValue = "sonnet"
    if (flag("prefer-exact")) {
      model.options.unshift({ value: "opus[1m]", name: "Opus[1m]" })
      model.currentValue = "opus[1m]"
    }
    trace("offered", connection, model.currentValue, ...model.options.map(item => item.value))
  }
  if (flag("edits")) mode.options.push({ value: "acceptEdits", name: "Accept edits" })
  const hold = async name => {
    trace("holding", name, mode.currentValue)
    while (!flag("release-" + name)) await new Promise(resolve => setTimeout(resolve, 15))
  }
  let slot = 0
  let manualWrites = 0
  const respond = async message => {
    const { id, method, params } = message
    const setting = method === "session/set_config_option" ? params.configId : ""
    const stage = method === "session/load" ? "load" : method
    if (method.startsWith("session/")) {
      const text = params.prompt?.find(item => item.type === "text")?.text
      const body = ["Continue", "Check the outline", "Review again", "Fresh", "Waiting", "New", "A", "B", "Draft it."].includes(text) ? text : undefined
      const envelope = (stage, response) => record({method:"envelope", params:{
        at:Date.now(), peer:process.pid, id, method, stage, session:response?.result?.sessionId || params.sessionId,
        body, setting, value:setting ? params.value : undefined, error:response?.error?.code, stop:response?.result?.stopReason,
        mode:mode.currentValue, model:model.currentValue, effort:effort.currentValue
      }})
      envelope("request")
      replyTo.set(id, message => envelope("response", message))
    }
    if (observe && setting) trace("write", connection, setting, params.value, model.currentValue, effort.currentValue)
    if (method === "session/prompt") {
      const body = params.prompt.map(block => block.text).join("")
      const safe = ["Continue", "Check the outline", "Review again", "Fresh", "Waiting", "New", "A", "B", "Draft it."].includes(body)
      if (flag("packets")) trace("packet", connection, params.sessionId, id, safe ? body : "unexpected content",
        params.prompt.filter(block => block.type === "image").length)
      trace("prompt", mode.currentValue, safe ? body : "unexpected content")
      if (connection) trace("receipt", connection, mode.currentValue, model.currentValue, safe ? body : "unexpected content")
      if (observe) trace("delivery", connection, mode.currentValue, model.currentValue, effort.currentValue, safe ? body : "unexpected content")
      if (flag("cut-next") && body === "B") {
        await hold("next")
        trace("disconnect", mode.currentValue)
        process.exit(1)
      }
      if (flag("cut-empty") && body === "A") {
        await hold("turn")
        trace("disconnect", mode.currentValue)
        process.exit(1)
      }
      if (flag("expire-prompt")) fs.writeFileSync(path.join(path.dirname(CONFIG), "expired"), "1")
      if (flag("expired") && !flag("authenticated")) {
        if (flag("unknown-delivery")) {
          trace("auth", "unknown", "end_turn")
          send({ method: "session/update", params: { sessionId: params.sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Please run /login" } } } })
          send({ id, result: { stopReason: "end_turn" } })
          return
        }
        trace("auth", "required")
        send({ id, error: { code: -32000, message: "Authentication required" } })
        return
      }
    } else trace("request", method, setting, setting ? params.value : "")
    if (method === "session/load" && flag("fail-load") && !flag("retry")) {
      trace("refusal", "load", mode.currentValue)
      send({ id, error: { code: -32602, message: "Load refused" } })
      return
    }
    if (method === "session/new" && flag("new-auto")) mode.currentValue = "auto"
    const index = connection === "1" && setting === "mode" && flag("sequence") ? ++slot : 0
    if (index) {
      trace("choice", index, id, params.value)
      await hold("choice-" + index)
      if (!flag("ok-" + index)) {
        const auth = flag("login-" + index)
        send({id, error:{code:auth ? -32000 : -32602, message:auth ? "Authentication required" : "Mode refused"}})
        trace(auth ? "sign-in" : "denied", index, id, params.value)
        if (index === 1 && flag("signal-plan")) {
          await hold("announce")
          mode.currentValue = "plan"
          trace("applied", "notification", mode.currentValue)
          send({method:"session/update", params:{sessionId:params.sessionId,
            update:{sessionUpdate:"config_option_update",configOptions:config}}})
        }
        return
      }
    }
    const overlap = flag("overlap") && !flag("retry")
    const live = setting === "mode" && (flag("live") || overlap) && !flag("retry")
    const manual = live && params.value === "default" ? ++manualWrites : 0
    const older = overlap ? setting === "model" : live && params.value === "bypassPermissions"
    if (older) await hold("apply-old")
    if (manual === 1) await hold("apply-new")
    if (manual === 2) {
      await hold("recheck")
      if (flag("auth-recheck")) {
        fs.writeFileSync(path.join(path.dirname(CONFIG), "expired"), "1")
        trace("auth", "recheck", mode.currentValue)
        send({ id, error: { code: -32000, message: "Authentication required" } })
        return
      }
      if (flag("drop-recheck")) {
        trace("disconnect", mode.currentValue)
        process.exit(1)
      }
      if (flag("deny-recheck")) {
        trace("refusal", "recheck", mode.currentValue)
        send({ id, error: { code: -32602, message: "Recheck refused" } })
        return
      }
    }
    if (stage === "initialize" && flag("outdated") && !flag("updated")) process.exit(1)
    if (setting === "mode" && flag("restore-gate")) {
      await hold("restore")
      if (flag("deny-restore")) {
        trace("refusal", params.value, mode.currentValue)
        send({ id, error: { code: -32602, message: "Mode refused" } })
        return
      }
    }
    if (setting === "mode" && flag("before-plan") && !flag("retry")) await hold("plan-apply")
    if ((stage === "initialize" || stage === "load") && flag("wait-" + stage)) await hold(stage)
    if (method === "session/load" && flag("load-auto")) mode.currentValue = "auto"
    if (method === "session/load" && flag("remove-plan")) {
      mode.options = mode.options.filter(option => option.value !== "plan")
      trace("removed", "plan")
    }
    if (method === "session/load" && flag("remove-edits")) {
      mode.options = mode.options.filter(option => option.value !== "acceptEdits")
      trace("removed", "acceptEdits")
    }
    const explicit = setting === "mode" && flag("explicit") && ["acceptEdits", "bypassPermissions"].includes(params.value) && !flag("refuse-" + params.value)
    if (explicit) {
      await hold("choice")
      if (flag("choice-exit")) {
        trace("disconnect", mode.currentValue)
        process.exit(1)
      }
      if (flag("choice-auth") || flag("choice-refused")) {
        const auth = flag("choice-auth")
        if (auth) fs.writeFileSync(path.join(path.dirname(CONFIG), "expired"), "1")
        trace(auth ? "auth" : "refusal", params.value, mode.currentValue)
        send({ id, error: { code: auth ? -32000 : -32602, message: auth ? "Authentication required" : "Mode refused" } })
        return
      }
    }
    if (setting === "effort" && flag("effort-check") && !flag("retry")) {
      await hold("effort")
      if (flag("effort-exit")) {
        trace("disconnect", mode.currentValue)
        process.exit(1)
      }
      trace("refusal", "effort", mode.currentValue)
      send({ id, error: { code: -32602, message: "Effort refused" } })
      return
    }
    const paired = (setting === "mode" || setting === "model") && flag("paired") && !flag("retry")
    if (paired && flag("reject-" + setting)) {
      await hold("pair-" + setting)
      trace("refusal", setting, mode.currentValue)
      send({ id, error: { code: -32602, message: "Setting refused" } })
      return
    }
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
    if (setting && flag("refuse-" + params.value) && !flag("retry")) {
      await hold("refusal")
      trace("refusal", params.value, mode.currentValue)
      send({ id, error: { code: -32602, message: "Mode refused" } })
      if (flag("cut-refusal")) {
        await hold("after-refusal")
        trace("disconnect", mode.currentValue)
        process.exit(1)
      }
      return
    }
    const bypass = setting === "mode" && params.value === "bypassPermissions" && flag("conflict")
    const atRequest = bypass ? structuredClone(config) : undefined
    const notify = async () => {
      await hold("publish")
      mode.currentValue = "default"
      trace("applied", "notification", mode.currentValue)
      send({ method: "session/update", params: { sessionId: params.sessionId,
        update: { sessionUpdate: "config_option_update", configOptions: config } } })
    }
    if (bypass && flag("bypass-last")) {
      if (flag("notify")) await notify()
      await hold("apply-bypass")
    }
    if (overlap && older) mode.currentValue = "auto"
    if (setting === "model" && ((flag("model-manual") && !flag("new-auto")) || flag("effort-check"))) mode.currentValue = "default"
    const changing = setting === "model" && ["opus", "opus[1m]"].includes(params.value) && flag("check-model") && !flag("second-pick")
    if (changing) {
      await hold("opus")
      if (flag("saved-opus")) fs.writeFileSync(path.join(path.dirname(CONFIG), "second-pick"), "1")
      if (flag("deny-opus")) {
        trace("refusal", params.value, model.currentValue)
        send({ id, error: { code: -32602, message: "Model refused" } })
        return
      }
    }
    if (setting === "model" && params.value === "other" && flag("deny-other")) {
      trace("refusal", "other", model.currentValue)
      send({ id, error: { code: -32602, message: "Model refused" } })
      return
    }
    if (setting === "model" && params.value === "opus" && flag("reset-effort")) {
      effort.currentValue = "low"
      if (flag("remove-high")) effort.options = effort.options.filter(item => item.value !== "high")
    }
    // Freeze the response before a concurrent mode request can mutate the config.
    const mismatch = changing && flag("ignore-opus")
    const result = structuredClone(mismatch ? { configOptions: config } : await answer(message))
    if (observe && setting) {
      trace(mismatch ? "unchanged" : "effective", connection, setting, mode.currentValue, model.currentValue, effort.currentValue)
      if (setting === "model" && params.value === "other" && flag("hold-other")) await hold("other")
      if (setting === "effort" && model.currentValue === "other" && flag("hold-high")) await hold("high")
      if (setting === "model" && params.value === "opus" && flag("reopen-manual") && connection === "3") await hold("reselection")
    }
    if (method === "session/load" && flag("omit-model")) {
      result.configOptions = result.configOptions.filter(option => option.id !== "model")
      trace("missing", "model")
    }
    if (connection && setting === "model") trace(mismatch ? "mismatch" : "model-applied", connection, params.value, model.currentValue)
    const missing = method === "session/load" && flag("no-mode") && !flag("return-mode")
    if (missing || (setting && flag("reopen-manual") && flag("no-mode") && !flag("release-offer") && !flag("return-mode"))) {
      result.configOptions = result.configOptions.filter(option => option.id !== "mode")
      if (missing) trace("missing", "mode")
    }
    if (setting && flag("measure") && !mismatch) trace("applied", params.value, mode.currentValue)
    if (changing) await hold("opus-reply")
    if (explicit) {
      if (flag("notify-choice")) send({ method: "session/update", params: { sessionId: params.sessionId,
        update: { sessionUpdate: "config_option_update", configOptions: config } } })
      await hold("choice-reply")
      if (flag("choice-applied")) {
        trace("disconnect", mode.currentValue)
        process.exit(1)
      }
    }
    if (live || older) {
      // Return identical snapshots in both orders, even when the model is applied last.
      if (overlap) result.configOptions.find(item => item.id === "model").currentValue = "sonnet"
      trace("applied", params.value, mode.currentValue)
      if (older) await hold("old")
      if (manual === 1) await hold("new")
      if (manual === 2) await hold("verified")
    }
    if (setting && flag("conflict")) trace("applied", setting, mode.currentValue)
    if (bypass) {
      // Keep the other fields identical across the two application orders.
      result.configOptions = atRequest.map(item => item.id === "mode" ? { ...item, currentValue: params.value } : item)
      if (flag("notify") && !flag("bypass-last")) await notify()
      await hold("bypass-response")
    }
    if (method === "session/prompt" && flag("cut-turn") && !flag("retry") && !flag("resumed")) {
      await hold("turn")
      if (!flag("complete-turn")) {
        trace("disconnect", mode.currentValue)
        process.exit(1)
      }
    }
    if (paired) {
      await hold("pair-" + setting)
      if (flag("drop-" + setting)) {
        trace("disconnect", mode.currentValue)
        process.exit(1)
      }
    }
    if (flag("mock-login")) {
      if (method === "initialize") result.authMethods = [{ id: "mock", name: "Sample sign in" }]
      if (method === "authenticate" && (!flag("two-logins") || flag("ready"))) fs.writeFileSync(path.join(path.dirname(CONFIG), "authenticated"), "1")
      if (method === "auth/status") {
        result.state = flag("authenticated") || (flag("expire-later") && !flag("expired")) ? "authenticated" : "unauthenticated"
        trace("auth", result.state)
      }
    }
    if (firstSend) await hold(params.value)
    if (firstSend && params.value === "auto" && flag("cut-auto")) {
      trace("disconnect", mode.currentValue)
      process.exit(1)
    }
    if (method === "session/prompt" && flag("count-auth")) {
      const draft = params.prompt.map(block => block.text).join("") === "Draft it."
      trace("completed", result.stopReason, mode.currentValue, draft ? "Draft it." : "other")
    }
    if (method === "session/prompt" && connection && params.prompt.map(block => block.text).join("") === "A")
      trace("completed-A", connection, result.stopReason, mode.currentValue, model.currentValue)
    if (method === "_session/steering") trace("steered", mode.currentValue, result.outcome)
    if (setting && flag("wait-" + setting) && !flag("release-" + setting)) await hold(setting)
    const beforePlan = setting === "mode" && connection === "1" && flag("z-notify")
    if (beforePlan && flag("z-mismatch")) result.configOptions.find(item => item.id === "mode").currentValue = "auto"
    const reported = result.configOptions?.find(option => option.id === "mode")?.currentValue
    if (index && flag("defer-" + index)) await hold("reply-" + index)
    if (observe && result.configOptions) trace("report", connection, setting || stage, reported || "",
      result.configOptions.find(option => option.id === "model").currentValue,
      result.configOptions.find(option => option.id === "effort").currentValue)
    trace("response", method, reported || "", setting, mode.currentValue)
    send({ id, result })
    if (index) trace("accepted", index, id, reported)
    if (method === "session/prompt" && flag("packets")) trace("done", connection, params.sessionId, id, result.stopReason)
    if (beforePlan) {
      await hold("update")
      if (flag("z-changed")) mode.currentValue = "auto"
      if (flag("z-removed")) mode.options = mode.options.filter(choice => choice.value !== "acceptEdits")
      trace("update", connection, mode.currentValue, ...mode.options.map(choice => choice.value))
      send({ method: "session/update", params: { sessionId: params.sessionId,
        update: { sessionUpdate: "config_option_update", configOptions: config } } })
    }
    if ((connection === "3" && setting === "mode" && params.value === "default" && flag("reopen-manual")) ||
        (connection === "1" && setting === "model" && flag("reopen-normal"))) {
      await hold("reopen")
      trace("disconnect", mode.currentValue)
      process.exit(1)
    }
    if (missing && flag("offer-mode")) {
      await hold("offer")
      send({ method: "session/update", params: { sessionId: params.sessionId,
        update: { sessionUpdate: "config_option_update", configOptions: config } } })
    }
    if (method === "session/prompt" && flag("advance-plan") && mode.currentValue === "auto") {
      await hold("advance")
      mode.currentValue = "plan"
      trace("applied", "notification", mode.currentValue)
      send({ method: "session/update", params: { sessionId: params.sessionId,
        update: { sessionUpdate: "config_option_update", configOptions: config } } })
    }
    if (method === "session/prompt" && flag("cut-idle") && !flag("retry")) {
      await hold("idle")
      trace("disconnect", mode.currentValue)
      process.exit(1)
    }
  }
  let buffer = ""`
  expect(source.split('let buffer = ""')).toHaveLength(2)
  writeFileSync(script, source.replace(send, wire).replace('let buffer = ""', handler).replace(dispatch, "void respond(message)"))
}

const sequences = {
  // Mode initials in click order, successful request number, response order, expected restore.
  "z2-in-order": ["ape", 1, "123", "a"],
  "z2-reverse": ["ape", 1, "231", "a"],
  "z2-model": ["ape", 1, "123", "a"],
  "z2-model-cut": ["ape", 1, "123", "?"],
  "z3-both": ["ep", 0, "21", "a"],
  "z3-unknown": ["ep", 0, "2", "?"],
  "a2-plan-last": ["apep", 1, "1423", "a"],
  "a2-plan-first": ["apep", 1, "1243", "a"],
  "a2-slash": ["app", 1, "132", "a"],
  "a1-auth": ["ape", 1, "123", "live"],
  "b1-auto": ["pap", 2, "213", "a"],
  "b1-edits": ["pep", 2, "123", "e"],
  "mp-notice": ["m", 0, "1", "m"],
  "mp-confirm": ["mp", 2, "12", "p"],
  "mp-refuse": ["mp", 0, "12", "m"],
  "mp-cut": ["mp", 0, "1", "m"],
  "n1-picker": ["mpa", 2, "123", "p"],
  "n1-slash": ["mpe", 2, "132", "p"],
  "n1-late": ["mpa", 2, "132", "p"],
  "n1-manual": ["mpm", 2, "123", "m"],
} as const

const zRoutes = ["task-auto", "task-edits", "picked-auto", "picked-edits"]
for (const scenario of candidate ? [
  "initialize", "load", "success-first", "refusal-first",
  "restore-model-first", "restore-mode-first", "undo-offline", "undo-load",
  "model-plan-success-first", "model-plan-refusal-first", "model-effort-success-first", "model-effort-refusal-first",
  "first-opening", "first-stale", "first-ready", "first-login-opening", "first-login-stale", "first-login-ready",
  "first-reject", "first-disconnect", "first-plan-earlier", "first-plan-later",
  "first-opening-reject", "first-opening-disconnect", "first-opening-early-disconnect",
  "first-bypass", "first-stop",
  "turn-success-first", "turn-refusal-first", "turn-before-apply", "turn-before-reply", "turn-refused",
  "both-model-ok", "both-mode-ok", "both-model-reject-mode", "both-mode-reject-model",
  "both-mode-reject-mode", "both-model-reject-model", "both-model-drop-mode", "both-mode-drop-model",
  "p1-cut-accept", "p1-cut-deny", "p1-login", "p1-login-refusal",
  "p1-plan-bypass-success", "p1-plan-bypass-refusal", "p1-default-plan-success", "p1-default-plan-refusal",
  "p1-plan-default-success", "p1-plan-default-refusal",
  "p2-mode-model-effort", "p2-model-mode-effort", "p2-model-effort-mode", "p3-setup", "p4-auth",
  "q1-edits-bypass-success", "q1-edits-bypass-refusal", "q1-edits-bypass-disconnect",
  "q2-manual-model", "q2-manual-mode", "q2-manual-notify",
  "q2-bypass-model", "q2-bypass-mode", "q2-bypass-notify", "q2-bypass-reconnect",
  "q3-lookup",
  "r1-live-manual", "r1-live-bypass", "r1-live-refuse", "r1-live-plan", "r1-live-drop",
  "r1-restore", "r1-steer", "first-opening-skip", "r2-bypass-offline",
  "r3-task", "r3-user", "r3-before", "r3-continue", "r3-unknown",
  ...["deferred", "third", "check-first", "check-last"].flatMap(order =>
    ["manual", "bypass"].map(first => "s1-refusal-" + order + "-" + first)),
  "s1-model-task-manual", "s1-model-task-model", "s1-model-plus-manual", "s1-model-plus-model",
  "s1-model-restore-manual", "s1-model-restore-model", "s1-model-restore-refused",
  "s2-login", "s2-load", "s3-transfer",
  "early-fast", "early-fast-bypass", "early-stale", "early-painted", "guard-plan",
  "t1-task", "t2-past",
  ...["task", "plus", "restore"].flatMap(route => ["exit", "auth", "deny"].map(reason => "t3-" + route + "-" + reason)),
  "u1-idle", "u1-working", "u1-load", "u1-plan", "u1-bypass", "u1-removed",
  "j4-before", "j4-card", "j4-latest", "j4-exit", "j4-applied", "j4-auth", "j4-refused", "j4-removed",
  ...["task", "plus", "restore"].flatMap(route => ["exit", "refused"].map(reason => "u2-" + route + "-" + reason)),
  ...["working", "login", "task"].flatMap(route => ["apply", "reply", "notify"].map(stage => "v1-" + route + "-" + stage)),
  "v1-working-bypass", "v1-login-bypass", "v2-refused", "v2-applied", "v3-persist", "v3-return", "v3-notify",
  "w1-auth", "w1-unknown",
  ...["plan", "bypass"].flatMap(last => ["apply", "reply", "later", "task"].map(stage => "w2-" + last + "-" + stage)),
  ...["notify", "manual"].flatMap(route => ["success", "refusal", "mismatch"].map(result => "w3-" + route + "-" + result)),
  "x3-auto-report", "x3-edits-report", "x3-model-only",
  "x2-alias", "x2-exact", "x2-both", "x2-missing", "x2-refusal", "x2-mismatch",
  ...["notify", "manual"].flatMap(route => ["refusal", "mismatch"].map(result => "x1-" + route + "-" + result)),
  ...["notify", "manual", "first", "first-picker"].flatMap(route =>
    ["success", "refusal", "mismatch"].map(result => "y2-" + route + "-" + result)),
  ...["saved", "model", "effort", "normal"].flatMap(stage =>
    ["keep", "reset", "invalid"].map(result => "y1-" + stage + "-" + result)),
  ...[...zRoutes, "plus-edits"].flatMap(route => ["success", "reverse", "notify"].map(order => "z1-" + route + "-" + order)),
  ...["changed", "removed", "mismatch", "unfinished", "pending", "manual"].map(reason => "z1-picked-edits-" + reason),
  ...Object.keys(sequences),
] : ["parent-manual", ...zRoutes.map(route => "parent-z1-" + route + "-success")]) {
  test("Claude " + scenario, async ({ obsidian: { page }, home }) => {
    const file = join(process.env.EVIDENCE!, "timing-" + scenario)
    const recoverySequence = sequences[scenario as keyof typeof sequences]
    const z1 = scenario.includes("z1-") || !!recoverySequence
    const skipTask = scenario.includes("z1-task-")
    const opening = scenario === "initialize" || scenario === "load"
    const restore = scenario.startsWith("restore-")
    const undo = scenario.startsWith("undo-")
    const modelChange = scenario.startsWith("model-")
    const refusal = modelChange || scenario === "success-first" || scenario === "refusal-first"
    const firstSend = scenario.startsWith("first-")
    const pair = scenario.startsWith("both-")
    const turn = scenario.startsWith("turn-")
    const loginPlan = scenario.startsWith("p1-login")
    const edits = scenario.startsWith("q1-")
    const recovery = scenario.startsWith("p1-") || edits
    const offlinePick = scenario === "r2-bypass-offline"
    const conflict = scenario.startsWith("q2-") || offlinePick
    const early = scenario.startsWith("early-")
    const live = scenario.startsWith("r1-live-") || early
    const auth = scenario.startsWith("r3-")
    const rejectedPlan = scenario.startsWith("s1-refusal-")
    const t3 = scenario.startsWith("t3-")
    const u1 = scenario.startsWith("u1-")
    const j4 = scenario.startsWith("j4-")
    const u2 = scenario.startsWith("u2-")
    const w1 = scenario.startsWith("w1-")
    const x1 = scenario.startsWith("x1-")
    const x2 = scenario.startsWith("x2-")
    const x3 = scenario.startsWith("x3-")
    const y2 = scenario.startsWith("y2-")
    const firstMissing = scenario.startsWith("y2-first-")
    const y1 = scenario.startsWith("y1-")
    const ordinary = scenario.startsWith("y1-normal-")
    const savedHigh = ordinary || scenario.startsWith("y1-saved-")
    const w2 = scenario.startsWith("w2-") || x3
    const w3 = scenario.startsWith("w3-") || x1 || y2
    const effortModel = scenario === "x2-both" || scenario === "x2-exact" ? "opus" : "opus[1m]"
    const wTask = w2 && scenario.endsWith("-task")
    const v1 = scenario.startsWith("v1-") || w2
    const v2 = scenario.startsWith("v2-")
    const v3 = scenario.startsWith("v3-") || w3 || x2 || y1
    const vLogin = v2 || wTask || /^v1-(login|task)-/.test(scenario)
    const overlap = scenario.startsWith("s1-model-") || t3
    const recovering = scenario.startsWith("s1-model-restore-") || scenario.startsWith("t3-restore-")
    const retryOpening = scenario.startsWith("s2-")
    const blank = scenario === "t1-task"
    const past = scenario === "t2-past"
    const transfer = scenario === "s3-transfer" || blank || past
    const task = skipTask || wTask || scenario === "r3-task" || scenario.startsWith("s1-model-task-") || blank || scenario.startsWith("t3-task-") || scenario.startsWith("u2-task-") || scenario.startsWith("v1-task-")
    const continuing = scenario === "r3-continue"
    const steer = scenario === "r1-steer"
    const lookup = scenario === "q3-lookup"
    const setup = scenario === "p3-setup"
    const signIn = scenario.startsWith("first-login-")
    const models = y1 ? ["sonnet", "other", "opus"] : x2 ? [effortModel, "sonnet"] : w1 || w2 || w3 || z1 ? ["sonnet", "opus"] : undefined
    const agent = writeFakeAgent(home!, { steers: steer, models, turns:
      steer ? [[reply("Working."), "until-stopped", reply("Done.")]]
      : continuing || scenario === "r1-restore" ? [[], [reply("Done.")]]
      : auth || live || /^s[123]-/.test(scenario) || transfer || t3 || scenario === "guard-plan" || u1 || j4 || u2 || v1 || v2 || v3 || w1 || z1 ? [[reply("Done.")]]
      : loginPlan ? [[{ ask: "Review after reconnect" }, reply("Review complete.")]]
      : scenario.startsWith("p2-") ? [[reply("First ready.")], [reply("Second ready.")]]
      : conflict ? [[reply("Fresh ready.")], [reply("First ready.")], [reply("Second ready.")]]
      : setup || lookup || scenario === "p4-auth" ? [[reply("Ready.")], [reply("First ready.")], [reply("Second ready.")], [reply("Sent.")]]
      : turn || recovery ? [[], [{ ask: "Review after reconnect" }, reply("Review complete.")]]
      : pair ? [[{ ask: "Review the outline" }, reply("Outline ready.")], [reply("Next ready.")], [reply("Saved draft sent.")]] : [
      firstSend ? [{ ask: "Review the outline" }, reply("Outline ready.")] : [reply("Outline ready.")],
      [{ crash: "Sample disconnect" }], [{ ask: "Review after reconnect" }, reply("Review complete.")],
    ] })
    holdClaudeResponses(home!)
    const flag = (name: string) => writeFileSync(join(home!, ".fake-claude", name), "1")
    if (firstSend && scenario !== "first-bypass") flag("first-send")
    if (signIn) flag("mock-login")
    if (models) flag("track-peer")
    if (w3 || y1 || z1) flag("observe-effort")
    if (z1) {
      flag("edits")
      flag("packets")
      flag("cut-turn")
    }
    if (y1) {
      flag("initial-low")
      flag(ordinary ? "reopen-normal" : "reopen-manual")
      if (!scenario.endsWith("-keep")) flag("reset-effort")
      if (scenario.endsWith("-invalid")) flag("remove-high")
    }
    if (x2) flag("saved-opus")
    if (edits || j4 || v1 || v2 || v3 || w1) flag("edits")
    if (u1 || j4 || u2 || v1 || v2 || v3 || w1) flag("measure")
    if (u2 && !scenario.includes("restore")) {
      flag("new-auto")
      flag("effort-check")
      flag("wait-model")
    }
    if (overlap && !recovering) {
      flag("new-auto")
      flag("overlap")
    }
    if (loginPlan || auth || transfer || scenario.endsWith("-auth") && t3 || vLogin || w1) {
      flag("mock-login")
      flag("expire-later")
    }
    if (auth || blank || vLogin) {
      flag("count-auth")
      if (!continuing) flag("expire-prompt")
      if (scenario === "r3-unknown" || v2) flag("unknown-delivery")
    }
    if (transfer) flag("count-auth")
    const events = () => agent.received().flatMap(x => {
      if (x.method === "proof") return [x.params.parts as string[]]
      if (x.method === "answered") return [["consent", String(x.params.optionId)]]
      return []
    })
    const held = async (name: string) => expect.poll(() => events().some(([type, key]) => type === "holding" && key === name)).toBe(true)
    const pane = page.locator(".mod-right-split .ai-chat")
    const pickers = pane.locator(".ai-chat__picker")
    const picker = pickers.filter({ hasText: /^Mode: / })
    const model = pane.locator(".ai-chat-model-picker__trigger")
    const replies = pane.locator(".ai-chat__reply")
    const queued = pane.locator(".ai-chat__queued-text")
    const phase = () => page.evaluate(() => {
      const view = (window.app.workspace.getLeavesOfType("taskchute-ai-chat")[0] as { view?: unknown } | undefined)?.view as
        { conversation?: { phase: { kind: string; state?: string } } }
      const current = view?.conversation?.phase
      return current?.state ?? current?.kind
    })
    const snapshots: unknown[] = []
    async function mark(stage: string) {
      const labels = await pickers.allTextContents()
      const history = events()
      const prompts = history.filter(([type]) => type === "prompt")
      const queue = (await queued.allTextContents()).map(text => ["Check the outline", "Review again", "Waiting", "New", "A", "B", "Fresh", "Draft it."].includes(text) ? text : "unexpected content")
      snapshots.push({ stage, labels, queue, phase: await phase(), eventCount: history.length, prompts: prompts.length,
        continues: prompts.filter(([, , body]) => body === "Continue").length, answers: agent.answers(), replies: await replies.count() })
    }
    async function pick(value: string) {
      await picker.click()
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
      const duringOpen = scenario.includes("-opening")
      const stale = scenario.endsWith("-stale")
      const plan = scenario.startsWith("first-plan-")
      const disconnect = scenario.endsWith("-disconnect")
      const rejected = scenario.endsWith("-reject")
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
      if (scenario !== "first-bypass") await held("auto")
      await expect(picker).toHaveText("Mode: Auto")
      if (scenario !== "first-bypass") expect(await phase()).toBe(signIn ? "checking" : "opening")
      if (signIn) {
        expect(events().filter(([type]) => type === "auth")).toEqual([["auth", "unauthenticated"], ["auth", "authenticated"]])
        expect(events()).toContainEqual(["request", "authenticate", "", ""])
      }
      await mark("initial")
      await pane.locator("textarea").fill(draft)
      if (scenario === "first-stop") {
        await pane.locator(".ai-chat__send").click()
        await unsent("opening")
        await pane.getByRole("button", { name: "Stop", exact: true }).click()
        await expect.poll(phase).toBe("interrupted")
        await expect(picker).toHaveText("Mode: Auto")
        await pick("Manual")
        await expect(picker).toHaveText("Mode: Manual")
        await unsent("interrupted")
        flag("retry")
        await pane.locator(".is-interrupted").getByRole("button", { name: "Continue" }).click()
        await confirmFirst()
        return
      }
      if (!duringOpen && !stale) await finishOpening()
      if (scenario === "first-bypass") {
        await pick("Manual")
        await expect.poll(events).toContainEqual(["response", "session/set_config_option", "default", "mode", "default"])
        await expect(picker).toHaveText("Mode: Manual")
        flag("first-send")
        await pick("Bypass permissions")
        await held("bypassPermissions")
        await expect(picker).toHaveText("Mode: Bypass permissions")
      }
      if (plan) {
        await pick("Plan")
        await held("plan")
        await expect(picker).toHaveText("Mode: Plan")
      }
      if (disconnect) flag("disconnect")
      if (rejected) flag("reject")
      if (scenario === "first-opening-skip") await pick("Bypass permissions")
      await picker.click()
      await expect(manual).toBeVisible()
      if (stale) {
        const previous = await manual.elementHandle()
        await mark("menu open before auto response")
        await finishOpening()
        expect(await previous.evaluate(el => el.isConnected)).toBe(true)
      }
      await manual.click()
      await pane.locator(".ai-chat__send").click()
      const early = scenario === "first-opening-early-disconnect"
      if (duringOpen) {
        await expect(picker).toHaveText("Mode: Manual")
        await unsent("waiting-for-auto")
        expect(agent.chosen("mode")).toEqual(["auto"])
        if (early) flag("cut-auto")
        flag("release-auto")
      }
      if (!early) {
        await held("apply")
        await unsent("before-apply")
        if (duringOpen) expect(agent.chosen("mode")).toEqual(["auto", "default"])
      }
      if (scenario === "first-bypass") {
        flag("release-bypassPermissions")
        await expect.poll(events).toContainEqual(["response", "session/set_config_option", "bypassPermissions", "mode", "bypassPermissions"])
        await expect(picker).toHaveText("Mode: Manual")
        await unsent("bypass-confirmed")
      }
      if (scenario === "first-plan-earlier") {
        flag("release-plan")
        await expect.poll(events).toContainEqual(["response", "session/set_config_option", "plan", "mode", "plan"])
        await expect(picker).toHaveText("Mode: Manual")
        await unsent("plan-confirmed")
      }
      flag("release-apply")
      if (rejected || disconnect) {
        const interrupted = pane.locator(".ai-chat__card.is-interrupted")
        if (disconnect || duringOpen) await expect(interrupted).toBeVisible({ timeout: 20000 })
        else await expect(pane.locator(".ai-chat__notice")).toContainText("Mode refused")
        await expect(pane.locator(".ai-chat__queued-label")).toHaveText("Not sent")
        await expect(queued).toHaveText(draft)
        await unsent("held")
        flag("retry")
        if (disconnect || duringOpen) {
          await interrupted.getByRole("button", { name: "Continue" }).click()
          await expect.poll(phase).toBe("idle")
          await unsent("reconnected")
        } else {
          await expect(picker).toHaveText("Mode: Auto")
          await pick("Manual")
        }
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
        if (scenario === "first-plan-later") {
          await expect.poll(events).toContainEqual(["response", "session/set_config_option", "default", "mode", "default"])
          await unsent("plan-still-pending")
          flag("release-plan")
          await expect.poll(events).toContainEqual(["response", "session/set_config_option", "plan", "mode", "default"])
        }
      }
      await confirmFirst()
      async function confirmFirst() {
        const allow = pane.locator(".ai-chat__card", { hasText: "Review the outline" }).getByRole("button", { name: "Allow", exact: true })
        await expect(allow).toBeVisible()
        if (plan) expect(agent.chosen("mode")).toEqual(["auto", "plan", "default", "default"])
        await expect(picker).toHaveText("Mode: Manual")
        await expect(queued).toHaveCount(0)
        await mark("before consent")
        const order = events()
        const confirmed = order.reduce((last, [type, method, value, key], index) => type === "response" && value === "default" &&
          (key === "mode" || ((disconnect || rejected || scenario === "first-stop") && method === "session/new")) ? index : last, -1)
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
    }
    async function checkParent() {
      await expect.poll(phase).toBe("idle")
      await expect(picker).toHaveText("Mode: Manual")
      await pick("Auto")
      await expect(picker).toHaveText("Mode: Auto")
      flag("first-send")
      await pane.locator("textarea").fill("Check the outline")
      await pick("Manual")
      await pane.locator(".ai-chat__send").click()
      await held("apply")
      await page.waitForTimeout(550)
      await mark("before-apply")
      await pane.screenshot({ path: file + "-before-apply.png" })
      flag("release-apply")
      await held("default")
      await mark("applied-no-reply")
      flag("release-default")
      await expect(picker).toHaveText("Mode: Manual")
      await expect(replies).toHaveText("Outline ready.")
      expect(agent.messages()).toEqual(["Check the outline"])
    }
    async function checkBoth() {
      const [, first, result, failed] = scenario.split("-")
      const second = first === "model" ? "mode" : "model"
      const draft = "Check the outline"
      const failedChange = result !== "ok"
      await expect.poll(phase).toBe("idle")
      flag("paired")
      if (failedChange) flag(result + "-" + failed)
      // Vary the request order independently of which setting is refused.
      const requestOrder = result === "reject" && failed === "mode" ? ["mode", "model"] : ["model", "mode"]
      for (const setting of requestOrder) {
        if (setting === "model") await chooseModel(pane, "Sonnet")
        else await pick("Manual")
        await held("pair-" + setting)
      }
      await send(pane, draft)
      async function waiting(stage: string) {
        await expect(queued).toHaveText(draft)
        await page.waitForTimeout(350)
        await mark(stage)
        await pane.screenshot({ path: file + "-" + stage + ".png" })
        expect(agent.messages()).toEqual([])
      }
      await waiting("both-pending")
      const start = events().length
      flag("release-pair-" + first)
      await expect.poll(() => events().slice(start).some(([kind, id, , key]) =>
        (kind === "response" && key === first) || (kind === "refusal" && id === first))).toBe(true)
      await waiting("first-response")
      flag("release-pair-" + second)
      const allow = pane.locator(".ai-chat__card").getByRole("button", { name: "Allow", exact: true })
      if (failedChange) {
        const interrupted = pane.locator(".is-interrupted")
        if (result === "drop") await expect(interrupted).toBeVisible()
        else {
          await expect(pane.locator(".ai-chat__notice")).toContainText("Setting refused")
          await expect.poll(() => events().slice(start).filter(([kind, , , key]) =>
            kind === "refusal" || (kind === "response" && (key === "model" || key === "mode"))).length).toBe(2)
        }
        await expect(pane.locator(".ai-chat__queued-label")).toHaveText("Not sent")
        await waiting("held")
        flag("retry")
        if (result === "drop") {
          await interrupted.getByRole("button", { name: "Continue" }).click()
          await expect.poll(phase).toBe("idle")
        } else if (failed === "mode") {
          await expect(picker).toHaveText("Mode: Auto")
          await pick("Manual")
        }
        await expect(picker).toHaveText("Mode: Manual")
        await waiting("recovered")
        await send(pane, "Fresh")
        await expect(allow).toBeVisible()
        await send(pane, "Waiting")
        await expect(queued).toHaveText([draft, "Waiting"])
        await expect(pane.locator(".ai-chat__queued-label")).toHaveText(["Not sent", "Send later"])
        await mark("two drafts")
        await allow.click()
        await expect(replies).toHaveText(["Outline ready.", "Next ready."])
        await expect(queued).toHaveText(draft)
        await expect.poll(phase).toBe("idle")
        await mark("before explicit resend")
        await pane.screenshot({ path: file + "-before-resend.png" })
        expect(agent.messages()).toEqual(["Fresh", "Waiting"])
        await pane.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" }).click()
        await expect(replies.last()).toHaveText("Saved draft sent.")
      } else {
        await expect(allow).toBeVisible()
        checkConfirmed(start, [first, second])
        await mark("both confirmed")
        await allow.click()
        await expect(replies).toHaveText("Outline ready.")
      }
      await expect(queued).toHaveCount(0)
      await expect(picker).toHaveText("Mode: Manual")
      const expected = failedChange ? ["Fresh", "Waiting", draft] : [draft]
      expect(events().filter(([kind]) => kind === "prompt")).toEqual(expected.map(body => ["prompt", "default", body]))
      expect(agent.messages()).toEqual(expected)
      await pane.screenshot({ path: file + "-done.png" })
    }
    const resume = () => pane.locator(".is-interrupted").getByRole("button", { name: "Continue" }).click()
    const login = () => pane.locator(".is-sign-in").getByRole("button", { name: "Sign in", exact: true }).click()
    async function release(key: string, gate = key) {
      const boundary = events().length
      flag("release-" + gate)
      await expect.poll(() => events().slice(boundary).some(([type, , , id]) =>
        key === "refusal" ? type === key : type === "response" && id === key)).toBe(true)
      await mark(key + " answered")
    }
    async function checkPlan() {
      const [, accepted, refused, order] = scenario.split("-")
      const cut = accepted === "cut"
      const manual = accepted === "default" || refused === "default"
      const expected = edits ? "acceptEdits" : manual ? "default" : "plan"
      const label = edits ? "Accept edits" : manual ? "Manual" : "Plan"
      const draft = "Check the outline"
      await expect.poll(phase).toBe("idle")
      flag(loginPlan ? "expired" : "cut-turn")
      flag("load-auto")
      await send(pane, draft)
      if (loginPlan) await expect.poll(phase).toBe("choosing")
      else await held("turn")
      flag(cut ? "before-plan" : "wait-mode")
      const firstChoice = edits ? label : accepted === "default" ? "Manual" : "Plan"
      await pick(firstChoice)
      await held(cut ? "plan-apply" : "mode")
      if (!cut) {
        // A second restriction or escalation requires a fresh menu. The early Manual cases stay ungated.
        await expect(picker).toHaveText("Mode: " + firstChoice)
        if (loginPlan) await release("mode")
        if (!loginPlan || refused) {
          const value = loginPlan || refused === "bypass" ? "bypassPermissions" : refused
          flag("refuse-" + value)
          await pick(value === "bypassPermissions" ? "Bypass permissions" : value === "plan" ? "Plan" : "Manual")
          await held("refusal")
          if (!loginPlan && order !== "refusal") await release("mode")
          if (order !== "disconnect") {
            await release("refusal")
            await expect(pane.locator(".ai-chat__notice")).toContainText("Mode refused")
          }
          if (order === "refusal") await release("mode")
        }
      }
      if (!loginPlan) {
        flag("release-turn")
        await expect.poll(phase).toBe("interrupted")
      }
      await expect(picker).toHaveText(order === "disconnect" ? unconfirmed : "Mode: " + label)
      await mark("before recovery")
      flag("retry")
      flag("restore-gate")
      const boundary = events().length
      if (loginPlan) await login()
      else await resume()
      if (order === "disconnect") {
        await expect.poll(phase).toBe("idle")
        await expect(picker).toHaveText(unconfirmed)
        await checkpoint("no-automatic-restore", [draft], true)
        expect(events().slice(boundary).filter(([, method]) => method === "session/set_config_option")).toEqual([])
        await pick(label)
      }
      await held("restore")
      await page.waitForTimeout(300)
      await mark("before reapplying")
      expect(agent.messages()).toEqual([draft])
      expect(events().slice(boundary).filter(([kind, method]) => kind === "request" && method === "session/set_config_option"))
        .toEqual([["request", "session/set_config_option", "mode", expected]])
      if (refused === "deny") flag("deny-restore")
      flag("release-restore")
      if (order === "disconnect") {
        await expect.poll(() => events().slice(boundary)).toContainEqual(["response", "session/set_config_option", expected, "mode", expected])
        await checkpoint("confirmed-no-continue", [draft])
        await send(pane, "Continue")
      }
      if (refused === "deny") {
        await expect.poll(phase).toBe("interrupted")
        expect(events()).toContainEqual(["refusal", "plan", "auto"])
        expect(agent.messages()).toEqual([draft])
        return
      }
      const allow = pane.locator(".ai-chat__card").getByRole("button", { name: "Allow", exact: true })
      await expect(allow).toBeVisible()
      await expect(picker).toHaveText("Mode: " + label)
      await mark("before consent")
      await pane.screenshot({ path: file + "-waiting.png" })
      expect(events().slice(boundary).filter(([kind, method]) => kind === "prompt" ||
        (kind === "response" && method === "session/set_config_option"))).toEqual([
        ["response", "session/set_config_option", expected, "mode", expected],
        ["prompt", expected, loginPlan ? draft : "Continue"],
      ])
      expect(agent.answers()).toEqual([])
      await allow.click()
      await expect(replies).toHaveText("Review complete.")
      expect(agent.messages()).toEqual([draft, loginPlan ? draft : "Continue"])
    }
    function checkConfirmed(start: number, order: string[]) {
      const sequence = events().slice(start)
      const firstPrompt = sequence.findIndex(([kind]) => kind === "prompt")
      expect(firstPrompt).toBeGreaterThan(0)
      const before = sequence.slice(0, firstPrompt)
      const responses = before.filter(([kind, , , key]) => kind === "response" && key)
      const repeated = before.filter(([kind, method]) => kind === "request" && method === "session/set_config_option")
        .filter(([, , key]) => key === "mode")
      // P2 starts before the initial Manual request. The two-setting cases start after it.
      expect(repeated.map(row => row[3])).toEqual(order.includes("effort") ? ["default", "default"] : ["default"])
      expect(responses.filter(row => row[3] === "mode").map(row => row[2])).toEqual(["default", "default"])
      const keys = responses.map(row => row[3])
      expect(keys.filter((key, i) => key !== "mode" || i === keys.indexOf("mode"))).toEqual(order)
    }
    async function checkOrder() {
      await expect.poll(phase).toBe("idle")
      const order = scenario.split("-").slice(1)
      for (const key of order) flag("wait-" + key)
      const boundary = events().length
      await chooseModel(pane, "Sonnet", true)
      await held("model")
      await send(pane, "A")
      await expect(queued).toHaveText("A")
      await pick("Manual")
      await held("mode")
      await send(pane, "B")
      for (const key of order) {
        await held(key)
        await expect(queued).toHaveText(["A", "B"])
        await page.waitForTimeout(300)
        await mark("before " + key)
        expect(agent.messages()).toEqual([])
        await release(key)
      }
      await expect(replies).toHaveText(["First ready.", "Second ready."])
      await expect.poll(phase).toBe("idle")
      await expect(queued).toHaveCount(0)
      await expect(picker).toHaveText("Mode: Manual")
      expect(agent.chosen("effort")).toEqual(["low"])
      expect(agent.messages()).toEqual(["A", "B"])
      checkConfirmed(boundary, order)
      expect(events().filter(([kind]) => kind === "prompt")).toEqual([["prompt", "default", "A"], ["prompt", "default", "B"]])
    }
    const sendHeld = pane.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" })
    const unconfirmed = "Mode: Unconfirmed — select again"
    async function checkpoint(stage: string, expected: string[], screenshot = false) {
      await page.waitForTimeout(250)
      await mark(stage)
      if (screenshot) await pane.screenshot({ path: file + "-" + stage + ".png" })
      expect(agent.messages()).toEqual(expected)
    }
    const receipts = () => events().filter(([kind]) => kind === "receipt").map(row => row.slice(1))
    const deliveries = () => events().filter(([kind]) => kind === "delivery").map(row => row.slice(1))
    function checkPackets(sent: string[]) {
      const packets = events().filter(row => row[0] === "packet")
      expect(packets.slice(1).map(row => row[4])).toEqual(sent)
      expect(new Set(packets.map(row => row[2])).size).toBe(1)
      expect(new Set(packets.map(row => row[1] + "/" + row[3])).size).toBe(packets.length)
      expect(events().filter(row => row[0] === "done")).toEqual(packets.slice(1).map(row => ["done", ...row.slice(1, 4), "end_turn"]))
    }
    async function checkSequence() {
      const [choices, success, order, restored] = recoverySequence
      const labels = { a:"Auto", p:"Plan", e:"Accept edits", m:"Manual" }
      const modes = { a:"auto", p:"plan", e:"acceptEdits", m:"default" }
      const prior = ["Check the outline"]
      const notified = choices.startsWith("m")
      const bypass = !notified && !scenario.startsWith("z3-")
      const modelWait = scenario.startsWith("z2-model")
      const blocked = restored === "?"
      await expect.poll(phase).toBe("idle")
      if (bypass) {
        await pick("Bypass permissions")
        await expect(picker).toHaveText("Mode: Bypass permissions")
      }
      await send(pane, prior[0])
      await held("turn")
      expect(deliveries()).toEqual([["1", bypass ? "bypassPermissions" : "auto", "sonnet", "high", prior[0]]])
      await checkpoint("before", prior, true)
      flag("sequence")
      if (notified) flag("signal-plan")
      if (success) flag("ok-" + success)
      if (scenario === "a1-auth") flag("login-3")
      const defer = scenario === "n1-slash" || modelWait
      if (defer) flag("defer-" + success)
      const slot = (i: number) => "choice-" + i
      const writes = () => events().filter(row => row[0] === "choice")
      const answer = async (i: number) => {
        const status = i === success ? "accepted" : scenario === "a1-auth" && i === 3 ? "sign-in" : "denied"
        flag("release-" + (defer && i === success ? "reply-" + i : slot(i)))
        await expect.poll(events).toContainEqual([status, ...writes()[i-1].slice(1)])
        await checkpoint(status + "-" + i, prior)
      }
      for (let i=1; i<=choices.length; i++) {
        const label = labels[choices[i-1] as keyof typeof labels]
        if (scenario === "a2-slash" && i === 3 || scenario === "n1-slash" && i === 2) {
          await slash(pane, label)
          await mark("slash " + label)
        } else await pick(label)
        await held(slot(i))
        if (defer && i === success) {
          flag("release-" + slot(i))
          await held("reply-" + i)
        }
        if (i === choices.length || notified && i === 1) {
          if (i === 1 || !notified) await send(pane, "Waiting")
          await expect(queued).toHaveText(["Waiting"])
        }
        if (notified && i === 1) {
          await answer(1)
          await held("announce")
          flag("release-announce")
          await expect(picker).toHaveText("Mode: Plan")
          await checkpoint("notification", prior, true)
        } else if (modelWait && i === 2) {
          flag("wait-model")
          await chooseModel(pane, "Opus")
          await held("model")
          await answer(1)
          await answer(2)
        } else if (i < choices.length) {
          await expect(picker).toHaveText("Mode: " + label)
        }
      }
      expect(writes().map(row => row[3])).toEqual([...choices].map(c => modes[c as keyof typeof modes]))
      expect(new Set(writes().map(row => row[2])).size).toBe(choices.length)
      for (const i of order.slice(notified ? 1 : modelWait ? 2 : 0)) await answer(Number(i))
      if (modelWait && !blocked) await release("model")
      await checkpoint("before-cut", prior, true)
      if (restored === "live") {
        flag("complete-turn")
        flag("release-turn")
        await expect.poll(phase).toBe("idle")
        expect(await queued.allTextContents()).toEqual(["Waiting"])
        expect(events().filter(x => x[0] === "done")).toHaveLength(1)
        flag("ok-4")
        await pick("Manual")
        await held(slot(4))
        flag("release-" + slot(4))
        await expect.poll(events).toContainEqual(["accepted", ...writes()[3].slice(1)])
        await checkpoint("confirmed", prior)
        await sendHeld.click()
        await expect.poll(phase).toBe("idle")
        await checkpoint("resent", [...prior, "Waiting"], true)
        expect(deliveries()[1]).toEqual(["1", "default", "sonnet", "high", "Waiting"])
        expect(events().filter(x => x[0] === "done")).toHaveLength(2)
        return
      }
      flag("release-turn")
      await expect.poll(phase).toBe("interrupted")
      if (modelWait && blocked) flag("release-model")
      flag("retry")
      flag("restore-gate")
      const key = blocked ? "m" : restored
      if (key === "m") flag("load-auto")
      const recovered = () => events().filter(row => row[0] === "write" && row[1] === "2" && row[2] === "mode").map(row => row[3])
      await resume()
      if (blocked) {
        await expect.poll(phase).toBe("idle")
        await expect(picker).toHaveText(unconfirmed)
        await sendHeld.click()
        await checkpoint("blocked", prior, true)
        expect(recovered()).toEqual([])
        await pick("Manual")
      }
      await held("restore")
      await checkpoint("awaiting-restore", prior, true)
      expect(recovered()).toEqual([modes[key]])
      await release("mode", "restore")
      await expect.poll(phase).toBe("idle")
      await expect(picker).toHaveText("Mode: " + labels[key])
      const sent = blocked ? [] : ["Continue"]
      await checkpoint("restored", [...prior, ...sent], true)
      await send(pane, "Fresh")
      sent.push("Fresh")
      await expect.poll(phase).toBe("idle")
      await checkpoint("new-message", [...prior, ...sent])
      await expect(queued).toHaveText(["Waiting"])
      await sendHeld.click()
      sent.push("Waiting")
      await expect(queued).toHaveCount(0)
      await expect.poll(phase).toBe("idle")
      await checkpoint("final", [...prior, ...sent], true)
      expect(recovered()).toEqual([modes[key]])
      expect(deliveries().slice(1)).toEqual(sent.map(body => ["2", modes[key], modelWait ? "opus" : "sonnet", "high", body]))
      checkPackets(sent)
    }
    async function checkPlanRecovery() {
      const [, origin, option, order] = scenario.replace(/^parent-/, "").split("-")
      const first = option === "auto" ? "auto" : "acceptEdits"
      const label = option === "auto" ? "Auto" : "Accept edits"
      const start = origin === "plus" ? "auto" : "bypassPermissions"
      const prior = [task ? "Draft it." : "Check the outline"]
      if (!task) {
        await expect.poll(phase).toBe("idle")
        if (origin === "picked") {
          await pick("Bypass permissions")
          await expect.poll(events).toContainEqual(["response", "session/set_config_option", start, "mode", start])
        }
        await send(pane, prior[0])
      }
      await held("turn")
      expect(deliveries()).toEqual([["1", start, "sonnet", "high", prior[0]]])
      await expect(picker).toHaveText("Mode: " + (origin === "plus" ? "Auto" : "Bypass permissions"))
      await checkpoint("before", prior, true)
      const before = agent.chosen("mode")
      flag("wait-mode")
      flag("refuse-plan")
      await pick(label)
      await held("mode")
      if (candidate) await expect(picker).toHaveText("Mode: " + label)
      await pick("Plan")
      await held("refusal")
      const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
      const attach = scenario === "z1-picked-edits-success"
      if (attach) {
        await pane.locator(".ai-chat__file-input").setInputFiles({name:"sketch.png",mimeType:"image/png",buffer:Buffer.from(pixel,"base64")})
        await expect(pane.locator(".ai-chat__attachments")).toBeVisible()
      }
      await send(pane, "Waiting")
      await expect(queued).toHaveText(["Waiting"])
      expect(agent.chosen("mode")).toEqual([...before, first, "plan"])
      const notify = ["notify", "changed", "removed", "mismatch"].includes(order)
      if (notify) {
        flag("z-notify")
        if (order !== "notify") flag("z-" + order)
      }
      const reject = async () => {
        await release("refusal")
        await expect(pane.locator(".ai-chat__notice", { hasText: "Mode refused" })).toBeVisible()
      }
      if (order === "reverse" || order === "unfinished") await reject()
      if (order !== "unfinished") {
        await release("mode")
        expect(events()).toContainEqual(["report", "1", "mode", order === "mismatch" ? "auto" : first, "sonnet", "high"])
        if (notify) {
          await held("update")
          flag("release-update")
          await expect.poll(events).toContainEqual(["notification", "config_option_update"])
        }
        if (order !== "reverse" && order !== "pending") await reject()
      }
      const uncertain = ["changed", "removed", "mismatch", "unfinished"].includes(order)
      const manual = order === "manual"
      const target = uncertain || manual ? "default" : order === "pending" ? "plan" : first
      await checkpoint("before-cut", prior, true)
      flag("release-turn")
      await expect.poll(phase).toBe("interrupted")
      if (order === "unfinished") {
        expect(events()).toContainEqual(["disconnect", first])
        expect(events()).not.toContainEqual(["report", "1", "mode", first, "sonnet", "high"])
        flag("release-mode") // old peer exited, keep the separate restore gate closed
      }
      if (manual) await pick("Manual")
      if (manual || uncertain) flag("load-auto")
      flag("retry")
      flag("restore-gate")
      await checkpoint("interrupted", prior, true)
      const writes = () => events().filter(([kind, conn, key]) => kind === "write" && conn === "2" && key === "mode").map(row => row[3])
      await resume()
      const drafts = ["Waiting"]
      if (uncertain) {
        await expect.poll(phase).toBe("idle")
        await expect(picker).toHaveText(unconfirmed)
        await send(pane, "New")
        drafts.push("New")
        await expect(queued).toHaveText(drafts)
        await sendHeld.click()
        await checkpoint("blocked", prior, true)
        expect(writes()).toEqual([])
        await pick("Manual")
      }
      await held("restore")
      expect(writes()).toEqual([target])
      if (uncertain) await sendHeld.click()
      await checkpoint("awaiting-restore", prior, true)
      expect(events().filter(([kind, conn, key]) => kind === "effective" && conn === "2" && key === "mode")).toEqual([])
      await release("mode", "restore")
      expect(events()).toContainEqual(["effective", "2", "mode", target, "sonnet", "high"])
      await expect.poll(phase).toBe("idle")
      await expect(picker).toHaveText("Mode: " + (uncertain || manual ? "Manual" : order === "pending" ? "Plan" : label))
      const sent = uncertain ? [] : ["Continue"]
      if (!candidate) sent.push("Waiting")
      await checkpoint("restored", [...prior, ...sent], true)
      await send(pane, "Fresh")
      await expect.poll(phase).toBe("idle")
      sent.push("Fresh")
      await checkpoint("new-message", [...prior, ...sent])
      if (candidate) {
        await expect(queued).toHaveText(drafts)
        await sendHeld.click()
        sent.push(...drafts)
      }
      await expect(queued).toHaveCount(0)
      await expect.poll(phase).toBe("idle")
      await checkpoint("final", [...prior, ...sent], true)
      expect(writes()).toEqual([target])
      expect(events()).toContainEqual(["report", "2", "mode", target, "sonnet", "high"])
      expect(deliveries()).toEqual([["1", start, "sonnet", "high", prior[0]],
        ...sent.map(body => ["2", target, "sonnet", "high", body])])
      checkPackets(sent)
      if (attach) {
        const images = agent.received().filter(x => x.method === "session/prompt").map(x =>
          (x.params.prompt as {type:string; data:string}[]).filter(b => b.type === "image").map(b => b.data))
        expect(images).toEqual([[], [], [], [pixel]])
        await mark("only Waiting contained the exact sample image")
      }
    }
    async function checkSkippedContinue() {
      const unknown = scenario === "w1-unknown"
      const warning = pane.locator(".ai-chat__notice", { hasText: "Delivery unconfirmed" })
      const prior = ["Check the outline"]
      await expect.poll(phase).toBe("idle")
      flag("cut-turn")
      flag("load-auto")
      flag("explicit")
      await send(pane, prior[0])
      await held("turn")
      await pick("Accept edits")
      await held("choice")
      flag("release-choice")
      await held("choice-reply")
      flag("release-turn")
      await expect.poll(phase).toBe("interrupted")
      flag("resumed")
      await resume()
      await expect.poll(phase).toBe("idle")
      await expect(picker).toHaveText(unconfirmed)
      await checkpoint("skipped", prior, true)
      expect(agent.chosen("mode")).toEqual(["auto", "acceptEdits"])
      await pick("Manual")
      await expect.poll(events).toContainEqual(["response", "session/set_config_option", "default", "mode", "default"])
      await expect(picker).toHaveText("Mode: Manual")
      flag("expire-prompt")
      if (unknown) flag("unknown-delivery")
      await send(pane, "A")
      await expect.poll(phase).toBe("choosing")
      expect(events()).toContainEqual(unknown ? ["auth", "unknown", "end_turn"] : ["auth", "required"])
      prior.push("A")
      flag("fail-load")
      await login()
      await expect.poll(phase).toBe("interrupted")
      expect(events().filter(([kind, key]) => kind === "refusal" && key === "load")).toHaveLength(1)
      await checkpoint("load-refused", prior, true)
      flag("retry")
      await resume()
      await expect.poll(phase).toBe("idle")
      await expect(warning).toHaveCount(unknown ? 1 : 0)
      if (unknown) {
        await expect(queued).toHaveText("A")
        await checkpoint("held", prior, true)
        await sendHeld.click()
      }
      await expect.poll(events).toContainEqual(["completed-A", "4", "end_turn", "default", "sonnet"])
      await expect.poll(phase).toBe("idle")
      prior.push("A")
      await checkpoint("delivered", prior, true)
      await expect(queued).toHaveCount(0)
      flag("cut-next")
      await send(pane, "B")
      await held("next")
      flag("release-next")
      await expect.poll(phase).toBe("interrupted")
      await resume()
      await expect.poll(phase).toBe("idle")
      await checkpoint("independent", [...prior, "B", "Continue"], true)
      expect(receipts()).toEqual([
        ["1", "auto", "sonnet", prior[0]], ["2", "default", "sonnet", "A"],
        ["4", "default", "sonnet", "A"], ["4", "default", "sonnet", "B"], ["5", "default", "sonnet", "Continue"],
      ])
      const recorded = await page.evaluate(id => {
        const plugin = window.app.plugins.plugins[id] as { aiTaskManager: {
          getRuns(): { events: { kind: string; text?: string }[] }[]
        } }
        return plugin.aiTaskManager.getRuns().flatMap(run => run.events)
          .filter(event => event.kind === "user-text" && event.text === "A").length
      }, PLUGIN_ID)
      const displayed = await pane.locator(".ai-chat__user-text").filter({ hasText: /^A$/ }).count()
      const completed = events().filter(([kind]) => kind === "completed-A").length
      snapshots.push({ stage: "A", recorded, displayed, completed })
      expect({ recorded, displayed, completed }).toEqual({ recorded: 1, displayed: 1, completed: 1 })
    }
    async function checkPendingModel(prior: string[]) {
      const notification = scenario.includes("-notify-")
      const peer = notification || firstMissing ? "3" : "4"
      const firstSlash = y2 && !scenario.includes("-picker-")
      const refusal = scenario.endsWith("-refusal")
      const failed = refusal || scenario.endsWith("-mismatch")
      await expect(model).toContainText("Sonnet")
      if (y2) {
        const connected = await page.evaluate(() => {
          const view = (window.app.workspace.getLeavesOfType("taskchute-ai-chat")[0] as { view?: unknown } | undefined)?.view as
            { conversation?: { client?: { isRunning: boolean } } }
          return !!view.conversation?.client?.isRunning
        })
        snapshots.push({ stage: "first-choice", connected, firstSlash, peer })
        expect(connected).toBe(!firstMissing)
      }
      if (firstSlash) await slash(pane, "Opus", "Model", file + "-first-menu")
      else await chooseModel(pane, "Opus")
      await checkpoint("picked-offline", prior, true)
      await expect(model).toContainText("Opus")
      expect(agent.chosen("model")).toEqual([])
      flag("check-model")
      if (failed) flag(refusal ? "deny-opus" : "ignore-opus")
      if (notification) {
        await held("offer")
        flag("release-offer")
      } else {
        flag("return-mode")
        await resume()
      }
      await held("opus")
      expect(agent.chosen("model")).toEqual(["opus"])
      expect(events()).toContainEqual(["write", peer, "model", "opus", "sonnet", "high"])
      await checkpoint("before-model", prior)
      flag("release-opus")
      if (!refusal) await held("opus-reply")
      async function confirmPermission() {
        await expect.poll(phase).toBe("idle")
        await expect(picker).toHaveText(unconfirmed)
        flag("wait-mode")
        await pick("Manual")
        await held("mode")
        await sendHeld.click()
        await checkpoint("pending-permission", prior)
        await release("mode")
        if (notification && !failed) await sendHeld.click()
        await checkpoint("permission-answered", prior, true)
      }
      if (notification && !failed) await confirmPermission()
      if (refusal) await expect.poll(events).toContainEqual(["refusal", "opus", "sonnet"])
      else await release("model", "opus-reply")
      if (scenario.endsWith("-mismatch")) expect(events()).toContainEqual(["mismatch", peer, "opus", "sonnet"])
      if (!notification || failed) await confirmPermission()
      await expect(picker).toHaveText("Mode: Manual")
      const drafts = ["Waiting"]
      if (failed) {
        await expect(model).toContainText("Sonnet")
        await send(pane, "New")
        drafts.push("New")
        await expect(queued).toHaveText(drafts)
        await sendHeld.click()
        await checkpoint("model-not-applied", prior, true)
        flag("second-pick")
        flag("wait-model")
        if (x1 || firstSlash) await slash(pane, "Opus", "Model")
        else await chooseModel(pane, "Opus")
        await held("model")
        await sendHeld.click()
        await checkpoint(x1 || firstSlash ? "slash-applying" : "picker-applying", prior, true)
        await release("model")
      }
      await expect.poll(events).toContainEqual(["model-applied", peer, "opus", "opus"])
      await expect(model).toContainText("Opus")
      await checkpoint("ready", prior, true)
      await send(pane, "Fresh")
      await expect.poll(phase).toBe("idle")
      await expect(queued).toHaveText(drafts)
      await checkpoint("before-resend", [...prior, "Fresh"])
      await sendHeld.click()
      await expect(queued).toHaveCount(0)
      await expect.poll(phase).toBe("idle")
      await checkpoint("resent", [...prior, "Fresh", ...drafts], true)
      expect(agent.chosen("model")).toEqual(failed ? ["opus", "opus"] : ["opus"])
      expect(receipts()).toEqual([["1", "auto", "sonnet", prior[0]],
        ...["Fresh", ...drafts].map(body => [peer, "default", "opus", body])])
      expect(deliveries()).toEqual([["1", "auto", "sonnet", "high", prior[0]],
        ...["Fresh", ...drafts].map(body => [peer, "default", "opus", "high", body])])
    }
    async function checkRecoveryEffort(prior: string[]) {
      const invalid = scenario.endsWith("-invalid")
      const blocked = invalid && !savedHigh
      const effortPending = scenario.startsWith("y1-effort-")
      const peer = ordinary ? "1" : "3"
      const permission = ordinary ? "auto" : "default"
      const immediate = invalid || (ordinary && scenario.endsWith("-reset")) ? "low" : "high"
      const expected = [["1", "auto", "sonnet", savedHigh ? "high" : "low", prior[0]]]
      const bodies = () => expected.map(row => row[4])
      if (ordinary) {
        await expect.poll(phase).toBe("idle")
        await send(pane, prior[0])
        await expect(replies).toHaveText("Done.")
        await expect.poll(phase).toBe("idle")
      } else {
        await held("offer")
        await model.click()
        const dialog = page.getByRole("dialog", { name: "Choose AI model" })
        if (!savedHigh) await dialog.locator('[data-effort="high"]').click()
        await dialog.locator('[data-model-id="other"]').click()
        await expect(model).toContainText("High")
        await checkpoint("waiting-high", prior, true)
        expect(agent.chosen("model")).toEqual([])
        flag(savedHigh ? "deny-other" : effortPending ? "hold-high" : "hold-other")
        flag("release-offer")
        if (savedHigh) {
          await expect(pane.locator(".ai-chat__notice", { hasText: "Model refused" })).toBeVisible()
          expect(events()).toContainEqual(["refusal", "other", "sonnet"])
        } else await held(effortPending ? "high" : "other")
        await expect.poll(phase).toBe("idle")
        await expect(picker).toHaveText(unconfirmed)
      }
      expect(deliveries()).toEqual(expected)
      await slash(pane, "Opus", "Model", file + "-menu")
      if (!ordinary) {
        if (!savedHigh) {
          expect(agent.chosen("model")).toEqual(["other"])
          flag(effortPending ? "release-high" : "release-other")
        }
        await held("reselection")
        await sendHeld.click()
        await checkpoint("model-applied", prior, true)
        await release("model", "reselection")
        if (blocked) {
          await expect(pane.locator(".ai-chat__notice", { hasText: "The selected effort is unavailable" })).toBeVisible()
        } else if (!invalid) {
          await expect.poll(() => events().some(([kind, id, , , selected, level]) =>
            kind === "report" && id === peer && selected === "opus" && level === "high")).toBe(true)
        }
        await checkpoint("before-permission", prior, true)
        await pick("Manual")
        await expect(picker).toHaveText("Mode: Manual")
      }
      await held("reopen")
      await expect(model).toContainText(immediate === "high" ? "Opus · High" : "Opus · Low")
      await checkpoint("before-fresh", prior, true)
      await send(pane, "Fresh")
      await expect.poll(phase).toBe("idle")
      if (!blocked) expected.push([peer, permission, "opus", immediate, "Fresh"])
      if (!ordinary) {
        await expect(queued).toHaveText(blocked ? ["Waiting", "Fresh"] : ["Waiting"])
        await checkpoint("before-resend", bodies(), true)
        await sendHeld.click()
        if (!blocked) {
          await expect(queued).toHaveCount(0)
          await expect.poll(phase).toBe("idle")
          expected.push([peer, permission, "opus", immediate, "Waiting"])
        }
      }
      await checkpoint("before-reconnect", bodies(), true)
      expect(deliveries()).toEqual(expected)
      flag("return-mode")
      flag("release-reopen")
      await expect.poll(phase).toBe("interrupted")
      await resume()
      await expect.poll(phase).toBe("idle")
      await checkpoint("reconnected", bodies(), true)
      await send(pane, "Review again")
      if (blocked) {
        await expect(queued).toHaveCount(3)
        await sendHeld.click()
      } else {
        await expect.poll(phase).toBe("idle")
        expected.push([ordinary ? "2" : "4", permission, "opus", invalid ? "low" : "high", "Review again"])
      }
      await checkpoint("result", bodies(), true)
      expect(deliveries()).toEqual(expected)
    }
    async function checkEffortModel(prior: string[]) {
      const missing = scenario === "x2-missing"
      const refusal = scenario === "x2-refusal"
      const failedWrite = refusal || scenario === "x2-mismatch"
      const both = scenario === "x2-both"
      const drafts = ["Waiting"]
      await model.click()
      const dialog = page.getByRole("dialog", { name: "Choose AI model" })
      await expect(dialog.locator('[data-effort="low"]')).toHaveAttribute("aria-pressed", "true")
      await dialog.locator('[data-effort="high"]').click()
      await dialog.getByRole("button", { name: "Apply", exact: true }).click()
      const pending = await page.evaluate(() => {
        const view = (window.app.workspace.getLeavesOfType("taskchute-ai-chat")[0] as { view?: unknown } | undefined)?.view as
          { conversation?: { pendingSettings?: { model?: string; thought_level?: string } } }
        return [view.conversation?.pendingSettings?.model, view.conversation?.pendingSettings?.thought_level]
      })
      snapshots.push({ stage: "effort-only", saved: "opus", pending })
      expect(pending).toEqual(["opus", "high"])
      await checkpoint("offline-high", prior, true)
      expect(agent.chosen("model")).toEqual([])
      if (both) flag("prefer-exact")
      if (missing || failedWrite) flag("restore-sonnet")
      if (missing) flag("omit-model")
      if (failedWrite) {
        flag("check-model")
        flag(refusal ? "deny-opus" : "ignore-opus")
      }
      flag("return-mode")
      await resume()
      if (failedWrite) {
        await held("opus")
        await checkpoint("model-required", prior)
        flag("release-opus")
        if (refusal) await expect.poll(events).toContainEqual(["refusal", effortModel, "sonnet"])
        else {
          await held("opus-reply")
          expect(events()).toContainEqual(["mismatch", "4", effortModel, "sonnet"])
          await release("model", "opus-reply")
        }
      }
      await expect.poll(phase).toBe("idle")
      await expect(picker).toHaveText(unconfirmed)
      if (missing) expect(events()).toContainEqual(["missing", "model"])
      if (both) expect(events()).toContainEqual(["offered", "4", "opus[1m]", "opus[1m]", "opus", "sonnet"])
      expect(agent.chosen("model")).toEqual(failedWrite ? [effortModel, effortModel] : both ? ["opus"] : [])
      expect(agent.chosen("effort")).toEqual(missing || failedWrite ? [] : ["high"])
      await checkpoint("before-manual", prior, true)
      await pick("Manual")
      await expect(picker).toHaveText("Mode: Manual")
      await checkpoint("manual", prior, true)
      if (failedWrite || missing) {
        await send(pane, "New")
        drafts.push("New")
        await expect(queued).toHaveText(drafts)
        await sendHeld.click()
        await checkpoint("still-held", prior, true)
        await chooseModel(pane, "Opus")
        await expect.poll(events).toContainEqual(["model-applied", "4", effortModel, effortModel])
      }
      await checkpoint("ready", prior, true)
      await send(pane, "Fresh")
      await expect.poll(phase).toBe("idle")
      await checkpoint("before-resend", [...prior, "Fresh"])
      await sendHeld.click()
      await expect(queued).toHaveCount(0)
      await expect.poll(phase).toBe("idle")
      await checkpoint("resent", [...prior, "Fresh", ...drafts], true)
      expect(receipts()).toEqual([["1", "auto", effortModel, prior[0]],
        ...["Fresh", ...drafts].map(body => ["4", "default", effortModel, body])])
    }
    async function checkConnectionChange() {
      const original = vLogin ? "Draft it." : "Check the outline"
      const prior = [original]
      const drafts = vLogin ? [original, "Waiting"] : ["Waiting"]
      const warning = pane.locator(".ai-chat__notice", { hasText: "Delivery unconfirmed. Check the history before resending." })
      const bypass = scenario.endsWith("-bypass")
      const applied = scenario.endsWith("-applied")
      const choice = bypass ? "bypassPermissions" : "acceptEdits"
      if (!task) {
        await expect.poll(phase).toBe("idle")
        if (!vLogin) flag(v3 ? "cut-idle" : "cut-turn")
        await send(pane, original)
      }
      if (vLogin) await expect.poll(phase).toBe("choosing")
      else await held(v3 ? "idle" : "turn")
      await checkpoint("initial", prior)
      expect(events()).toContainEqual(["prompt", "auto", original])
      const before = agent.chosen("mode")
      flag("load-auto")
      const onlyModel = scenario === "x3-model-only"
      async function holdModelReport() {
        flag("wait-model")
        await chooseModel(pane, "Opus")
        await held("model")
        expect(events()).toContainEqual(["model-applied", "1", "opus", "opus"])
        await checkpoint("model-pending", prior)
      }
      if (x3 && scenario !== "x3-edits-report") await holdModelReport()
      if (v3) {
        flag("release-idle")
        await expect.poll(phase).toBe("interrupted")
        flag("retry")
        flag("no-mode")
        await pick("Accept edits")
        await send(pane, "Waiting")
        for (let n = 1; n <= (firstMissing ? 1 : 2); n++) {
          if (n === 2 && (scenario === "v3-notify" || scenario.includes("-notify-") || y1)) flag("offer-mode")
          await resume()
          await expect.poll(() => events().filter(([kind]) => kind === "missing").length).toBe(n)
          await expect.poll(phase).toBe("interrupted")
          const card = pane.locator(".is-interrupted")
          await expect(card.locator(".ai-chat__card-cause")).toHaveText(unconfirmed)
          await expect(card.getByRole("button", { name: "Continue" })).toBeVisible()
          await checkpoint("missing-" + n, prior, true)
          expect(agent.chosen("mode")).toEqual(before)
        }
        if (y1) return checkRecoveryEffort(prior)
        if (w3) return checkPendingModel(prior)
        if (x2) return checkEffortModel(prior)
        await send(pane, "New")
        drafts.push("New")
        await expect(queued).toHaveText(drafts)
        if (scenario === "v3-persist") return checkpoint("still-missing", prior, true)
        if (scenario === "v3-notify") {
          await held("offer")
          flag("release-offer")
        } else {
          flag("return-mode")
          await resume()
        }
      } else {
        flag("explicit")
        if (v2) {
          flag("wait-initialize")
          flag(applied ? "choice-applied" : "choice-refused")
          await login()
          await held("initialize")
        }
        if (scenario.endsWith("-notify")) flag("notify-choice")
        if (!onlyModel) await pick(bypass ? "Bypass permissions" : "Accept edits")
        if (v2) flag("release-initialize")
        if (!onlyModel) await held("choice")
        if (!onlyModel && !scenario.endsWith("-apply") && !scenario.endsWith("-later") && scenario !== "v2-refused") {
          flag("release-choice")
          await held("choice-reply")
          expect(events()).toContainEqual(["applied", choice, choice])
          if (scenario === "x3-edits-report") await holdModelReport()
          if (x3) await release("mode", "choice-reply")
          if (scenario.endsWith("-notify")) expect(events()).toContainEqual(["notification", "config_option_update"])
        } else expect(events().filter(([kind, value]) => kind === "applied" && value === choice)).toEqual([])
        if (w2) {
          const plan = scenario.startsWith("w2-plan-")
          await expect(picker).toHaveText(onlyModel ? "Mode: Auto" : "Mode: Accept edits")
          flag(plan ? "refuse-plan" : "refuse-bypassPermissions")
          await pick(plan ? "Plan" : "Bypass permissions")
          await held("refusal")
        }
        if (!onlyModel) {
          await send(pane, "Waiting")
          await expect(queued).toContainText(["Waiting"])
        }
        if (w2) {
          await release("refusal")
          await expect(pane.locator(".ai-chat__notice", { hasText: "Mode refused" })).toBeVisible()
          if (scenario.endsWith("-later")) {
            flag("release-choice")
            await held("choice-reply")
          }
          expect(events().filter(([type, , , key]) => type === "response" && key === "mode")).toHaveLength(before.length + Number(x3 && !onlyModel))
          if (x3) expect(events().filter(([type, , , key]) => type === "response" && key === "model")).toEqual([])
        }
        await checkpoint("pending", prior, true)
        if (v2) flag(applied ? "release-choice-reply" : "release-choice")
        else if (vLogin) await login()
        else flag("release-turn")
        if (v2 || !vLogin) {
          await expect.poll(phase).toBe("interrupted")
          if (!vLogin) flag("resumed")
          if (x3) flag("release-model")
          await checkpoint("interrupted", prior, true)
          await resume()
        }
      }
      await expect.poll(phase).toBe("idle")
      if (x3) {
        expect(agent.chosen("model")).toEqual(["opus", "opus"])
        expect(events()).toContainEqual(["model-applied", "2", "opus", "opus"])
        if (onlyModel) {
          await checkpoint("model-only-resumed", [...prior, "Continue"], true)
          expect(agent.chosen("mode")).toEqual([...before, "bypassPermissions"])
          expect(receipts()).toEqual([["1", "auto", "sonnet", original], ["2", "auto", "opus", "Continue"]])
          return
        }
      }
      await expect(picker).toHaveText(unconfirmed)
      if (v2) await expect(warning).toHaveCount(1)
      if (v1) {
        await send(pane, "New")
        drafts.push("New")
      }
      await expect(queued).toHaveText(drafts)
      await sendHeld.click()
      await checkpoint("unconfirmed", prior, true)
      const writes = v3 ? before : [...before, choice]
      if (w2) writes.push(scenario.startsWith("w2-plan-") ? "plan" : "bypassPermissions")
      expect(agent.chosen("mode")).toEqual(writes)
      flag("wait-mode")
      await pick("Manual")
      await held("mode")
      await sendHeld.click()
      await checkpoint("before-confirmation", prior)
      await release("mode")
      await expect(picker).toHaveText("Mode: Manual")
      await checkpoint("confirmed", prior, true)
      expect(agent.chosen("mode")).toEqual([...writes, "default"])
      if (v2) {
        // Lose the next turn before any replayable history, independently of the sign-in reply.
        flag("cut-empty")
        await send(pane, "A")
        await held("turn")
        await send(pane, "B")
        await expect(queued).toContainText(["B"])
        flag("release-turn")
        await expect.poll(phase).toBe("interrupted")
        await resume()
        await expect.poll(phase).toBe("idle")
        await expect(warning).toHaveCount(1)
        prior.push("A", "Continue", "B")
        await checkpoint("later-continue", prior, true)
      }
      await send(pane, "Fresh")
      await expect.poll(phase).toBe("idle")
      prior.push("Fresh")
      await checkpoint("before-resend", prior)
      await expect(queued).toHaveText(drafts)
      await sendHeld.click()
      await expect(queued).toHaveCount(0)
      await expect.poll(phase).toBe("idle")
      const all = [...prior, ...drafts]
      await checkpoint("resent", all, true)
      if (w2) expect(receipts()).toEqual([["1", "auto", "sonnet", original],
        ...all.slice(1).map(body => ["2", "default", x3 ? "opus" : "sonnet", body])])
      expect(events().filter(([kind]) => kind === "prompt").slice(1))
        .toEqual(all.slice(1).map(text => ["prompt", "default", text]))
      if (vLogin) {
        expect(events().filter(([kind, , , text]) => kind === "completed" && text === original))
          .toEqual([["completed", "end_turn", "default", original]])
        await expect(pane.locator(".ai-chat__user-text").filter({ hasText: /^Draft it\.$/ })).toHaveCount(1)
        const recorded = await page.evaluate(id => {
          const plugin = window.app.plugins.plugins[id] as { aiTaskManager: {
            getRuns(): { events: { kind: string; text?: string }[] }[]
          } }
          return plugin.aiTaskManager.getRuns().flatMap(run => run.events)
            .filter(event => event.kind === "user-text" && event.text === "Draft it.").length
        }, PLUGIN_ID)
        snapshots.push({ stage: "original", recorded, displayed: 1, attempts: all.filter(body => body === original).length, completed: 1 })
        expect(recorded).toBe(1)
      }
    }
    async function checkOverlappingWrites() {
      const initial = recovering ? ["Check the outline"] : []
      const check = scenario.includes("-check-")
      const third = scenario.includes("-third-")
      if (recovering) {
        await expect.poll(phase).toBe("idle")
        await chooseModel(pane, "Sonnet")
        await expect.poll(events).toContainEqual(["response", "session/set_config_option", "auto", "model", "auto"])
        flag("cut-turn")
        await send(pane, initial[0])
        await held("turn")
        flag("release-turn")
        await expect.poll(phase).toBe("interrupted")
        flag("resumed")
        flag("overlap")
        flag("load-auto")
        await resume()
      } else if (rejectedPlan) {
        await expect.poll(phase).toBe("idle")
        await pick("Manual")
        await expect.poll(events).toContainEqual(["response", "session/set_config_option", "default", "mode", "default"])
        await expect(picker).toHaveText("Mode: Manual")
        flag("live")
        flag("refuse-plan")
        await pick("Bypass permissions")
      }
      await held("apply-old")
      await expect(picker).toHaveText(overlap ? "Mode: Auto" : "Mode: Bypass permissions")
      await pick("Manual")
      await held("apply-new")
      await expect(picker).toHaveText("Mode: Manual")
      if (overlap || check) await send(pane, "Waiting")
      await checkpoint("pending", initial, true)
      const oldFirst = scenario.endsWith("-model") || scenario.endsWith("-bypass")
      for (const gate of oldFirst ? ["old", "new"] : ["new", "old"]) {
        flag("release-apply-" + gate)
        await held(gate)
      }
      const applied = events().filter(([type]) => type === "applied").map(row => row[2])
      const other = overlap ? "auto" : "bypassPermissions"
      expect(applied).toEqual(oldFirst ? [other, "default"] : ["default", other])
      const finishWrites = async () => {
        await release("mode", "new")
        await checkpoint("old-pending", initial)
        await release(overlap ? "model" : "mode", "old")
      }
      if (!third) await finishWrites()
      if (overlap || check) await held("recheck")
      await checkpoint("before-resolution", initial)
      if (t3) {
        const exit = scenario.endsWith("-exit")
        const expired = scenario.endsWith("-auth")
        flag(exit ? "drop-recheck" : expired ? "auth-recheck" : "deny-recheck")
        flag("release-recheck")
        if (exit || expired) await expect.poll(phase).toBe(exit ? "interrupted" : "choosing")
        else await expect(picker).toHaveText("Mode: Unconfirmed — select again")
        const pending = task ? ["Draft it.", "Waiting"] : ["Waiting"]
        await checkpoint("failed-recheck", initial, true)
        flag("retry")
        if (exit) await resume()
        else if (expired) await login()
        else await pick("Manual")
        await expect.poll(phase).toBe("idle")
        await expect(picker).toHaveText("Mode: Manual")
        await expect(queued).toHaveText(pending)
        await checkpoint("recovered", initial, true)
        await send(pane, "Fresh")
        await expect.poll(() => agent.messages()).toEqual([...initial, "Fresh"])
        await expect.poll(phase).toBe("idle")
        await expect(queued).toHaveText(pending)
        await checkpoint("before-explicit-resend", [...initial, "Fresh"])
        await sendHeld.click()
        await expect(queued).toHaveCount(0)
        await expect.poll(phase).toBe("idle")
        await checkpoint("resent", [...initial, "Fresh", ...pending], true)
        expect(events().filter(([t]) => t === "prompt").slice(initial.length))
          .toEqual(["Fresh", ...pending].map(body => ["prompt", "default", body]))
        expect(agent.chosen("mode").slice(initial.length).every(value => value === "default")).toBe(true)
        return
      }
      if (rejectedPlan) {
        if (!check) expect(events().some(([t, name]) => t === "holding" && name === "recheck")).toBe(false)
        await pick("Plan")
        await held("refusal")
        if (!check) await send(pane, "Waiting")
        flag("deny-recheck")
        if (scenario.includes("-check-first-")) await release("refusal", "recheck")
        await release("refusal")
        await sendHeld.click()
        await checkpoint("plan-refused", [])
        if (scenario.includes("-check-last-")) await release("refusal", "recheck")
        if (third) await finishWrites()
      } else if (scenario.endsWith("-refused")) {
        flag("deny-recheck")
        await release("refusal", "recheck")
      } else {
        flag("release-recheck")
        await held("verified")
        await checkpoint("confirmation-pending", initial)
        await release("mode", "verified")
        const first = task ? ["Draft it."] : recovering ? ["Continue"] : []
        await expect.poll(() => agent.messages()).toEqual([...initial, ...first, "Waiting"])
        await expect.poll(phase).toBe("idle")
        await send(pane, "Fresh")
        await expect.poll(() => agent.messages()).toEqual([...initial, ...first, "Waiting", "Fresh"])
        await expect.poll(phase).toBe("idle")
        await expect(picker).toHaveText("Mode: Manual")
        expect(events().filter(([t]) => t === "prompt").slice(initial.length))
          .toEqual([...first, "Waiting", "Fresh"].map(body => ["prompt", "default", body]))
        expect(agent.chosen("mode")).toEqual([...initial.map(() => "auto"), "default", "default"])
        await checkpoint("confirmed", [...initial, ...first, "Waiting", "Fresh"], true)
        return
      }
      await expect(picker).toHaveText("Mode: Unconfirmed — select again")
      await send(pane, "Fresh")
      await expect(queued).toHaveText(["Waiting", "Fresh"])
      await sendHeld.click()
      await checkpoint("unconfirmed", initial, true)
      flag("retry")
      await pick("Manual")
      await expect(picker).toHaveText("Mode: Manual")
      await checkpoint("reselected", initial)
      await send(pane, "New")
      await expect.poll(() => agent.messages()).toEqual([...initial, "New"])
      await expect.poll(phase).toBe("idle")
      await expect(queued).toHaveText(["Waiting", "Fresh"])
      await sendHeld.click()
      await expect(queued).toHaveCount(0)
      await expect.poll(phase).toBe("idle")
      expect(events().filter(([t]) => t === "prompt").slice(initial.length))
        .toEqual(["New", "Waiting", "Fresh"].map(body => ["prompt", "default", body]))
      expect(agent.chosen("mode").filter(value => value === "bypassPermissions")).toHaveLength(rejectedPlan ? 1 : 0)
      await checkpoint("resent", [...initial, "New", "Waiting", "Fresh"], true)
    }
    async function watchPicker() {
      return picker.evaluateHandle(original => {
        const rows: unknown[] = []
        const current = () => Array.from(document.querySelectorAll(".mod-right-split .ai-chat__picker"))
          .find(el => el.textContent?.startsWith("Mode: "))
        let last = current()
        let label = last?.textContent
        const note = (event: string, target?: string) => rows.push({
          event, at: Date.now(), target, label: current()?.textContent, original: current() === original,
        })
        note("start")
        const listener = (e: Event) => {
          if (!e.isTrusted || !(e.target instanceof Element)) return
          const el = e.target.closest(".ai-chat__picker, .menu-item")
          if (el) note(e.type, el.querySelector(".menu-item-title")?.textContent ?? el.textContent ?? "")
        }
        const observer = new MutationObserver(() => {
          const now = current()
          if (last !== now || label !== now?.textContent) note("render")
          last = now
          label = now?.textContent
        })
        observer.observe(document.body, { childList: true, subtree: true, characterData: true })
        document.addEventListener("pointerdown", listener, true)
        document.addEventListener("click", listener, true)
        return () => {
          observer.disconnect()
          document.removeEventListener("pointerdown", listener, true)
          document.removeEventListener("click", listener, true)
          return rows
        }
      })
    }
    async function checkPendingMenu() {
      const working = scenario === "u1-working"
      const plan = scenario === "u1-plan"
      const removed = scenario === "u1-removed"
      const load = scenario === "u1-load" || removed
      const bypass = scenario === "u1-bypass"
      const prior = ["Check the outline"]
      await expect.poll(phase).toBe("idle")
      if (plan) {
        await pick("Manual")
        await expect(picker).toHaveText("Mode: Manual")
        flag("refuse-bypassPermissions")
        await pick("Bypass permissions")
        await held("refusal")
        await expect(picker).toHaveText("Mode: Bypass permissions")
        prior.length = 0
      } else {
        flag(working ? "cut-turn" : "cut-idle")
        await send(pane, prior[0])
        await held(working ? "turn" : "idle")
        if (!working) await expect.poll(phase).toBe("idle")
        if (load) {
          flag("release-idle")
          await expect.poll(phase).toBe("interrupted")
          flag("retry")
          flag("load-auto")
          flag("wait-load")
          if (removed) flag("remove-plan")
          await resume()
          await held("load")
        }
      }
      const choice = plan || removed ? "Plan" : bypass ? "Bypass permissions" : "Manual"
      const log = await watchPicker()
      await picker.click()
      const option = page.locator(".menu .menu-item-title").filter({ hasText: choice })
      await expect(option).toBeVisible()
      const item = await option.elementHandle()
      await mark("menu open")
      if (plan) {
        await release("refusal")
        await expect(picker).toHaveText("Mode: Manual")
      } else if (load) {
        flag("release-load")
        await expect.poll(phase).toBe("idle")
      } else {
        flag("release-" + (working ? "turn" : "idle"))
        await expect.poll(phase).toBe("interrupted")
      }
      await checkpoint("before-click", prior, true)
      const retained = await item.isVisible() && await item.evaluate(el => el.isConnected)
      snapshots.push({ stage: "original menu", retained })
      if (!retained) {
        test.skip(true, "Original menu closed before selection")
        return
      }
      await item.click()
      snapshots.push({ stage: "menu selection", rows: await log.evaluate(stop => stop()) })
      const label = removed || bypass ? "Auto" : plan ? "Plan" : "Manual"
      await expect(picker).toHaveText("Mode: " + label)
      await checkpoint("after-click", prior, true)
      if (!plan && !load) {
        flag("retry")
        flag("load-auto")
        await send(pane, "Waiting")
        await checkpoint("offline", prior)
        await resume()
      }
      const sent = [...(working ? ["Continue"] : []), ...(!plan && !load ? ["Waiting"] : [])]
      await expect.poll(() => agent.messages()).toEqual([...prior, ...sent])
      await expect.poll(phase).toBe("idle")
      await send(pane, "Fresh")
      await expect.poll(() => agent.messages()).toEqual([...prior, ...sent, "Fresh"])
      await expect.poll(phase).toBe("idle")
      const mode = removed || bypass ? "auto" : plan ? "plan" : "default"
      expect(events().filter(([kind]) => kind === "prompt").slice(prior.length))
        .toEqual([...sent, "Fresh"].map(body => ["prompt", mode, body]))
      if (removed || bypass) expect(agent.chosen("mode")).toEqual(["auto"])
      await checkpoint("final", [...prior, ...sent, "Fresh"], true)
    }
    async function checkOpeningChoice() {
      const reason = scenario.slice(3)
      const card = reason === "card" || reason === "latest"
      const signIn = card || reason === "before"
      const removed = reason === "removed"
      const prior = ["Check the outline"]
      await expect.poll(phase).toBe("idle")
      if (reason === "card") {
        await pick("Manual")
        await expect.poll(() => agent.chosen("mode")).toEqual(["auto", "default"])
        await expect(picker).toHaveText("Mode: Manual")
      }
      flag("cut-idle")
      await send(pane, prior[0])
      await held("idle")
      await expect.poll(phase).toBe("idle")
      flag("release-idle")
      await expect.poll(phase).toBe("interrupted")
      const start = agent.chosen("mode").length
      const writes = () => agent.chosen("mode").slice(start)
      flag("retry")
      flag("explicit")
      flag("load-auto")
      if (signIn || reason === "auth") flag("mock-login")
      if (reason === "auth") flag("expire-later")
      if (removed) flag("remove-edits")
      else if (!signIn) flag("choice-" + reason)
      if (reason !== "card") {
        await pick("Accept edits")
        await expect(picker).toHaveText("Mode: Accept edits")
      }
      await send(pane, "Waiting")
      await expect(queued).toHaveText("Waiting")
      await resume()
      if (signIn) {
        await expect.poll(phase).toBe("choosing")
        if (card) await pick("Bypass permissions")
        await checkpoint("before-login", prior, true)
        expect(writes()).toEqual([])
        expect(events().filter(([t, name]) => t === "request" && name === "session/load")).toEqual([])
        await login()
      }
      const value = card ? "bypassPermissions" : "acceptEdits"
      if (!removed) {
        await held("choice")
        await checkpoint("before-apply", prior)
        expect(writes()).toEqual([value])
        flag("release-choice")
        if (signIn || reason === "applied") {
          await held("choice-reply")
          await checkpoint("applied", prior, true)
          flag("release-choice-reply")
        }
      }
      if (signIn) {
        await expect.poll(() => agent.messages()).toEqual([...prior, "Waiting"])
        await expect.poll(phase).toBe("idle")
        await send(pane, "Fresh")
        await expect.poll(phase).toBe("idle")
        await checkpoint("confirmed", [...prior, "Waiting", "Fresh"], true)
        expect(writes()).toEqual([value])
        expect(events().filter(([t]) => t === "prompt").slice(1))
          .toEqual([["prompt", value, "Waiting"], ["prompt", value, "Fresh"]])
        return
      }
      await expect(picker).toHaveText("Mode: Unconfirmed — select again")
      await checkpoint("unconfirmed", prior, true)
      if (reason === "auth") await login()
      else if (!removed) await resume()
      await expect.poll(phase).toBe("idle")
      await expect(picker).toHaveText("Mode: Unconfirmed — select again")
      await sendHeld.click()
      await send(pane, "New")
      await expect(queued).toHaveText(["Waiting", "New"])
      await checkpoint("blocked", prior, true)
      const attempted = removed ? [] : [value]
      expect(writes()).toEqual(attempted)
      await pick("Manual")
      await expect(picker).toHaveText("Mode: Manual")
      await checkpoint("reselected", prior)
      await send(pane, "Fresh")
      await expect.poll(() => agent.messages()).toEqual([...prior, "Fresh"])
      await expect.poll(phase).toBe("idle")
      await expect(queued).toHaveText(["Waiting", "New"])
      await sendHeld.click()
      await expect(queued).toHaveCount(0)
      await expect.poll(phase).toBe("idle")
      expect(writes()).toEqual([...attempted, "default"])
      expect(events().filter(([t]) => t === "prompt").slice(1))
        .toEqual(["Fresh", "Waiting", "New"].map(text => ["prompt", "default", text]))
      await checkpoint("resent", [...prior, "Fresh", "Waiting", "New"], true)
    }
    async function checkEffort() {
      const restoring = scenario.includes("restore")
      const exit = scenario.endsWith("exit")
      const initial = restoring ? ["Check the outline"] : []
      if (restoring) {
        await expect.poll(phase).toBe("idle")
        await chooseModel(pane, "Sonnet")
        await expect.poll(events).toContainEqual(["response", "session/set_config_option", "auto", "model", "auto"])
        flag("cut-turn")
        await send(pane, initial[0])
        await held("turn")
        flag("release-turn")
        await expect.poll(phase).toBe("interrupted")
        flag("resumed")
        flag("load-auto")
        flag("effort-check")
        flag("wait-model")
        await resume()
      }
      await held("model")
      await expect(picker).toHaveText("Mode: Auto")
      await pick("Manual")
      await expect.poll(events).toContainEqual(["response", "session/set_config_option", "default", "mode", "default"])
      await slash(pane, "Low", "Effort")
      await held("effort")
      await send(pane, "Waiting")
      await expect(queued).toHaveText("Waiting")
      await release("model")
      await checkpoint("effort-only", initial, true)
      const outstanding = events().filter(([t, name]) => name === "session/set_config_option" && t === "request").map(e => e[2])
      for (const [type, name, , key] of events()) {
        if (type === "response" && name === "session/set_config_option") {
          expect(outstanding).toContain(key)
          outstanding.splice(outstanding.indexOf(key), 1)
        }
      }
      expect(outstanding).toEqual(["effort"])
      expect(await phase()).toBe("opening")
      if (exit) flag("effort-exit")
      flag("release-effort")
      if (exit) {
        await expect.poll(phase).toBe("interrupted")
        await checkpoint("interrupted", initial, true)
        flag("retry")
        await resume()
      } else {
        await expect.poll(events).toContainEqual(["refusal", "effort", "default"])
      }
      const first = task ? ["Draft it."] : restoring ? ["Continue"] : []
      const sent = exit ? first : [...first, "Waiting"]
      await expect.poll(() => agent.messages()).toEqual([...initial, ...sent])
      await expect.poll(phase).toBe("idle")
      await expect(picker).toHaveText("Mode: Manual")
      await send(pane, "Fresh")
      await expect.poll(() => agent.messages()).toEqual([...initial, ...sent, "Fresh"])
      await expect.poll(phase).toBe("idle")
      if (exit) {
        await expect(queued).toHaveText("Waiting")
        await checkpoint("held", [...initial, ...sent, "Fresh"], true)
        await sendHeld.click()
        await expect(queued).toHaveCount(0)
        await expect.poll(phase).toBe("idle")
      }
      const expected = [...sent, "Fresh", ...(exit ? ["Waiting"] : [])]
      await checkpoint("final", [...initial, ...expected], true)
      expect(events().filter(([t]) => t === "prompt").slice(initial.length))
        .toEqual(expected.map(body => ["prompt", "default", body]))
    }
    async function checkOldMenu() {
      await expect.poll(phase).toBe("idle")
      flag("advance-plan")
      await send(pane, "Check the outline")
      await held("advance")
      await expect.poll(phase).toBe("idle")
      const log = await watchPicker()
      await picker.click()
      const option = page.locator(".menu .menu-item-title").filter({ hasText: "Bypass permissions" })
      await expect(option).toBeVisible()
      flag("release-advance")
      await expect(picker).toHaveText("Mode: Plan")
      await option.click()
      snapshots.push({ stage: "old menu", rows: await log.evaluate(stop => stop()) })
      await send(pane, "Fresh")
      await expect.poll(phase).toBe("idle")
      await checkpoint("after-old-menu", ["Check the outline", "Fresh"], true)
      expect(agent.chosen("mode")).toEqual(["auto"])
      expect(events().filter(([kind]) => kind === "prompt").at(-1)).toEqual(["prompt", "plan", "Fresh"])
    }
    async function quickSelection() {
      await expect(picker).toHaveText("Mode: Manual")
      const log = await watchPicker()
      const title = page.locator(".menu .menu-item-title")
      const manual = title.filter({ hasText: /^Manual$/ })
      const bypass = title.filter({ hasText: /^Bypass permissions$/ })
      await picker.click()
      await expect(bypass).toBeVisible()
      const point = async (loc: Locator) => {
        const box = (await loc.boundingBox())!
        return [box.x + Math.min(20, box.width / 2), box.y + box.height / 2] as const
      }
      const button = await point(picker)
      const option = await point(manual)
      const first = await point(bypass)
      try {
        // Use real pointer input. Record the observed targets and redraw instead of assuming timing.
        await page.mouse.click(...first)
        if (scenario === "early-painted") await expect(picker).toHaveText("Mode: Bypass permissions")
        await page.mouse.click(...button)
        if (scenario.startsWith("early-fast")) await page.mouse.click(...option)
        else {
          await expect(picker).toHaveText("Mode: Bypass permissions")
          await manual.click()
        }
        await held("apply-old")
        await held("apply-new")
        await expect(picker).toHaveText("Mode: Manual")
        await checkpoint("selection", [], true)
      } finally {
        snapshots.push({ stage: "pointer", rows: await log.evaluate(stop => stop()) })
      }
    }
    async function checkLiveWrites() {
      const prior = "Check the outline"
      const resend = pane.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" })
      const none = async (stage: string) => {
        await page.waitForTimeout(250)
        await mark(stage)
        expect(agent.messages()).toEqual([])
      }
      await expect.poll(phase).toBe("idle")
      await pick("Manual")
      await expect.poll(events).toContainEqual(["response", "session/set_config_option", "default", "mode", "default"])
      flag("refuse-sonnet")
      await chooseModel(pane, "Sonnet")
      await held("refusal")
      await send(pane, prior)
      await expect(queued).toHaveText(prior)
      await release("refusal")
      await expect(pane.locator(".ai-chat__queued-label")).toHaveText("Not sent")
      flag("live")
      if (early) await quickSelection()
      else {
        await pick("Bypass permissions")
        await held("apply-old")
        await expect(picker).toHaveText("Mode: Bypass permissions")
        await pick("Manual")
        await held("apply-new")
      }
      await expect(picker).toHaveText("Mode: Manual")
      if (early) {
        const input = pane.locator("textarea")
        await input.fill("Waiting")
        await expect(input).toHaveValue("Waiting")
        await pane.locator(".ai-chat__send").click()
        await expect(input).toHaveValue("")
        await checkpoint("sent-while-pending", [], true)
      } else await send(pane, "Waiting")
      await expect(queued).toHaveText([prior, "Waiting"])
      await resend.click()
      await none("both pending")
      for (const gate of scenario.endsWith("-bypass") ? ["old", "new"] : ["new", "old"]) {
        flag("release-apply-" + gate)
        await held(gate)
      }
      await release("mode", "new")
      await resend.click()
      await send(pane, "Fresh")
      await expect(queued).toHaveText([prior, "Waiting", "Fresh"])
      await none("older write pending")
      await release("mode", "old")
      await held("recheck")
      await resend.click()
      await none("before verification")
      expect(agent.chosen("mode")).toEqual(["auto", "default", "bypassPermissions", "default", "default"])
      const refused = scenario.endsWith("-refuse")
      const drop = scenario.endsWith("-drop")
      const plan = scenario.endsWith("-plan")
      if (refused) flag("deny-recheck")
      if (drop) flag("drop-recheck")
      flag("release-recheck")
      if (refused || drop) {
        if (drop) {
          await expect.poll(phase).toBe("interrupted")
          flag("retry")
          await resume()
          await expect.poll(phase).toBe("idle")
        } else {
          await expect(picker).toHaveText("Mode: Unconfirmed — select again")
          await send(pane, "New")
          await resend.click()
        }
        await none("held after failed verification")
        await pane.screenshot({ path: file + "-held.png" })
        if (refused) await pick("Manual")
        await expect(picker).toHaveText("Mode: Manual")
        await none("confirmed but still held")
        await resend.click()
      } else {
        await held("verified")
        if (plan) {
          await pick("Plan")
          await expect.poll(events).toContainEqual(["response", "session/set_config_option", "plan", "mode", "plan"])
        }
        await none("verification reply pending")
        await release("mode", "verified")
        await expect.poll(() => agent.messages()).toEqual(["Waiting", "Fresh"])
        await expect.poll(phase).toBe("idle")
        await expect(queued).toHaveText([prior])
        await mark("before explicit resend")
        await resend.click()
      }
      const expected = refused ? [prior, "Waiting", "Fresh", "New"] : drop ? [prior, "Waiting", "Fresh"] : ["Waiting", "Fresh", prior]
      await expect.poll(() => agent.messages()).toEqual(expected)
      await expect.poll(phase).toBe("idle")
      await expect(queued).toHaveCount(0)
      expect(events().filter(([kind]) => kind === "prompt")).toEqual(expected.map(body => ["prompt", plan ? "plan" : "default", body]))
      expect(agent.chosen("mode").filter(x => x === "bypassPermissions")).toHaveLength(1)
      if (early) await checkpoint("after-resend", expected, true)
    }
    async function checkRestore() {
      await expect.poll(phase).toBe("idle")
      flag("cut-turn")
      await send(pane, "Check the outline")
      await held("turn")
      flag("release-turn")
      await expect.poll(phase).toBe("interrupted")
      flag("first-send")
      flag("resumed")
      await resume()
      await held("auto")
      await pick("Manual")
      await page.waitForTimeout(300)
      await mark("older restore pending")
      expect(agent.chosen("mode")).toEqual(["auto", "auto"])
      expect(agent.messages()).toEqual(["Check the outline"])
      flag("release-auto")
      await held("apply")
      expect(agent.chosen("mode")).toEqual(["auto", "auto", "default"])
      expect(agent.messages()).toEqual(["Check the outline"])
      flag("release-apply")
      await held("default")
      await mark("restore confirmation pending")
      expect(agent.messages()).toEqual(["Check the outline"])
      flag("release-default")
      await expect(replies.last()).toHaveText("Done.")
      await expect(picker).toHaveText("Mode: Manual")
      await send(pane, "Fresh")
      await expect.poll(() => agent.messages()).toEqual(["Check the outline", "Continue", "Fresh"])
      expect(events().filter(([kind]) => kind === "prompt").slice(1)).toEqual([["prompt", "default", "Continue"], ["prompt", "default", "Fresh"]])
    }
    async function checkSteer() {
      await expect.poll(phase).toBe("idle")
      await send(pane, "Check the outline")
      await expect(replies).toHaveText("Working.")
      await send(pane, "Waiting")
      const now = pane.locator(".ai-chat__queued-send")
      await expect(now).toBeVisible()
      flag("wait-mode")
      await pick("Manual")
      await held("mode")
      await expect(now).toHaveCount(0)
      await mark("steering locked")
      expect(agent.received().filter(x => x.method === "_session/steering")).toHaveLength(0)
      await release("mode")
      await now.click()
      await expect(replies.last()).toHaveText("Done.")
      await expect(queued).toHaveCount(0)
      expect(events().filter(([kind]) => kind === "steered")).toEqual([["steered", "default", "injected"]])
      expect(agent.messages()).toEqual(["Check the outline"])
    }
    async function makeUnconfirmed() {
      await pick("Manual")
      await expect.poll(events).toContainEqual(["response", "session/set_config_option", "default", "mode", "default"])
      await expect(picker).toHaveText("Mode: Manual")
      flag("conflict")
      flag("notify")
      flag("bypass-last")
      await pick("Bypass permissions")
      await held("publish")
      flag("release-publish")
      await held("apply-bypass")
      flag("release-apply-bypass")
      await held("bypass-response")
      await release("mode", "bypass-response")
      await expect(picker).toHaveText("Mode: Unconfirmed — select again")
    }
    async function checkRetryOpening() {
      const signInAgain = scenario === "s2-login"
      await expect.poll(phase).toBe("idle")
      flag("cut-idle")
      await send(pane, "Check the outline")
      await held("idle")
      await expect.poll(phase).toBe("idle")
      await makeUnconfirmed()
      await send(pane, "Waiting")
      await expect(queued).toHaveText("Waiting")
      flag("release-idle")
      await expect.poll(phase).toBe("interrupted")
      await pick("Manual")
      flag("load-auto")
      flag("wait-mode")
      flag(signInAgain ? "mock-login" : "fail-load")
      await send(pane, "A")
      await expect(queued).toHaveText(["Waiting", "A"])
      await resume()
      if (!signInAgain) await expect.poll(events).toContainEqual(["refusal", "load", "default"])
      await expect.poll(phase).toBe(signInAgain ? "choosing" : "interrupted")
      await send(pane, "B")
      await expect(queued).toHaveText(["Waiting", "A", "B"])
      await checkpoint("retry", ["Check the outline"], true)
      flag("retry")
      if (signInAgain) await login()
      else await resume()
      await held("mode")
      await checkpoint("selecting", ["Check the outline"])
      await release("mode")
      await expect.poll(() => agent.messages()).toEqual(["Check the outline", "A", "B"])
      await expect.poll(phase).toBe("idle")
      await expect(picker).toHaveText("Mode: Manual")
      await send(pane, "Fresh")
      await expect.poll(() => agent.messages()).toEqual(["Check the outline", "A", "B", "Fresh"])
      await expect.poll(phase).toBe("idle")
      await expect(queued).toHaveText(["Waiting"])
      await checkpoint("confirmed", ["Check the outline", "A", "B", "Fresh"], true)
      await sendHeld.click()
      await expect(queued).toHaveCount(0)
      await expect.poll(phase).toBe("idle")
      expect(events().filter(([t]) => t === "prompt").slice(1))
        .toEqual(["A", "B", "Fresh", "Waiting"].map(body => ["prompt", "default", body]))
      expect(agent.chosen("mode")).toEqual(["auto", "default", "bypassPermissions", "default"])
    }
    async function checkTransfer() {
      const body = "Draft it."
      if (past) {
        const first = agent.received().find(e => e.method === "session/prompt")!.params.sessionId
        expect(first).toMatch(/^[a-f0-9-]{36}$/)
        const history = join(home!, ".claude", "projects", "e2e", String(first) + ".jsonl")
        const { cwd } = JSON.parse(readFileSync(history, "utf8").split("\n")[0]) as { cwd: string }
        writeFileSync(history, [
          { type: "user", uuid: "a", parentUuid: null, cwd, message: { role: "user", content: "Check the outline" } },
          { type: "assistant", uuid: "b", parentUuid: "a", cwd, message: { id: "m1", role: "assistant", content: [{ type: "text", text: "Known reply." }] } },
          { type: "ai-title", aiTitle: "Fake conversation" },
        ].map(row => JSON.stringify(row)).join("\n") + "\n")
      }
      const source = await page.evaluate(({ id, stop }) => {
        const manager = (window.app.plugins.plugins[id] as { aiTaskManager: {
          getRuns(): { id: string; events: { kind: string; text?: string }[] }[]
          stopRun(run: string): void
        } }).aiTaskManager
        const runs = manager.getRuns().filter(r => r.events.some(e => e.kind === "user-text" && e.text === "Draft it."))
        if (runs.length !== 1) throw new Error("Expected one signed-out sample run")
        if (stop) manager.stopRun(runs[0].id)
        return runs[0].id
      }, { id: PLUGIN_ID, stop: !blank })
      if (blank) {
        const row = taskRow(page, TASK_FOLDER + "/Draft the page.md")
        await expect.poll(() => rowState(row)).toBe("running")
        await row.locator(".play-stop-button").click()
        await expect.poll(() => rowState(row)).toBe("done")
      }
      await expect.poll(phase).toBe("ended")
      await checkpoint(blank ? "timer-stopped" : "manager-stopped", blank ? [body] : ["Check the outline", body], true)
      const offset = events().length
      if (past) {
        await pane.locator(".ai-chat__back").click()
        await page.locator(".ai-chat__row:visible").click()
        await expect(replies).toHaveText("Known reply.")
        await checkpoint("known-history", ["Check the outline", body], true)
      }
      await send(pane, "New")
      if (blank) {
        await page.waitForTimeout(1200)
        await mark("restart requested")
        await pane.screenshot({ path: file + "-restart.png" })
      }
      await expect.poll(() => agent.messages()).toEqual(blank ? [body, body, "New"] : ["Check the outline", body, "New"])
      await expect.poll(phase).toBe("idle")
      await expect(queued).toHaveText([body])
      await expect(picker).toHaveText(blank ? "Mode: Auto" : "Mode: Manual")
      await mark(blank ? "after timer stop and UI resume" : "after simulated manager stop and UI resume")
      await pane.screenshot({ path: file + "-transferred.png" })
      const displayed = pane.locator(".ai-chat__user-text").filter({ hasText: /^Draft it\.$/ })
      const recorded = () => page.evaluate(([id, source]) => {
        const manager = (window.app.plugins.plugins[id] as { aiTaskManager: {
          getRuns(): { id: string; events: { kind: string; text?: string }[] }[]
        } }).aiTaskManager
        return manager.getRuns().filter(r => r.id !== source).flatMap(r => r.events)
          .filter(e => e.kind === "user-text" && e.text === "Draft it.").length
      }, [PLUGIN_ID, source])
      const previous = { displayed: await displayed.count(), recorded: await recorded() }
      snapshots.push({ stage: "before explicit resend", ...previous })
      if (blank || past) expect(previous).toEqual({ displayed: Number(blank), recorded: Number(blank) })
      await sendHeld.click()
      await expect(queued).toHaveCount(0)
      await expect.poll(phase).toBe("idle")
      const total = blank ? 2 : 1
      await expect(displayed).toHaveCount(total)
      const after = events().slice(offset)
      const ids = agent.received().filter(e => e.method === "session/prompt").map(e => e.params.sessionId)
      if (blank) expect(new Set(ids.slice(1)).size).toBe(1)
      const counts = { displayed: await displayed.count(), recorded: await recorded(), sameSession: !!ids[0] && new Set(ids).size === 1,
        attempts: after.filter(([t, , b]) => t === "prompt" && b === body).length,
        completed: after.filter(([t, , , b]) => t === "completed" && b === body).length }
      snapshots.push({ stage: "destination counts", ...counts })
      expect(counts).toEqual({ displayed: total, recorded: total, sameSession: !blank, attempts: total, completed: total })
      const mode = blank ? "auto" : "default"
      expect(after.filter(([t]) => t === "prompt")).toEqual((blank ? [body, "New", body] : ["New", body]).map(text => ["prompt", mode, text]))
      expect(after).toContainEqual(["completed", "end_turn", mode, body])
      await pane.screenshot({ path: file + "-resent.png" })
    }
    async function checkAuthentication() {
      const body = continuing ? "Continue" : "Draft it."
      const unknown = scenario === "r3-unknown"
      const before = scenario === "r3-before"
      const users = pane.locator(".ai-chat__user-text").filter({ hasText: /^Draft it\.$|^Continue$/ })
      const count = async (stage: string, expected: number, successes: number) => {
        await mark(stage)
        const displayed = await users.count()
        const recorded = await page.evaluate(([id, text]) => {
          const plugin = window.app.plugins.plugins[id] as { aiTaskManager: {
            getRuns(): { events: { kind: string; text?: string }[] }[]
          } }
          return plugin.aiTaskManager.getRuns().flatMap(run => run.events)
            .filter(event => event.kind === "user-text" && event.text === text).length
        }, [PLUGIN_ID, body])
        const attempts = agent.messages().filter(text => text === body).length
        const completed = events().filter(([kind, , , text]) => kind === "completed" && (!transfer || text === body)).length
        snapshots.push({ stage: stage + " counts", displayed, recorded, attempts, completed })
        expect({ attempts, completed, displayed, recorded }).toEqual({
          attempts: 1 + successes, completed: successes, displayed: expected, recorded: expected,
        })
      }
      if (!task) {
        await expect.poll(phase).toBe("idle")
        if (transfer) {
          await send(pane, "Check the outline")
          await expect(replies).toHaveText("Done.")
          await expect.poll(phase).toBe("idle")
          flag("expire-prompt")
        }
        if (continuing) {
          flag("cut-turn")
          await send(pane, "Check the outline")
          await held("turn")
          flag("release-turn")
          await expect.poll(phase).toBe("interrupted")
          flag("resumed")
          flag("expire-prompt")
          await resume()
        } else await send(pane, body)
      }
      await expect.poll(phase).toBe("choosing")
      await expect(users).toHaveCount(1)
      await count("sign in required", 1, 0)
      if (!unknown) {
        await makeUnconfirmed()
        if (before) {
          await pick("Manual")
          await expect(picker).toHaveText("Mode: Manual")
        }
      }
      await login()
      await expect.poll(phase).toBe("idle")
      if (!unknown && !before) await pick("Manual")
      await expect(picker).toHaveText(unknown ? "Mode: Auto" : "Mode: Manual")
      await page.waitForTimeout(350)
      await pane.screenshot({ path: file + "-after-login.png" })
      await count("authenticated", 1, 0)
      if (continuing) {
        await expect(queued).toHaveCount(0)
        expect(agent.messages()).toEqual(["Check the outline", "Continue"])
        return
      }
      if (unknown) await expect(pane.locator(".ai-chat__notice", { hasText: "Delivery unconfirmed" })).toBeVisible()
      await expect(queued).toHaveText(body)
      await expect(pane.locator(".ai-chat__queued-label")).toHaveText("Not sent")
      if (transfer) return checkTransfer()
      await pane.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" }).click()
      await expect(replies.last()).toHaveText("Done.")
      await expect.poll(phase).toBe("idle")
      await expect(queued).toHaveCount(0)
      await count("after explicit resend", 1, 1)
      await pane.screenshot({ path: file + "-resent.png" })
      await send(pane, body)
      await expect(users).toHaveCount(2)
      await expect.poll(phase).toBe("idle")
      await count("separate identical message", 2, 2)
      expect(events().filter(([kind]) => kind === "prompt").slice(1))
        .toEqual(Array(2).fill(["prompt", unknown ? "auto" : "default", body]))
    }
    async function checkConflict() {
      const [, last, first] = scenario.split("-")
      const notification = first === "notify"
      const reconnect = first === "reconnect" || offlinePick
      const bypassLast = last === "bypass"
      const unconfirmed = "Mode: Unconfirmed — select again"
      const resend = pane.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" })
      const labels = pane.locator(".ai-chat__queued-label")
      const blocked = async (stage: string) => {
        await page.waitForTimeout(300)
        await mark(stage)
        expect(agent.messages()).toEqual([])
        expect(agent.chosen("mode").filter(value => value === "bypassPermissions")).toHaveLength(1)
      }
      await expect.poll(phase).toBe("idle")
      await pick("Manual")
      await expect.poll(events).toContainEqual(["response", "session/set_config_option", "default", "mode", "default"])
      await expect(picker).toHaveText("Mode: Manual")
      flag("conflict")
      if (bypassLast) flag("bypass-last")
      if (notification) flag("notify")
      else {
        flag("model-manual")
        flag("wait-model")
      }
      const boundary = events().length
      await pick("Bypass permissions")
      await held(notification ? "publish" : bypassLast ? "apply-bypass" : "bypass-response")
      await send(pane, "Waiting")
      await expect(queued).toHaveText("Waiting")
      if (notification) {
        flag("release-publish")
        await expect.poll(events).toContainEqual(["notification", "config_option_update"])
      } else {
        await chooseModel(pane, "Sonnet")
        await held("model")
      }
      if (bypassLast) {
        await held("apply-bypass")
        flag("release-apply-bypass")
      }
      await held("bypass-response")
      const other = notification ? "notification" : "model"
      const applied = events().slice(boundary).filter(([type]) => type === "applied")
      const bypass = ["applied", "mode", "bypassPermissions"]
      const manual = ["applied", other, "default"]
      expect(applied).toEqual(bypassLast ? [manual, bypass] : [bypass, manual])
      await blocked("overlap")
      if (first === "model") {
        await release("model")
        await blocked("model answered first")
      }
      await release("mode", "bypass-response")
      if (first === "mode" || reconnect) {
        await blocked("mode answered first")
        await release("model")
      }
      await expect(picker).toHaveText(unconfirmed)
      await expect(labels).toHaveText("Not sent")
      await resend.click()
      await send(pane, "New")
      await expect(queued).toHaveText(["Waiting", "New"])
      await expect(labels).toHaveText(["Not sent", "Not sent"])
      await blocked("resend and new")
      await pane.screenshot({ path: file + "-unconfirmed.png" })
      if (reconnect) {
        flag("refuse-default")
        flag("cut-refusal")
        await pick("Manual")
        await held("refusal")
        await release("refusal")
        await expect(pane.locator(".ai-chat__notice")).toContainText("Mode refused")
        await resend.click()
        await blocked("rejected")
        flag("retry")
        flag("release-after-refusal")
        if (offlinePick) {
          await expect.poll(phase).toBe("interrupted")
          flag("new-auto")
          flag("wait-mode")
          await pick("Manual")
          await blocked("offline selection")
        }
        await resume()
        if (!offlinePick) {
          await expect.poll(phase).toBe("idle")
          await expect(picker).toHaveText(unconfirmed)
          await resend.click()
          await blocked("reconnected")
        }
      }
      if (!offlinePick) {
        flag("wait-mode")
        await pick("Manual")
      }
      await held("mode")
      if (!offlinePick) await resend.click()
      await blocked("reselection pending")
      await release("mode")
      await expect.poll(phase).toBe("idle")
      await expect(picker).toHaveText("Mode: Manual")
      await blocked("reconfirmed")
      await send(pane, "Fresh")
      await expect(replies).toHaveText("Fresh ready.")
      await expect.poll(phase).toBe("idle")
      await expect(queued).toHaveText(["Waiting", "New"])
      expect(agent.messages()).toEqual(["Fresh"])
      await mark("before explicit resend")
      await pane.screenshot({ path: file + "-confirmed.png" })
      await resend.click()
      await expect(replies).toHaveText(["Fresh ready.", "First ready.", "Second ready."])
      await expect(queued).toHaveCount(0)
      expect(events().filter(([kind]) => kind === "prompt")).toEqual(
        ["Fresh", "Waiting", "New"].map(text => ["prompt", "default", text]))
      expect(agent.chosen("mode").filter(value => value === "bypassPermissions")).toHaveLength(1)
    }
    async function checkReadiness() {
      await expect.poll(phase).toBe("idle")
      await pick("Manual")
      await expect.poll(events).toContainEqual(["response", "session/set_config_option", "default", "mode", "default"])
      flag("cut-idle")
      flag("load-auto")
      const draft = "Check the outline"
      await send(pane, "Fresh")
      await held("idle")
      await expect.poll(phase).toBe("idle")
      const labels = pane.locator(".ai-chat__queued-label")
      if (setup) {
        flag("outdated")
        const cli = agent.cli + ".js"
        const original = readFileSync(cli, "utf8")
        writeFileSync(cli, 'if (process.argv[2] === "--version") { console.log("1.0.0"); process.exit(0) }\n' + original)
        flag("release-idle")
        await resume()
        const card = pane.locator(".is-setup")
        await expect(card).toContainText("too old")
        await pick("Bypass permissions")
        await expect(picker).toHaveText("Mode: Bypass permissions")
        await mark("setup bypass")
        await pick("Manual")
        await expect(picker).toHaveText("Mode: Manual")
        await send(pane, "A")
        await expect(queued).toHaveText("A")
        await mark("setup manual")
        await pane.screenshot({ path: file + "-manual.png" })
        writeFileSync(cli, original)
        flag("updated")
        flag("retry")
        flag("wait-mode")
        await card.getByRole("button", { name: "Check again" }).click()
      } else {
        flag("refuse-sonnet")
        await chooseModel(pane, "Sonnet")
        await held("refusal")
        await send(pane, draft)
        await expect(queued).toHaveText(draft)
        await release("refusal")
        await expect(labels).toHaveText("Not sent")
        if (lookup) {
          flag("release-idle")
          await expect.poll(phase).toBe("interrupted")
          expect(agent.cli).toBe(join(home!, ".local", "bin", "claude"))
          const starts = agent.starts().length
          chmodSync(agent.cli, 0o644)
          await send(pane, "A")
          await send(pane, "B")
          await expect(queued).toHaveText([draft, "A", "B"])
          await mark("before lookup")
          await resume()
          const card = pane.locator(".is-setup")
          await expect(card).toContainText("was not found")
          await mark("missing CLI")
          await expect(labels).toHaveText(["Not sent", "Send later", "Send later"])
          expect(agent.messages()).toEqual(["Fresh"])
          expect(agent.starts()).toHaveLength(starts)
          await pane.screenshot({ path: file + "-missing.png" })
          chmodSync(agent.cli, 0o755)
          flag("retry")
          flag("wait-mode")
          await card.getByRole("button", { name: "Check again" }).click()
        } else {
          flag("mock-login")
          flag("two-logins")
          flag("release-idle")
          await resume()
          await expect.poll(phase).toBe("choosing")
          await chooseModel(pane, "Sonnet")
          await send(pane, "A")
          await send(pane, "B")
          await expect(queued).toHaveText([draft, "A", "B"])
          await login()
          await expect(pane.locator(".ai-chat__card-problem")).toBeVisible()
          await mark("still signed out")
          await expect(labels).toHaveText(["Not sent", "Send later", "Send later"])
          expect(agent.messages()).toEqual(["Fresh"])
          flag("ready")
          flag("retry")
          flag("wait-model")
          flag("wait-mode")
          await login()
          await held("model")
          await mark("authenticated")
          expect(agent.messages()).toEqual(["Fresh"])
          await release("model")
        }
      }
      await held("mode")
      await page.waitForTimeout(300)
      await mark("permission pending")
      expect(agent.messages()).toEqual(["Fresh"])
      await release("mode")
      await expect(replies.last()).toHaveText(setup ? "First ready." : "Second ready.")
      await expect.poll(phase).toBe("idle")
      await expect(picker).toHaveText("Mode: Manual")
      expect(agent.chosen("mode")).toEqual(["auto", "default", "default"])
      if (!setup) {
        await expect(queued).toHaveText([draft])
        await expect(labels).toHaveText("Not sent")
        await mark("before explicit resend")
        await pane.screenshot({ path: file + "-held.png" })
        expect(agent.messages()).toEqual(["Fresh", "A", "B"])
        await pane.locator(".ai-chat__queue-send").getByRole("button", { name: "Send now" }).click()
        await expect(replies.last()).toHaveText("Sent.")
      }
      await expect(queued).toHaveCount(0)
      const expected = setup ? ["Fresh", "A"] : ["Fresh", "A", "B", draft]
      expect(events().filter(([kind]) => kind === "prompt")).toEqual(expected.map(text => ["prompt", "default", text]))
    }
    async function checkTurn() {
      const bypass = scenario.endsWith("-first")
      await expect.poll(phase).toBe("idle")
      flag("cut-turn")
      flag("load-auto")
      await send(pane, "Check the outline")
      await held("turn")
      if (bypass || scenario === "turn-before-reply") flag("wait-mode")
      if (scenario === "turn-before-apply") flag("first-send")
      if (scenario === "turn-refused") flag("refuse-default")
      await pick("Manual")
      await held(bypass || scenario === "turn-before-reply" ? "mode" : scenario === "turn-refused" ? "refusal" : "apply")
      await expect(picker).toHaveText("Mode: Manual")
      if (bypass) {
        flag("refuse-bypassPermissions")
        await pick("Bypass permissions")
        await held("refusal")
        await expect(picker).toHaveText("Mode: Bypass permissions")
        const start = events().length
        for (const key of scenario === "turn-success-first" ? ["mode", "refusal"] : ["refusal", "mode"]) {
          flag("release-" + key)
          await expect.poll(() => events().slice(start).some(([kind, , , id]) =>
            key === "mode" ? kind === "response" && id === key : kind === "refusal")).toBe(true)
          await mark(key)
        }
        await expect(picker).toHaveText("Mode: Manual")
      } else if (scenario === "turn-refused") {
        flag("release-refusal")
        await expect(pane.locator(".ai-chat__notice")).toContainText("Mode refused")
      }
      await mark("before cut")
      flag("release-turn")
      const interrupted = pane.locator(".is-interrupted")
      await expect(interrupted).toBeVisible()
      flag("retry")
      flag("release-mode")
      await expect(picker).toHaveText("Mode: Manual")
      await mark("after cut")
      const start = events().length
      await interrupted.getByRole("button", { name: "Continue" }).click()
      const allow = pane.locator(".ai-chat__card").getByRole("button", { name: "Allow", exact: true })
      await expect(allow).toBeVisible()
      await expect(picker).toHaveText("Mode: Manual")
      await mark("before consent")
      await pane.screenshot({ path: file + "-waiting.png" })
      expect(events().slice(start).filter(([kind, method]) => kind === "prompt" ||
        (kind === "response" && ["session/load", "session/set_config_option"].includes(method)))).toEqual([
        ["response", "session/load", "auto", "", "auto"],
        ["response", "session/set_config_option", "default", "mode", "default"],
        ["prompt", "default", "Continue"],
      ])
      expect(agent.answers()).toEqual([])
      await allow.click()
      await expect(replies).toHaveText("Review complete.")
      expect(agent.messages()).toEqual(["Check the outline", "Continue"])
    }
    await frame(page)
    await enableAiTasks(page, agent.cli)
    if (savedHigh || x2 || scenario.startsWith("s1-model-plus-") || scenario.startsWith("t3-plus-") || scenario.startsWith("u2-plus-")) await page.evaluate(({ id, modelId, effort }) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.aiTaskAgentDefaults = { claude: { modelId, effort } }
    }, { id: PLUGIN_ID, modelId: x2 ? "opus" : "sonnet", effort: savedHigh ? "high" : "automatic" })
    if (task) {
      const path = TASK_FOLDER + "/Draft the page.md"
      await createNotes(page, { [path]: ["---", "tags: [task]", 'target_date: "' + await todayKey(page) + '"',
        "ai_task: true", "ai_task_host: claude", skipTask ? 'ai_task_args: ["--dangerously-skip-permissions"]'
          : overlap || u2 ? 'ai_task_args: ["--model=sonnet", "--permission-mode", "auto"]' : 'ai_task_args: ["--permission-mode", "auto"]',
        "---", "", "## Prompt", "", "Draft it.", ""].join("\n") })
      await openTaskChute(page)
      await taskRow(page, path).locator(".play-stop-button").click()
      if (skipTask) await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "Allow on this device" }).click()
    } else {
      await page.evaluate(id => window.app.commands.executeCommandById(id), PLUGIN_ID + ":open-session-history")
      await expect(pane.locator(".ai-chat__new")).toBeVisible()
      await page.evaluate(() => (window.app.workspace as unknown as { rightSplit: { setSize(n: number): void } }).rightSplit.setSize(620))
      await pane.locator(".ai-chat__new").click()
      await page.locator(".menu .menu-item-title").filter({ hasText: "Claude" }).first().click()
    }
    try {
      if (recoverySequence) return await checkSequence()
      if (z1) return await checkPlanRecovery()
      if (!candidate) return await checkParent()
      if (ordinary) return await checkRecoveryEffort(["Check the outline"])
      if (w1) return await checkSkippedContinue()
      if (v1 || v2 || v3) return await checkConnectionChange()
      if (u1) return await checkPendingMenu()
      if (j4) return await checkOpeningChoice()
      if (u2) return await checkEffort()
      if (scenario === "guard-plan") return await checkOldMenu()
      if (rejectedPlan || overlap) return await checkOverlappingWrites()
      if (retryOpening) return await checkRetryOpening()
      if (live) return await checkLiveWrites()
      if (scenario === "r1-restore") return await checkRestore()
      if (steer) return await checkSteer()
      if (auth || transfer) return await checkAuthentication()
      if (recovery) return await checkPlan()
      if (conflict) return await checkConflict()
      if (scenario.startsWith("p2-")) return await checkOrder()
      if (setup || lookup || scenario === "p4-auth") return await checkReadiness()
      if (pair) return await checkBoth()
      if (turn) return await checkTurn()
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
        await chooseModel(pane, "Sonnet")
        await expect.poll(() => agent.chosen("model")).toEqual(["sonnet"])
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
          await chooseModel(pane, "Sonnet")
        } else await pick("Auto")
        await held(success)
        if (effort) await slash(pane, "Low", "Effort")
        else if (modelChange) await pick("Plan")
        else await slash(pane, "Manual")
        await held("refusal")
        const bothPending = events().length
        await mark("both pending")
        const notice = pane.locator(".ai-chat__notice", { hasText: "Mode refused" })
        for (const outcome of scenario.endsWith("success-first") ? [success, "refusal"] : ["refusal", success]) {
          flag("release-" + outcome)
          if (outcome === success) await expect.poll(() => events().some(([type, , , id], i) =>
            i >= bothPending && type === "response" && id === success)).toBe(true)
          else await expect(notice).toBeVisible()
          await mark(outcome)
        }
        expect(agent.chosen("mode")).toEqual(modelChange ? effort ? ["auto"] : ["auto", "plan"] : ["auto", "default", "auto", "default"])
        expect(events()).toContainEqual(["refusal", rejected, modelChange ? "default" : "auto"])
        if (modelChange) {
          await expect(model).toContainText("Sonnet")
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
        ...(restore ? [["mode", "default"]] : []),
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
      if (early || blank) {
        const input = await pane.locator("textarea").evaluateAll(fields =>
          fields.map(field => (field as HTMLTextAreaElement).value.length))
        snapshots.push({ stage: "editor", input, menus: await page.locator(".menu:visible").count() })
        await pane.screenshot({ path: file + "-end.png" })
      }
      const clock = agent.received().filter(e => e.method === "proof").map(e => e.params)
      const envelopes = agent.received().filter(e => e.method === "envelope").map(e => e.params)
      writeFileSync(file + ".json", JSON.stringify({ snapshots, events: events(), clock, envelopes }, null, 2))
    }
  })
}

if (candidate) for (const route of ["question", "cut", "opening", "auth", "setup", "cut-missing", "auth-missing", "setup-missing", "cut-unlisted", "auth-unlisted", "setup-continue"]) {
  test("Cursor " + route, async ({ obsidian: { page }, home }) => {
    const file = join(process.env.EVIDENCE!, "cursor-" + route)
    const auth = route.startsWith("auth")
    const againAfterExit = route === "setup-continue"
    const setup = route.startsWith("setup") && !againAfterExit
    const unlisted = route.endsWith("-unlisted")
    const absent = route.endsWith("-missing")
    const question = route === "question"
    const agent = writeFakeAgent(home!, {host:"cursor", turns:question ? [[{ask:"Review selection"},reply("Done.")]]
      : auth ? [[reply("Done.")]] : [[{crash:"Sample disconnect"}],[reply("Done.")]]})
    const script = agent.cli + ".js"
    const flag = (key: string) => writeFileSync(join(home!, ".fake-cursor", key), "1")
    const fake = monitorPeer(readFileSync(script, "utf8"), "cursor")
      .replace("stop:result?.stopReason,", "stop:result?.stopReason, value:params?.value, offered:config.find(x=>x.id==='model')?.options.map(x=>x.value) ?? null,")
      .replace("const waiting = new Map()", `
        const flag = key => fs.existsSync(path.join(path.dirname(CONFIG),key))
        config.length = 0
        if (flag("recover") && !flag("absent")) {
          const options = [{value:"live-1", name:"Live Ruby"}]
          if (!flag("unlisted")) options.push({value:"cr-205", name:"Live Pearl"})
          config.push({id:"model",category:"model",type:"select",name:"Model",currentValue:"live-1",options})
        }
        const waiting = new Map()`)
      .replace('if (method === "initialize") return {', `
        if (method === "initialize" && flag("fail-reopen") && !flag("recover") && !flag("injected")) {
          fs.writeFileSync(path.join(path.dirname(CONFIG),"injected"),"1",{flag:"wx"})
          record({method:"second-exit",params:{connection:process.pid}})
          process.exit(1)
        }
        if (method === "session/set_config_option" && flag("injected") && flag("recover")) {
          while (!flag("apply")) await new Promise(resolve => setTimeout(resolve,15))
        }
        if (method === "initialize" && flag("delay")) {
          record({method:"holding",params:{}})
          while(!flag("release")) await new Promise(resolve => setTimeout(resolve,15))
        }
        if (method === "initialize") return {`)
      .replace(/authMethods: \[.*\],/, 'authMethods: [{id:"mock",name:"Sample sign in"}],')
      .replace('if (method.startsWith("session/")) logPeer("response", result)', `
          if (flag("injected") && !flag("recover") && (method === "initialize" || method === "auth/status")) {
            record({method:"diagnostic",params:{connection:process.pid,id,method,state:result.state,version:result.protocolVersion}})
          }
          if (method.startsWith("session/")) logPeer("response", result)`)
      .replace("const probe =", `
        if(method === "session/prompt" && flag("auth") && !flag("recover")){
          record({method:"challenge",params:{id}})
          send({id,error:{code:-32000,message:"Authentication required"}})
          continue
        }
        const probe =`)
    writeFileSync(script, fake)
    if (auth) flag("auth")
    if (absent) flag("absent")
    if (unlisted) flag("unlisted")
    await frame(page)
    await enableAiTasks(page, writeFakeAgent(home!).cli)
    await page.evaluate(id => {
      const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { getModelCatalog(): { stored: { hosts: Record<string, unknown> } } } }
      plugin.aiTaskManager.getModelCatalog().stored.hosts.cursor = {
        models:[{id:"cr-205",label:"Saved Cedar"}], fetchedAt:Date.now(), firstSeen:{"cr-205":0}, chosen:[]
      }
      window.app.commands.executeCommandById(id + ":open-session-history")
    }, PLUGIN_ID)
    const pane = page.locator(".mod-right-split .ai-chat")
    const trigger = pane.locator(".ai-chat-model-picker__trigger")
    const history: unknown[] = []
    const peer = () => agent.received().filter(r => r.method === "proof/peer").map(r=>r.params)
    const prompts = () => peer().filter(x => x.stage === "request" && x.method === "session/prompt")
    const interrupted = pane.locator(".ai-chat__card.is-interrupted")
    const next = interrupted.getByRole("button",{name:"Continue", exact:true})
    const shown = pane.locator(".ai-chat__user-text")
    const expectedText = auth ? ["Check the outline"] : ["Check the outline","Continue"]
    const exits = () => agent.received().filter(r=>r.method==="second-exit")
    const diagnostic = () => agent.received().filter(r=>r.method==="diagnostic").map(r=>r.params)
    async function capture(stage:string) {
      history.push({stage, trigger:await trigger.allTextContents(), writes:agent.chosen("model"), answers:agent.answers(),
        controls:await pane.locator(".ai-chat__card button:enabled").allTextContents(),
        shown:await shown.allTextContents(), exits:exits(), diagnostic:diagnostic(),
        card:await interrupted.allInnerTexts(), replies:await pane.locator(".ai-chat__reply").allTextContents(),
        notices:await pane.locator(".ai-chat__notice").allTextContents(), peer:peer()})
      writeFileSync(file + ".json",JSON.stringify(history,null,2))
      await pane.screenshot({path:file + "-" + stage + ".png"})
    }
    try {
      await pane.locator(".ai-chat__new").click()
      await page.locator(".menu .menu-item-title").filter({hasText:"Cursor"}).first().click()
      await expect(pane.locator(".ai-chat__picker").filter({hasText:"Mode: Manual"})).toBeVisible()
      await send(pane,"Check the outline")
      const allow = pane.locator(".ai-chat__card").getByRole("button",{name:"Allow",exact:true})
      const login = pane.locator(".is-sign-in").getByRole("button",{name:"Sign in",exact:true})
      await expect(auth ? login : question ? allow : next).toBeVisible()
      if (auth) expect(agent.received().some(x => x.method === "challenge")).toBe(true)
      const card = pane.locator(".is-setup")
      const again = card.getByRole("button",{name:"Check again"})
      if (route === "opening") {
        flag("delay")
        flag("recover")
        await next.click()
        await expect.poll(()=>agent.received().some(x=>x.method==="holding")).toBe(true)
      } else if (setup) {
        chmodSync(agent.cli, 0o644)
        await next.click()
        await expect(card).toContainText("was not found")
        await expect(again).toBeEnabled()
      } else if (againAfterExit) {
        await expect(shown).toHaveText(["Check the outline"])
        await capture("cut")
        const firstButton = await next.elementHandle()
        flag("fail-reopen")
        await next.click()
        await expect.poll(exits).toHaveLength(1)
        await expect.poll(diagnostic).toMatchObject([{method:"initialize",version:1},{method:"auth/status",state:"authenticated"}])
        const [start, status] = diagnostic()
        expect(status.connection).toBe(start.connection)
        expect(new Set([prompts()[0].connection, exits()[0].params.connection, start.connection]).size).toBe(3)
        await expect.poll(()=>firstButton.evaluate(button=>button.isConnected)).toBe(false)
        await expect(next).toBeVisible()
        await expect(next).toBeEnabled()
        await expect(shown).toHaveText(expectedText)
      }
      await capture("before")
      await trigger.click()
      const cedar = page.locator('.ai-chat-model-picker__model[data-model-id="cr-205"]')
      await expect(cedar).toContainText("Saved Cedar")
      await page.screenshot({path:file + "-options.png"})
      await cedar.click()
      await page.waitForTimeout(300)
      await capture("chosen")
      expect(agent.chosen("model")).toEqual([])
      expect(agent.answers()).toEqual([])
      expect(prompts()).toHaveLength(1)
      if (question) {
        await expect(pane.locator(".ai-chat__notice")).toContainText("The model was not changed")
        await allow.click()
        await expect.poll(()=>agent.answers()).toEqual(["allow"])
        await expect(pane.locator(".ai-chat__reply")).toHaveText("Done.")
        expect(agent.chosen("model")).toEqual([])
        return
      }
      await expect(trigger).toContainText("Saved Cedar")
      if (againAfterExit) {
        await expect(next).toBeEnabled()
        await expect(shown).toHaveText(expectedText)
      }
      flag("recover")
      if (route === "opening") flag("release")
      else if (setup) {
        await expect(again).toBeEnabled()
        chmodSync(agent.cli, 0o755)
        await again.click()
      } else await (auth ? login : next).click()
      const original = prompts()[0]
      const reopened = () => peer().find(x => x.stage === "response" && x.connection !== original.connection &&
        (x.method === "session/load" || x.method === "session/new"))
      await expect.poll(reopened).toBeDefined()
      const session = reopened()!
      expect(session.offered).toEqual(absent ? null : unlisted ? ["live-1"] : ["live-1", "cr-205"])
      if (!auth) expect(session.session).toEqual(original.session)
      expect(original.label).toBe("Check the outline")
      expect(session.method).toBe(auth ? "session/new" : "session/load")
      if (absent) {
        expect(session.model).toBeUndefined()
        const cause = interrupted.locator(".ai-chat__card-cause")
        await expect(cause).toHaveText("Cursor did not offer a model choice. The model was not changed.")
        await expect(cause).toBeVisible()
        await expect(next).toBeVisible()
        await expect(next).toBeEnabled()
        await expect(shown).toHaveText(expectedText)
        await page.waitForTimeout(500)
        expect(peer().filter(x=>x.method==="session/set_config_option")).toEqual([])
        expect(agent.chosen("model")).toEqual([])
        expect(prompts()).toHaveLength(1)
      } else {
        expect(session.model).toBe("live-1")
        const writes = () => peer().filter(x=>x.method==="session/set_config_option" && x.stage==="request")
        if (againAfterExit) {
          await expect.poll(writes).toMatchObject([{connection:session.connection,session:session.session,value:"cr-205",model:"live-1"}])
          await capture("before-apply")
          expect(prompts()).toHaveLength(1)
          expect(peer().filter(x=>x.method==="session/set_config_option" && x.stage==="response")).toEqual([])
          flag("apply")
        }
        await expect(trigger).toContainText(unlisted ? "cr-205" : "Live Pearl")
        await expect(pane.locator(".ai-chat__reply").last()).toHaveText("Done.")
        expect(agent.chosen("model")).toEqual(["cr-205"])
        expect(prompts()).toHaveLength(2)
        const applied = peer().find(x => x.method === "session/set_config_option" && x.stage === "response")!
        expect(applied).toMatchObject({model:"cr-205", value:"cr-205", connection:session.connection, session:session.session})
        expect(peer().filter(x => x.method === "session/prompt" && x.stage === "response" && x.stop === "end_turn"))
          .toMatchObject([{connection:applied.connection, session:applied.session, id:prompts()[1].id, model:"cr-205"}])
        expect(prompts()[1]).toMatchObject({label:auth ? "Check the outline" : "Continue",model:"cr-205",session:applied.session,connection:applied.connection})
        if (againAfterExit) {
          expect(exits()).toHaveLength(1)
          expect(diagnostic()).toHaveLength(2)
          expect(applied.id).toBe(writes()[0].id)
          expect(prompts()[1].id).not.toBe(applied.id)
          expect(peer().filter(x=>x.connection===session.connection && x.method!=="session/close")
            .map(x=>[x.method,x.stage])).toEqual(["session/load","session/set_config_option","session/prompt"]
              .flatMap(method=>[[method,"request"],[method,"response"]]))
          await expect(shown).toHaveText(expectedText)
          await expect(pane.locator(".ai-chat__reply")).toHaveText(["Done."])
        }
      }
    } finally {
      await capture("end")
    }
  })
}
