import fs from "node:fs"
import path from "node:path"
import type { SessionUpdate } from "@agentclientprotocol/sdk"
import type { QuotaPool } from "@agentclientprotocol/sdk/unstable"
import { writeNodeCli } from "./aiTask"

// A stand-in for an AI's CLI and, for Claude Code, the adapter that speaks ACP
// for it, put where the plugin looks for them in the home folder of the test.
// It answers what it was told to, writes down what the plugin asked of it, and
// keeps its conversations where Claude Code does, for the list of chats.

/** What the fake does with a message, step by step. */
export type FakeStep =
  | { update: SessionUpdate }
  /** Asks to be allowed something; the turn goes on with whatever is answered. */
  | { ask: string }
  | { waitMs: number }
  /** Goes on at once when this file is there. */
  | { hold: string }
  /** Goes on at the time (ms) this file says, to the millisecond. Its last answer is sent once more when the file "again" is there. */
  | { at: string }
  /** Answers for `ms`, one word every `every` ms, by the clock: w0w w1w ... */
  | { stream: { ms: number; every: number } }
  /** Works until the turn is stopped. */
  | "until-stopped"
  /** The process ends in the middle of the turn, with `stderr` as its last words. */
  | { crash: string }
  /** Appends to a file, as an agent that writes notes does. */
  | { write: { file: string; text: string } }

export interface FakeAgentOptions {
  /** Claude Code when left out. */
  host?: "claude" | "cursor" | "antigravity"
  /** One list for each message; the last one also answers what comes after. "Done." when left out. */
  turns?: readonly (readonly FakeStep[])[]
  /** What it answers to a message that has a text in it, whichever message that is. */
  answersTo?: Readonly<Record<string, string>>
  signedIn?: boolean
  /** Answers "initialize" once this file is there. */
  holdStart?: string
  /** Answers "initialize" at the time (ms) this file says, and takes the file away. */
  startAt?: string
  /** Conversations it knows from before, by id. */
  past?: Readonly<Record<string, readonly SessionUpdate[]>>
  /** The models it offers, the first one chosen. */
  models?: readonly string[]
  /** What is left of the plan, told once a conversation is open, as Claude Code does. It cannot say so when left out. */
  quota?: readonly QuotaPool[]
  /** Takes messages in the middle of a turn, and goes on with an "until-stopped" one then. */
  steers?: boolean
  /** What `claude --version` says. */
  version?: string
}

export interface FakeAgent {
  /** The CLI, for `enableAiTasks`. */
  cli: string
  /** Every request and notification the plugin sent, of every process so far. */
  received(): { method: string; params: Record<string, unknown> }[]
  /** The text of every message, notes and pictures left out. */
  messages(): string[]
  /** The options a permission question was answered with. */
  answers(): string[]
  /** The agent's processes: where they ran, and the ids TaskChute handed them. */
  starts(): { cwd: string; taskId: string | null; runId: string | null }[]
  /** What the settings of the conversations were changed to, in order. */
  chosen(setting: "model" | "effort" | "mode"): string[]
}

export const reply = (text: string): FakeStep => ({
  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
})

/** The agent wrote a file: what it says of it, and the file itself. */
export const writes = (file: string, text: string): FakeStep[] => [
  { write: { file, text } },
  {
    update: {
      sessionUpdate: "tool_call",
      toolCallId: `write ${file}`,
      title: `Write ${file}`,
      kind: "edit",
      status: "completed",
      content: [{ type: "diff", path: file, newText: text }],
    },
  },
]

