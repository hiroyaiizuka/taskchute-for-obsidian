import fs from "node:fs"
import path from "node:path"
import type { SessionUpdate } from "@agentclientprotocol/sdk"
import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, skipOnWindows } from "../../helpers/aiTask"
import { type FakeAgent, writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-686: how long a past conversation takes to appear after its row is
// pressed. Nothing here fails for being slow: the numbers go to slow-open.json.
// Judged only by what is on screen, so that it also runs on a version that
// shows the conversation without starting the agent.
test.use({ isolatedHome: true })

/** Milliseconds the real adapter took, from the measurement on GitHub Actions. */
interface Waits {
  /** From the start of the process until it can be talked to. */
  boot: number
  initialize: number
  auth: number
  /** From `session/load` until what was said comes, and until the answer. */
  short: { updates: number; load: number }
  long: { updates: number; load: number }
}
const NO_WAITS: Waits = { boot: 0, initialize: 0, auth: 0, short: { updates: 0, load: 0 }, long: { updates: 0, load: 0 } }
const WAITS: Waits = { ...NO_WAITS, ...(JSON.parse(process.env.SLOW_OPEN_WAITS || "{}") as Partial<Waits>) }
const ROUNDS = Number(process.env.SLOW_OPEN_ROUNDS || 3)
const LONG_TURNS = Number(process.env.SLOW_OPEN_LONG_TURNS || 200)

interface Talk {
  id: string
  title: string
  /** In everything said in it, and in no other conversation. */
  mark: string
  turns: { ask: string; command?: string; output?: string; reply: string }[]
}

const talkId = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`
const shortTalk = (n: number): Talk => ({
  id: talkId(n),
  title: `品書きの相談 ${n}`,
  mark: `会話${n}の`,
  turns: [
    { ask: `会話${n}の1つ目です。品書きには何がありますか。`, command: "cat menu.md", output: "深煎り 480円\n浅煎り 500円\n焼き菓子 260円", reply: `会話${n}の答えです。深煎り、浅煎り、焼き菓子の3つです。` },
    { ask: `会話${n}の2つ目です。いちばん安い物はどれですか。`, reply: `会話${n}の答えです。**焼き菓子**が 260円で、いちばん安いです。` },
    { ask: `会話${n}の3つ目です。ありがとう。`, reply: `会話${n}の終わりです。どういたしまして。` },
  ],
})
const SHORT = [1, 2, 3, 4, 5].map(shortTalk)
const LONG: Talk = {
  id: talkId(9),
  title: "長い仕入れの記録",
  mark: "長い会話の",
  turns: Array.from({ length: LONG_TURNS }, (_, i) => ({
    ask: `長い会話の第${i + 1}回です。記録を見てください。`,
    command: `cat notes/log-${i % 20}.txt`,
    output: Array.from({ length: 110 }, (_line, line) => `- ${line} 深煎りを ${((line * 7 + i) % 40) + 1} 袋。担当は架空の店員${(line + i) % 9}。棚は A-${line % 20}。`).join("\n"),
    reply: `長い会話の第${i + 1}回の答えです。\n\n${Array.from({ length: 8 }, (_line, line) => `${line + 1}. 棚の ${line + 1} 段目は、**差が ${(line * i) % 5} 袋**でした。`).join("\n")}`,
  })),
}

/** What the adapter replays of it. */
const updatesOf = ({ turns }: Talk): SessionUpdate[] =>
  turns.flatMap(({ ask, command, output, reply }, i): SessionUpdate[] => [
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: ask } },
    ...(command === undefined
      ? []
      : [
          {
            sessionUpdate: "tool_call" as const,
            toolCallId: `toolu_${i}`,
            title: command,
            kind: "execute" as const,
            status: "completed" as const,
            content: [{ type: "content" as const, content: { type: "text" as const, text: output ?? "" } }],
          },
        ]),
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } },
  ])

/** The same conversation as Claude Code keeps it. */
function writeRecord(home: string, vault: string, talk: Talk, age: number): void {
  const start = Date.now() - age - talk.turns.length * 4_000
  let count = 0
  let parentUuid: string | null = null
  const line = (type: "user" | "assistant", message: unknown, more: object = {}): string => {
    const uuid = `${talk.id.slice(0, 8)}-2222-4222-8222-${String(count).padStart(12, "0")}`
    const record = {
      parentUuid,
      isSidechain: false,
      type,
      message,
      uuid,
      timestamp: new Date(start + count * 1_000).toISOString(),
      userType: "external",
      cwd: vault,
      sessionId: talk.id,
      version: "2.1.353",
      ...more,
    }
    count += 1
    parentUuid = uuid
    return JSON.stringify(record)
  }
  const says = (id: string, block: object, stop: string) =>
    line("assistant", { id, type: "message", role: "assistant", model: "claude-fake", content: [block], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } })
  const lines = talk.turns.flatMap(({ ask, command, output, reply }, i) => [
    line("user", { role: "user", content: [{ type: "text", text: ask }] }),
    ...(command === undefined
      ? []
      : [
          says(`msg_${i}_a`, { type: "tool_use", id: `toolu_${i}`, name: "Bash", input: { command } }, "tool_use"),
          line(
            "user",
            { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${i}`, content: output, is_error: false }] },
            { toolUseResult: { stdout: output, stderr: "", interrupted: false, isImage: false } },
          ),
        ]),
    says(`msg_${i}_b`, { type: "text", text: reply }, "end_turn"),
  ])
  lines.push(JSON.stringify({ type: "ai-title", aiTitle: talk.title, sessionId: talk.id }))
  const file = path.join(home, ".claude", "projects", vault.replace(/[^a-zA-Z0-9]/g, "-"), `${talk.id}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${lines.join("\n")}\n`)
  const mtime = (Date.now() - age) / 1000
  fs.utimesSync(file, mtime, mtime)
}

