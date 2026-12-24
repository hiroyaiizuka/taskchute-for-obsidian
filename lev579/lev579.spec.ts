import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { shutDownAiRuntime } from "../../obsidian/broker"

// Ctrl+C in a terminal, and a terminal that is opened again, in a real Obsidian.
// The same steps on the code before and after the fix; what is seen is written down.
// The shell is $SHELL, the version of the plugin PIECE.

const FIXED = process.env.PIECE === "fixed"
const SHELL = path.basename(process.env.SHELL ?? "")
const OUT = process.env.LEV579_OUT ?? "."

const QUESTIONS = String.raw`\x1b[c\x1b[>c\x1b[5n\x1b[6n\x1b[?6n\x1b[?12$p\x1b[4$p\x1bP$qm\x1b\\\x1b]10;?\x1b\\\x1b]11;?\x07`
/** Asks what vim and Codex ask, takes the answers as they do, and says how many there were. */
const ASK = `process.stdin.setRawMode(true)
let got = ""
process.stdin.on("data", (data) => { got += data })
process.stdout.write("${QUESTIONS}")
setTimeout(() => {
  const answers = got.match(/\\x1b\\[[?>]?[\\d;]*(?:\\$y|[cnR])|\\x1b[P\\]][^\\x1b]*\\x1b\\\\/g) ?? []
  process.stdin.setRawMode(false)
  process.stdout.write("answers=" + answers.length + ";\\n")
  process.exit(0)
}, 1500)
`

const terminalTab = (page: Page) => page.locator(".ai-chat__open-tab").first()
const screen = (page: Page) => page.locator(".ai-chat__terminal:not(.is-hidden) .xterm-rows").first().innerText()
const sentSoFar = (page: Page) => page.evaluate(() => (window as unknown as { sent579?: string[] }).sent579 ?? [])

function note(what: string, seen: unknown): void {
  fs.mkdirSync(OUT, { recursive: true })
  fs.appendFileSync(path.join(OUT, "seen.jsonl"), `${JSON.stringify({ piece: process.env.PIECE, shell: SHELL, system: process.platform, what, seen })}\n`)
}

async function openPane(page: Page): Promise<void> {
  await page.evaluate(async () => {
    interface Leaf { setViewState(state: { type: string }): Promise<void> }
    const workspace = window.app.workspace as unknown as { getLeavesOfType(type: string): Leaf[]; getRightLeaf(split: boolean): Leaf; revealLeaf(leaf: Leaf): Promise<void> }
    const leaf = workspace.getLeavesOfType("taskchute-ai-chat")[0] ?? workspace.getRightLeaf(false)
    await leaf.setViewState({ type: "taskchute-ai-chat" })
    await workspace.revealLeaf(leaf)
  })
}

async function closePane(page: Page): Promise<void> {
  await page.evaluate(() => {
    ;(window.app.workspace as unknown as { detachLeavesOfType(type: string): void }).detachLeavesOfType("taskchute-ai-chat")
  })
  await expect(page.locator(".ai-chat__terminal")).toHaveCount(0)
}

/** Writes down all that a pane sends to a shell from now on. */
async function watchInput(page: Page): Promise<void> {
  await page.evaluate((id) => {
    const manager = (window.app.plugins.plugins[id] as unknown as { aiTaskManager: { sendTerminalInput(run: string, data: string): void } }).aiTaskManager
    const send = manager.sendTerminalInput.bind(manager)
    const sent: string[] = []
    ;(window as unknown as { sent579?: string[] }).sent579 = sent
    manager.sendTerminalInput = (run, data) => {
      sent.push(data)
      send(run, data)
    }
  }, PLUGIN_ID)
}