/** Runs in the agent's own process: only what Node.js has. */
const AGENT_SOURCE = String.raw`
const fs = require("node:fs")
const path = require("node:path")
const { turns, answersTo, signedIn, steers, log, sessions, projects, models, quota, holdStart, startAt } = JSON.parse(fs.readFileSync(CONFIG, "utf8"))
const record = (entry) => fs.appendFileSync(log, JSON.stringify({ time: Date.now(), ...entry }) + "\n")
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
record({
  method: "started",
  params: { pid: process.pid, cwd: fs.realpathSync(process.cwd()), taskId: process.env.TCO_TASK_ID ?? null, runId: process.env.TCO_RUN_ID ?? null },
})
if (process.argv.includes("login")) {
  setTimeout(() => process.exit(0), 300)
} else {
  const config = [
    { id: "model", category: "model", name: "Model", type: "select", currentValue: models[0], options: models.map((value) => ({ value, name: value[0].toUpperCase() + value.slice(1) })) },
    { id: "effort", category: "thought_level", name: "Effort", type: "select", currentValue: "high", options: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
    { id: "mode", category: "mode", name: "Mode", type: "select", currentValue: "default", options: [{ value: "default", name: "Manual" }, { value: "auto", name: "Auto" }, { value: "bypassPermissions", name: "Bypass permissions" }] },
  ]
  const waiting = new Map()
  let nextId = 1
  let stopTurn = null
  let isOpen = false
  let steerTurn = null
  const file = (id) => path.join(sessions, id + ".json")
  const history = (id) => (fs.existsSync(file(id)) ? JSON.parse(fs.readFileSync(file(id), "utf8")) : [])
  const update = (sessionId, body) => {
    fs.writeFileSync(file(sessionId), JSON.stringify([...history(sessionId), body]))
    send({ method: "session/update", params: { sessionId, update: body } })
  }
  const ask = (method, params) => new Promise((resolve) => {
    const id = "fake-" + nextId++
    waiting.set(id, resolve)
    send({ id, method, params })
  })
  const fileThere = (name) => new Promise((resolve) => {
    const look = setInterval(() => { if (fs.existsSync(name)) { clearInterval(look); resolve() } }, 1)
  })
  const timeIn = (name) => new Promise((resolve) => {
    const look = setInterval(() => {
      const text = fs.existsSync(name) ? fs.readFileSync(name, "utf8") : ""
      if (!text.endsWith(";")) return
      clearInterval(look)
      const time = Number(text.slice(0, -1))
      setTimeout(() => {
        while (Date.now() < time);
        resolve()
      }, Math.max(0, time - Date.now() - 25))
    }, 2)
  })
  let lastAnswer = null
  const again = path.join(path.dirname(log), "again")
  setInterval(() => {
    if (!lastAnswer || !fs.existsSync(again)) return
    fs.unlinkSync(again)
    send(lastAnswer)
  }, 50).unref()
  const turn = async (sessionId, prompt) => {
    const stopped = new Promise((resolve) => { stopTurn = () => resolve("cancelled") })
    const steered = new Promise((resolve) => { steerTurn = resolve })
    const said = history(sessionId).filter((item) => item.sessionUpdate === "user_message_chunk").length
    fs.writeFileSync(file(sessionId), JSON.stringify([
      ...history(sessionId),
      { sessionUpdate: "user_message_chunk", content: prompt.find((block) => block.type === "text") || { type: "text", text: "" } },
    ]))
    if (said === 0) {
      const line = (value) => JSON.stringify(value) + "\n"
      const content = (prompt.find((block) => block.type === "text") || { text: "" }).text
      fs.mkdirSync(projects, { recursive: true })
      fs.writeFileSync(
        path.join(projects, sessionId + ".jsonl"),
        line({ type: "user", cwd: process.cwd(), message: { role: "user", content } }) + line({ type: "ai-title", aiTitle: "Fake conversation" }),
      )
    }
    const asked = prompt.map((block) => block.text || "").join("\n")
    const known = Object.keys(answersTo).find((text) => asked.includes(text))
    const steps = known === undefined
      ? turns[Math.min(said, turns.length - 1)]
      : [{ update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answersTo[known] } } }]
    for (const step of steps) {
      if (step === "until-stopped") {
        const over = await Promise.race([stopped, steered])
        if (over) return over
        continue
      }
      if (step.update) update(sessionId, step.update)
      if (step.write) fs.appendFileSync(step.write.file, step.write.text)
      if (step.crash !== undefined) {
        process.stderr.write(step.crash)
        process.exit(1)
      }
      if (step.hold) {
        const over = await Promise.race([stopped, fileThere(step.hold)])
        if (over) return over
      }
      if (step.stream) {
        const { ms, every } = step.stream
        const began = Date.now()
        record({ method: "streaming", params: { began } })
        for (let k = 0; k * every < ms; k++) {
          const over = await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, Math.max(0, began + k * every - Date.now())))])
          if (over) return over
          send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "w" + k + "w " } } } })
        }
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, began + ms - Date.now())))
      }
      if (step.at) {
        const over = await Promise.race([stopped, timeIn(step.at)])
        if (over) return over
      }
      if (step.waitMs) {
        const over = await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, step.waitMs))])
        if (over) return over
      }
      if (step.ask) {
        const { outcome } = await Promise.race([stopped.then(() => ({ outcome: { outcome: "cancelled" } })), ask("session/request_permission", {
          sessionId,
          toolCall: { toolCallId: "ask-" + nextId, title: step.ask },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "always", name: "Always allow", kind: "allow_always" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        })])
        record({ method: "answered", params: outcome })
        if (outcome.outcome === "cancelled") return "cancelled"
      }
    }
    return "end_turn"
  }
  const commands = [{ name: "review", description: "Reviews the changes" }, { name: "compact", description: "Shortens the conversation" }]
  const answer = async ({ method, params }) => {
    if (method === "initialize" && holdStart) await fileThere(holdStart)
    if (method === "initialize" && startAt) {
      await timeIn(startAt)
      fs.unlinkSync(startAt)
    }
    if (method === "initialize") return {
      protocolVersion: 1,
      agentInfo: { name: "fake-agent", version: "0.119.0" },
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true }, sessionCapabilities: { close: {} }, auth: { status: {} }, ...(quota ? { quota: {} } : {}) },
      ...(steers ? { _meta: { steering: { supported: true } } } : {}),
      authMethods: [{ id: "claude-login", name: "Log in with Claude", type: "terminal", args: ["login"] }],
    }
    if (method === "auth/status") return { state: signedIn ? "authenticated" : "unauthenticated" }
    if (method === "quota/status") return { pools: isOpen ? quota : [] }
    if (method === "session/new" || method === "session/load") {
      isOpen = true
      const sessionId = params.sessionId || require("node:crypto").randomUUID()
      for (const item of history(sessionId)) send({ method: "session/update", params: { sessionId, update: item } })
      setTimeout(() => send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "available_commands_update", availableCommands: commands } } }), 0)
      return { sessionId, configOptions: config }
    }
    if (method === "session/set_config_option") {
      config.find((option) => option.id === params.configId).currentValue = params.value
      return { configOptions: config }
    }
    if (method === "_session/steering") {
      steerTurn()
      return { outcome: "injected" }
    }
    if (method === "session/prompt") return { stopReason: await turn(params.sessionId, params.prompt) }
    return {}
  }
  let buffer = ""
  process.stdin.on("data", (chunk) => {
    buffer += chunk
    const lines = buffer.split("\n")
    buffer = lines.pop()
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line)
      if (message.method === undefined) {
        waiting.get(message.id)?.(message.result)
        waiting.delete(message.id)
        continue
      }
      record({ method: message.method, params: message.params })
      if (message.method === "session/cancel") stopTurn?.()
      if (message.id !== undefined) void answer(message).then((result) => {
        lastAnswer = { id: message.id, result }
        send(lastAnswer)
        record({ method: "sent", params: { to: message.method, at: Date.now() } })
      })
    }
  })
  process.stdin.on("end", () => process.exit(0))
}
`