/** Runs in the fake agent, before its own code: holds back what it writes for as long as the real one takes. */
const HOLD_BACK = String.raw`
{
  const started = Date.now() - process.uptime() * 1000
  const asked = new Map()
  const loading = new Map()
  const write = process.stdout.write.bind(process.stdout)
  let order = Promise.resolve()
  const until = (due) => (due > Date.now() ? new Promise((resolve) => setTimeout(resolve, due - Date.now())) : undefined)
  const dueOf = (message) => {
    if (message.method === "session/update") return loading.get(message.params.sessionId)?.updates ?? 0
    const request = asked.get(message.id)
    if (message.method !== undefined || !request) return 0
    if (request.method === "initialize") return Math.max(request.at, started + WAITS.boot) + WAITS.initialize
    if (request.method === "auth/status") return request.at + WAITS.auth
    if (request.method !== "session/load") return 0
    const { load } = loading.get(request.sessionId)
    loading.delete(request.sessionId)
    return load
  }
  process.stdout.write = (text) => {
    const due = dueOf(JSON.parse(text))
    order = order.then(() => until(due)).then(() => write(text))
    return true
  }
  const on = process.stdin.on.bind(process.stdin)
  let rest = ""
  process.stdin.on = (name, listener) => on(name, name !== "data" ? listener : (chunk) => {
    const lines = (rest + chunk).split("\n")
    rest = lines.pop()
    for (const { id, method, params } of lines.filter(Boolean).map((line) => JSON.parse(line))) {
      const at = Date.now()
      const sessionId = params?.sessionId
      asked.set(id, { method, at, sessionId })
      const wait = LONG_IDS.includes(sessionId) ? WAITS.long : WAITS.short
      if (method === "session/load") loading.set(sessionId, { updates: at + wait.updates, load: at + wait.load })
    }
    listener(chunk)
  })
}
`

function slowAgent(home: string): FakeAgent {
  const agent = writeFakeAgent(home, { past: Object.fromEntries([...SHORT, LONG].map((talk) => [talk.id, updatesOf(talk)])) })
  const file = path.join(home, ".local", "bin", "claude-agent-acp.js")
  const source = fs.readFileSync(file, "utf8")
  fs.writeFileSync(file, `const WAITS = ${JSON.stringify(WAITS)}\nconst LONG_IDS = ${JSON.stringify([LONG.id])}\n${HOLD_BACK}\n${source}`)
  return agent
}

/** One press of a row, in the page's own clock. */
interface Opening {
  title: string
  clickedAt: number
  /** Since the press: until anything said in it is on screen, and until its last message is. */
  first: number | null
  last: number | null
  /** The line under the messages while nothing was there ("Starting Claude"), and since and until when it was seen. */
  working: { text: string; from: number; until: number }[]
}
type Watching = typeof window & { slowOpen: Opening[] }