async function start(page: Page, home: string): Promise<{ cli: string }> {
  for (const file of [".zshrc", ".zprofile", ".bashrc", ".bash_profile", ".profile"]) fs.writeFileSync(path.join(home, file), "PS1='~ $ '\n")
  // Else the compinit in /etc/zsh/zshrc of Ubuntu asks a question before the first prompt.
  fs.writeFileSync(path.join(home, ".zshenv"), "skip_global_compinit=1\n")
  fs.mkdirSync(path.join(home, ".config/fish"), { recursive: true })
  fs.writeFileSync(path.join(home, ".config/fish/config.fish"), "function fish_prompt; echo -n '~ $ '; end\nfunction fish_greeting; end\n")
  fs.writeFileSync(path.join(home, "ask.js"), ASK)
  const agent = writeFakeAgent(home)
  await enableAiTasks(page, agent.cli)
  await openTaskChute(page)
  await openPane(page)
  await page.locator(".ai-chat__new").click()
  await page.locator(".menu-item", { hasText: "New terminal" }).first().click()
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain("$")
  await page.waitForTimeout(500)
  return agent
}

/** Runs a line; the marker in it is split, so that only its output matches. */
async function run(page: Page, line: string): Promise<void> {
  await page.keyboard.type(line)
  await page.keyboard.press("Enter")
}

async function ask(page: Page, home: string): Promise<string> {
  await run(page, `'${process.execPath}' '${path.join(home, "ask.js")}'`)
  await expect.poll(() => screen(page), { timeout: 15_000 }).toMatch(/answers=\d+;/)
  return /answers=(\d+);/.exec(await screen(page))![1]
}

