import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"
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

// Only the throwaway CLI files created by writeFakeAgent get these two scripted responses.
function refuseSonnet(home: string) {
  const file = home + "/.local/bin/claude-agent-acp.js"
  const script = readFileSync(file, "utf8")
  const anchor = 'if (message.method === "session/cancel")'
  expect(script.split(anchor)).toHaveLength(2)
  writeFileSync(file, script.replace(anchor, `
    if (message.method === "session/set_config_option" && message.params.value === "sonnet") {
      const timer = setInterval(() => {
        if (!fs.existsSync(path.join(process.env.HOME, "reject"))) return
        clearInterval(timer)
        record({ method: "rejected", params: {} })
        send({ id: message.id, error: { code: -32602, message: "Sonnet unavailable" } })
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

async function chat(page: Page, home: string, options: { gate?: string; defaults?: boolean; refuse?: boolean; list?: boolean } = {}) {
  const claude = writeFakeAgent(home, { startsWith: options.gate, models: ["opus", "sonnet", "haiku"], turns: [[reply(answer)]] })
  const other = writeFakeAgent(home, {
    host: "antigravity", models: ["gemini-4-neon", "gemini-4-carbon"], turns: [[reply("Agenda ready.")]],
  })
  if (options.refuse) refuseSonnet(home)
  if (options.list) listModels(other.cli)
  await page.evaluate(({ id, path, defaults }) => {
    const app = window.app as typeof window.app & { saveLocalStorage(key: string, value: unknown): void }
    const plugin = app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, {
      aiTaskEnabledHosts: ["claude", "antigravity"],
      aiTaskAntigravityPath: path,
      aiTaskDefaultHost: defaults ? "antigravity" : "claude",
      aiTaskAgentDefaults: defaults ? { antigravity: { modelId: "gemini-4-carbon", effort: "medium" } } : {},
    })
    app.saveLocalStorage("taskchute-plus.ai-model-catalog", {
      version: 1, hosts: { claude: { fetchedAt: Date.now(), models: [
        { id: "sonnet", label: "Sonnet (cached)", reasoningLevels: ["low", "high"] },
        { id: "archive", label: "Archive (cached)", reasoningLevels: ["low", "high"] },
      ] } },
    })
  }, { id: PLUGIN_ID, path: other.cli, defaults: options.defaults })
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

test("other catalog refresh keeps the filter and drops an unsupported effort", async ({ obsidian: { page }, home }) => {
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
  save("other", { updated, offeredLowForNeonOnly: true, order: received(other) })
  expect(other.messages()).toEqual([message])
  expect(received(other)).toEqual(["model=gemini-4-carbon", "prompt"])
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