/** Looks at every frame, so that a time is when the user could see it. */
async function watch(page: Page): Promise<void> {
  const talks = [...SHORT, LONG].map(({ title, mark, turns }) => ({ title, mark, end: turns[turns.length - 1].reply.split("\n")[0] }))
  await page.evaluate((known) => {
    const openings: Opening[] = []
    ;(window as Watching).slowOpen = openings
    document.addEventListener(
      "click",
      (event) => {
        const row = (event.target as Element).closest(".ai-chat__row")
        const talk = known.find(({ title }) => row?.textContent?.includes(title))
        if (talk) openings.push({ title: talk.title, clickedAt: performance.now(), first: null, last: null, working: [] })
      },
      { capture: true },
    )
    const onScreen = (el: Element): boolean => {
      const { top, bottom, height } = el.getBoundingClientRect()
      const box = el.closest(".ai-chat__messages")?.getBoundingClientRect()
      return height > 0 && bottom > (box?.top ?? 0) && top < (box?.bottom ?? window.innerHeight)
    }
    const look = (): void => {
      requestAnimationFrame(look)
      const opening = openings[openings.length - 1]
      if (!opening || opening.last !== null) return
      const talk = known.find(({ title }) => title === opening.title)
      if (!talk) return
      const since = performance.now() - opening.clickedAt
      const working = document.querySelector(".ai-chat__working")
      if (working && onScreen(working)) {
        const text = working.textContent ?? ""
        const same = opening.working.find((each) => each.text === text)
        if (same) same.until = since
        else opening.working.push({ text, from: since, until: since })
      }
      // From the end, where a conversation opens.
      const said = Array.from(document.querySelectorAll(".ai-chat__user-text, .ai-chat__reply")).reverse()
      const shown = said.find((el) => el.textContent?.includes(talk.mark) && onScreen(el))
      if (!shown) return
      opening.first ??= since
      if (shown.textContent?.includes(talk.end)) opening.last = since
    }
    requestAnimationFrame(look)
  }, talks)
}

const openings = (page: Page): Promise<Opening[]> => page.evaluate(() => (window as Watching).slowOpen)

async function press(page: Page, talk: Talk): Promise<void> {
  const back = page.locator(".ai-chat__back")
  if (await back.isVisible()) await back.click()
  await page.locator(".ai-chat__row[data-session]:visible", { hasText: talk.title }).click()
}

/** Waits for the end of the conversation pressed last, and checks that it is all there and nothing else is. */
async function appeared(page: Page, talk: Talk): Promise<Opening> {
  await page.waitForFunction(() => (window as Watching).slowOpen.at(-1)?.last != null, undefined, { timeout: 60_000 })
  await expect(page.locator(".ai-chat__reply").last()).toContainText(talk.turns[talk.turns.length - 1].reply.split("\n")[0])
  const others = [...SHORT, LONG].filter(({ id }) => id !== talk.id).map(({ mark }) => mark)
  const strangers = await page.evaluate(
    (marks) => Array.from(document.querySelectorAll(".ai-chat__user-text, .ai-chat__reply")).filter((el) => marks.some((mark) => el.textContent?.includes(mark))).length,
    others,
  )
  expect(strangers, "messages of another conversation").toBe(0)
  const opening = (await openings(page)).at(-1)
  expect(opening?.title).toBe(talk.title)
  return opening as Opening
}