const isAsked = (sent: string[]): boolean => /\x1b\[\?12;\d\$y/.test(sent.join("")) && /rgb:/.test(sent.join(""))

test("a running command stops with Ctrl+C", async ({ obsidian, home }) => {
  const { page } = obsidian
  await start(page, home!)
  await run(page, "sleep 9")
  await page.waitForTimeout(1_000)
  const at = Date.now()
  await page.keyboard.press("Control+C")
  await run(page, 'echo ba""ck')
  await expect.poll(() => screen(page), { timeout: 20_000, intervals: [50] }).toContain("back")
  const ms = Date.now() - at
  note("sleep 9, Ctrl+C after 1 s: ms until the next command ran", ms)
  if (FIXED || SHELL !== "bash") expect(ms).toBeLessThan(5_000)
  else expect(ms, "the bug is there without the fix").toBeGreaterThan(5_000)
})

test("a line that is being written goes with Ctrl+C", async ({ obsidian, home }) => {
  const { page } = obsidian
  await start(page, home!)
  await page.keyboard.type('echo dro""pped')
  await page.keyboard.press("Control+C")
  await run(page, 'echo ne""xt')
  await expect.poll(() => screen(page)).toContain("next")
  expect(await screen(page)).not.toContain("dropped")
  note("a line being written, Ctrl+C", "dropped, and the next command ran")
})

test("a terminal that is opened again after vim and a program like Codex", async ({ obsidian, home }) => {
  test.setTimeout(120_000)
  const { page } = obsidian
  await start(page, home!)
  const live = await ask(page, home!)
  note("answers to a program that asks 10 things while it runs", live)
  expect(live).toBe("10")
  await run(page, "vim --clean notes.txt")
  await expect.poll(() => screen(page), { timeout: 15_000 }).toMatch(/^~/m)
  await page.waitForTimeout(700)
  await page.keyboard.type(":q\n")
  await page.waitForTimeout(700)

  await closePane(page)
  await watchInput(page)
  await openPane(page)
  await terminalTab(page).click()
  await page.waitForTimeout(1_500)
  const sent = await sentSoFar(page)
  note("sent to the shell by opening it again", sent.map((each) => JSON.stringify(each)))
  await page.screenshot({ path: path.join(OUT, `reopened-${SHELL}.png`) })
  if (FIXED) expect(sent).toEqual([])
  else expect(isAsked(sent), "the bug is there without the fix").toBe(true)

  await run(page, 'echo af""ter')
  await page.waitForTimeout(1_500)
  const runs = (await screen(page)).split("\n").some((line) => line.trim() === "after")
  note("the first command after that runs", runs)
  if (FIXED) expect(runs).toBe(true)

  if (!FIXED) return
  await run(page, "clear")
  await page.waitForTimeout(500)
  const again = await ask(page, home!)
  note("answers in a terminal that was opened again", again)
  expect(again).toBe("10")
})

test("what is typed at once in a terminal that is opened again", async ({ obsidian, home }) => {
  test.skip(!FIXED, "Without the fix the answers are in the way")
  const { page } = obsidian
  await start(page, home!)
  await ask(page, home!)
  await run(page, "for i in 1 2 3; do seq 1 3000; done".replace(/.*/, SHELL === "fish" ? "seq 1 9000" : "$&"))
  await page.waitForTimeout(1_500)
  await ask(page, home!)
  await closePane(page)
  await watchInput(page)
  await openPane(page)
  await terminalTab(page).click()
  await run(page, 'echo ty""ped_at_once')
  await expect.poll(() => screen(page)).toContain("typed_at_once")
  await page.waitForTimeout(1_000)
  const sent = (await sentSoFar(page)).join("")
  note("sent to the shell while it is drawn again and typed in", sent)
  const typed = 'echo ty""ped_at_once\r'
  expect(sent.slice(0, typed.length), "nothing comes before it or in between").toBe(typed)
  // fish 4 asks where the cursor is and for DA with each prompt, also with the one after this command.
  // The program that asked 10 things before asked for eight others too, so none of its answers are here.
  expect(sent.slice(typed.length)).toMatch(SHELL === "fish" ? /^(?:\x1b\[\d+;\d+R|\x1b\[\?1;2c)*$/ : /^$/)
})

test("a terminal after Obsidian reloads, opened at once", async ({ obsidian, home }) => {
  test.setTimeout(120_000)
  const { page } = obsidian
  const agent = await start(page, home!)
  await ask(page, home!)
  await page.waitForTimeout(1_000)
  await page.reload()
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  await enableAiTasks(page, agent.cli)
  await watchInput(page)
  await openPane(page)
  await terminalTab(page).click()
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain("answers=10;")
  await page.waitForTimeout(1_000)
  const sent = await sentSoFar(page)
  note("sent to the shell after a reload", sent.map((each) => JSON.stringify(each)))
  if (FIXED) expect(sent).toEqual([])
  else expect(isAsked(sent), "the bug is there without the fix").toBe(true)
})

test("the same terminal in two views", async ({ obsidian, home }) => {
  const { page } = obsidian
  await start(page, home!)
  await page.evaluate(async () => {
    interface Leaf { setViewState(state: { type: string; active: boolean }): Promise<void> }
    await (window.app.workspace as unknown as { getLeaf(kind: string): Leaf }).getLeaf("split").setViewState({ type: "taskchute-ai-chat", active: true })
  })
  const views = page.locator(".ai-chat:not(.is-only-chat)")
  await expect(views).toHaveCount(2)
  for (const each of await views.all()) await each.locator(".ai-chat__open-tab").first().click()
  await expect(page.locator(".ai-chat__terminal:not(.is-hidden)")).toHaveCount(2)
  await page.waitForTimeout(500)
  note("answers to a program that asks 10 things, in two views", await ask(page, home!))
})

test("what runs in a terminal ends with it", async ({ obsidian, home }) => {
  const { page } = obsidian
  const left = (mark: string): string[] =>
    execFileSync("/bin/ps", ["-axo", "args="], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\n").filter((line) => line.trim() === `sleep ${mark}`)
  await start(page, home!)
  await run(page, "sleep 98761 &")
  await run(page, "sleep 98762")
  await expect.poll(() => left("98761").length + left("98762").length).toBe(2)
  await terminalTab(page).locator(".ai-chat__open-tab-close").click()
  await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "Stop and close" }).click()
  await expect(page.locator(".ai-chat__open-tab")).toHaveCount(0, { timeout: 15_000 })
  await page.waitForTimeout(1_000)
  const afterTab = [...left("98761"), ...left("98762")]
  note("left after its tab was closed", afterTab)

  await page.locator(".ai-chat__new").click()
  await page.locator(".menu-item", { hasText: "New terminal" }).first().click()
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain("$")
  await run(page, "sleep 98763 &")
  await run(page, "sleep 98764")
  await expect.poll(() => left("98763").length + left("98764").length).toBe(2)
  await shutDownAiRuntime(page)
  await page.waitForTimeout(1_000)
  const afterQuit = [...left("98763"), ...left("98764")]
  note("left after Obsidian ended its terminals", afterQuit)
  expect([...afterTab, ...afterQuit]).toEqual([])
})