const CLI_SOURCE = String.raw`
const { signedIn, version } = JSON.parse(require("node:fs").readFileSync(CONFIG, "utf8"))
if (process.argv[2] === "--version") console.log(version)
else if (process.argv[2] === "auth") console.log(JSON.stringify({ loggedIn: signedIn }))
else if (process.argv[2] === "status") console.log(signedIn ? "Logged in" : "Not logged in")
else process.exit(signedIn ? 0 : 1)
`

const COMMANDS = { claude: "claude", cursor: "cursor-agent", antigravity: "agy" }

/** Installs the fake in `home`, over an earlier one: its next process is this one. */
export function writeFakeAgent(home: string, options: FakeAgentOptions = {}): FakeAgent {
  const host = options.host ?? "claude"
  const data = path.join(home, `.fake-${host}`)
  const sessions = path.join(data, "sessions")
  fs.mkdirSync(sessions, { recursive: true })
  const config = path.join(data, "config.json")
  const log = path.join(data, "received.jsonl")
  fs.writeFileSync(
    config,
    JSON.stringify({
      turns: options.turns ?? [[reply("Done.")]],
      answersTo: options.answersTo ?? {},
      signedIn: options.signedIn ?? true,
      steers: options.steers ?? false,
      models: options.models ?? ["opus", "sonnet"],
      quota: options.quota,
      holdStart: options.holdStart,
      startAt: options.startAt,
      version: options.version ?? "2.9.0",
      log,
      sessions,
      projects: host === "claude" ? path.join(home, ".claude", "projects", "e2e") : path.join(data, "projects"),
    }),
  )
  for (const [id, updates] of Object.entries(options.past ?? {})) fs.writeFileSync(path.join(sessions, `${id}.json`), JSON.stringify(updates))
  const withConfig = (source: string): string => `const CONFIG = ${JSON.stringify(config)}\n${source}`

  const bin = path.join(home, ".local", "bin")
  const cli = writeNodeCli(
    bin,
    COMMANDS[host],
    withConfig(host === "claude" ? CLI_SOURCE : `if (process.argv[2] === "acp") {${AGENT_SOURCE}} else {${CLI_SOURCE}}`),
  )
  if (host === "claude") {
    writeNodeCli(bin, "claude-agent-acp", withConfig(AGENT_SOURCE))
    // npm's folder under the home, where the plugin looks for the adapter on Windows.
    const dist = path.join(home, "AppData", "Roaming", "npm", "node_modules", "@agentclientprotocol", "claude-agent-acp", "dist")
    if (process.platform === "win32") {
      fs.mkdirSync(dist, { recursive: true })
      fs.writeFileSync(path.join(dist, "index.js"), withConfig(AGENT_SOURCE))
    }
  }

  const received: FakeAgent["received"] = () =>
    fs.existsSync(log)
      ? fs
          .readFileSync(log, "utf8")
          .split("\n")
          // The last line may still be being written.
          .slice(0, -1)
          .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> })
      : []
  const of = (method: string) => received().filter((entry) => entry.method === method)
  return {
    cli,
    received,
    messages: () =>
      of("session/prompt").map(({ params }) =>
        (params.prompt as { type: string; text?: string }[])
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("\n"),
      ),
    answers: () => of("answered").map(({ params }) => String(params.optionId ?? params.outcome)),
    starts: () => of("started").map(({ params }) => params as ReturnType<FakeAgent["starts"]>[number]),
    chosen: (setting) =>
      of("session/set_config_option")
        .filter(({ params }) => params.configId === setting)
        .map(({ params }) => String(params.value)),
  }
}