async function ready(page: Page, home: string): Promise<FakeAgent> {
  const vault = await page.evaluate(() => (window.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath())
  const talks = [...SHORT, LONG]
  talks.forEach((talk, i) => writeRecord(home, vault, talk, (i + 1) * 3_600_000))
  const agent = slowAgent(home)
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  await page.evaluate((id) => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-session-history`)
  await expect(page.locator(".ai-chat__row[data-session]")).toHaveCount(talks.length)
  await watch(page)
  return agent
}

async function save(testInfo: TestInfo, name: string, result: object): Promise<void> {
  const file = testInfo.outputPath(`${name}.json`)
  fs.writeFileSync(file, JSON.stringify({ waits: WAITS, ...result }, null, 1))
  await testInfo.attach(name, { path: file, contentType: "application/json" })
}

const spread = (values: (number | null)[]): string => {
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b)
  const middle = (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2
  return `${Math.round(middle)} (${Math.round(sorted[0])}-${Math.round(sorted[sorted.length - 1])}) ms, n=${sorted.length}`
}

test.describe("opening a past conversation", () => {
  test.beforeEach(() => skipOnWindows("The fake agent is slowed down in the launcher of macOS and Linux."))

  test("a short and a long one, in turns", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(600_000)
    const { page } = obsidian
    const agent = await ready(page, home!)
    const results: { size: string; round: number; opening: Opening; agents: number }[] = []
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const talk of [SHORT[round % SHORT.length], LONG]) {
        const before = agent.starts().length
        await press(page, talk)
        const opening = await appeared(page, talk)
        results.push({ size: talk === LONG ? "long" : "short", round, opening, agents: agent.starts().length - before })
      }
    }
    await save(testInfo, "slow-open", { results })
    for (const size of ["short", "long"]) {
      const of = results.filter((each) => each.size === size)
      const seen = [...new Set(of.flatMap(({ opening }) => opening.working.map(({ text }) => text)))]
      console.log(
        `slow-open ${size}: first ${spread(of.map(({ opening }) => opening.first))}; last ${spread(of.map(({ opening }) => opening.last))}; ` +
          `agents started ${of.map(({ agents }) => agents).join(",")}; working line ${JSON.stringify(seen)}`,
      )
    }
  })

  for (const { name, gapMs } of [
    { name: "each once the one before is there", gapMs: null },
    { name: "one press every 300 ms", gapMs: 300 },
  ]) {
    test(`five in a row, ${name}`, async ({ obsidian, home }, testInfo) => {
      test.setTimeout(600_000)
      const { page } = obsidian
      const agent = await ready(page, home!)
      const results: { round: number; openings: Opening[]; total: number; agents: number }[] = []
      for (let round = 0; round < ROUNDS; round += 1) {
        const before = { agents: agent.starts().length, openings: (await openings(page)).length }
        for (const [i, talk] of SHORT.entries()) {
          const pressedAt = Date.now()
          await press(page, talk)
          if (gapMs === null) await appeared(page, talk)
          else if (i < SHORT.length - 1) await page.waitForTimeout(Math.max(0, pressedAt + gapMs - Date.now()))
        }
        await appeared(page, SHORT[SHORT.length - 1])
        const all = (await openings(page)).slice(before.openings)
        const total = all[all.length - 1].clickedAt + (all[all.length - 1].last ?? 0) - all[0].clickedAt
        results.push({ round, openings: all, total, agents: agent.starts().length - before.agents })
        // A conversation that is still open is not opened again.
        await press(page, LONG)
        await appeared(page, LONG)
      }
      await save(testInfo, gapMs === null ? "slow-open-five" : "slow-open-five-fast", { gapMs, results })
      console.log(
        `slow-open five (${name}): fifth there after ${spread(results.map(({ total }) => total))}; ` +
          `since the last press ${spread(results.map((each) => each.openings[each.openings.length - 1].last))}; ` +
          `one ${spread(results.flatMap((each) => each.openings.map(({ last }) => last)))}; agents started ${results.map(({ agents }) => agents).join(",")}`,
      )
    })
  }

  // The pictures for a GIF, named after the milliseconds since the first one. Not timed: taking them slows the page down.
  test("pictures of it", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(600_000)
    const { page } = obsidian
    await ready(page, home!)
    const dir = testInfo.outputPath("frames")
    fs.mkdirSync(dir, { recursive: true })
    const startedAt = Date.now()
    let filming = true
    const film = (async () => {
      while (filming) {
        const at = String(Date.now() - startedAt).padStart(6, "0")
        fs.writeFileSync(path.join(dir, `${at}.jpg`), await page.screenshot({ type: "jpeg", quality: 80 }))
      }
    })()
    try {
      await page.waitForTimeout(800)
      for (const talk of [SHORT[0], LONG, ...SHORT.slice(1, 4)]) {
        await press(page, talk)
        await appeared(page, talk)
        await page.waitForTimeout(800)
      }
    } finally {
      filming = false
      await film
    }
    expect(fs.readdirSync(dir).length).toBeGreaterThan(5)
  })
})
