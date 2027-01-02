import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, activateProLicense, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { type FakeAgent, type FakeAgentOptions, reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { RELEASES_WITH_CHATS, THIS_MANAGER, installAndReload, releasedMainJs } from "../../helpers/pluginUpdate"
import { pluginArtifactsDir } from "../../obsidian/paths"

// LEV-851, LEV-855: updating from a beta that already ran the AI's chats.
//
// Updated in an open window, the new version took over the running AiTaskManager
// of 3.2.0-beta.18, so its fixes did nothing until Obsidian was opened again. The
// manager's number goes up for such fixes: the old one is let go, and the window
// reloads once. Each test has a chat on the released bundle of a beta, puts this
// build in its place, and looks at what is there afterwards.

const QUESTION = "How are things?"
const ANSWER = "Two lessons are left."
const DRAFT = "Half written before the update"
const NEXT = "Look at the prices"
// Neither ends like a remark between two steps, which would be folded into the work.
const TURN_ANSWER = "The build has started"
const LATER_ANSWER = "The build is done"
const HELD = 'Not sent yet: permissions started as Manual, not Auto. To go on like this, press "Send now".'

test.use({ isolatedHome: true })

const chat = (page: Page): Locator => botView(page).locator(".ai-chat")
const input = (page: Page): Locator => chat(page).locator("textarea.ai-chat__input")

function managerNumber(page: Page): Promise<number | undefined> {
  return page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { aiTaskManager?: { runtimeApiVersion?: number } }
    return plugin.aiTaskManager?.runtimeApiVersion
  }, PLUGIN_ID)
}

/** The Bot's schedule sends nothing of its own while messages are counted. */
async function stopSchedule(page: Page): Promise<void> {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { bots: { runner: { stopHere(): Promise<void> } } }
    await plugin.bots.runner.stopHere()
  }, PLUGIN_ID)
}

async function newChat(page: Page): Promise<void> {
  await chat(page).locator(".ai-chat__new").click()
  await page.locator(".menu .menu-item-title").filter({ hasText: /^Claude$/ }).first().click()
  await expect(input(page)).toHaveValue("")
}

async function openBot(page: Page): Promise<void> {
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  await botView(page).locator(".bot-view__row[data-bot]", { hasText: "Course site" }).locator(".bot-view__open").click()
}

/** Opens a chat from the Bot's column, where it is among the open ones or in the history. */
async function openChat(page: Page, title: string): Promise<void> {
  await openBot(page)
  const view = botView(page)
  const open = view.locator(".bot-view__chat", { hasText: title })
  const isOpen = await open.waitFor({ timeout: 5_000 }).then(
    () => true,
    () => false,
  )
  if (isOpen) return open.click()
  await view.locator(".bot-view__all-chats").click()
  await view.locator(".bot-view__history-chat", { hasText: title }).click()
}

/** An AI that stays in "ask every time" when it is asked for Auto, as with a model that has none. */
function writeAgentWithoutAuto(home: string, options: FakeAgentOptions): void {
  writeFakeAgent(home, options)
  const line = "config.find((option) => option.id === params.configId).currentValue = params.value"
  const adapters = [
    path.join(home, ".local", "bin", "claude-agent-acp.js"),
    // Where the plugin finds it on Windows.
    path.join(home, "AppData", "Roaming", "npm", "node_modules", "@agentclientprotocol", "claude-agent-acp", "dist", "index.js"),
  ].filter((file) => fs.existsSync(file))
  expect(adapters).not.toEqual([])
  for (const file of adapters) {
    const source = fs.readFileSync(file, "utf8")
    expect(source).toContain(line)
    fs.writeFileSync(file, source.replace(line, `if (params.configId !== "mode") ${line}`))
  }
}

type Release = (typeof RELEASES_WITH_CHATS)[number]

/** A Bot in a window that runs the released bundle. */
async function startOn(release: Release, page: Page, vaultDir: string, agent: FakeAgent): Promise<void> {
  expect(THIS_MANAGER, `this build has the AiTaskManager number of ${release.version} or a lower one, so the window does not reload`).toBeGreaterThan(release.manager)
  await installAndReload(page, vaultDir, await releasedMainJs(release.version))
  await enableAiTasks(page, agent.cli)
  expect(await managerNumber(page)).toBe(release.manager)
  await makeBot(page)
  await stopSchedule(page)
  await page.setViewportSize({ width: 1920, height: 900 })
}

/** Puts this build in its place. Returns how often the window reloaded since. */
async function updateToThisBuild(page: Page, vaultDir: string, agent: FakeAgent): Promise<() => number> {
  let reloads = 0
  page.on("domcontentloaded", () => {
    reloads += 1
  })
  // This build finds the old manager and reloads the window, at once or when the
  // stubbed license is back, which cuts off the call it comes in. The count below
  // says whether it came.
  await installAndReload(page, vaultDir, path.join(pluginArtifactsDir(), "main.js")).catch(() => undefined)
  await activateProLicense(page).catch(() => undefined)
  await expect.poll(() => reloads, { timeout: 30_000 }).toBe(1)
  await page.waitForFunction(
    (id) => Boolean(window.app?.workspace?.layoutReady && window.app.plugins?.plugins?.[id]),
    PLUGIN_ID,
    { timeout: 30_000 },
  )
  await enableAiTasks(page, agent.cli)
  expect(await managerNumber(page)).toBe(THIS_MANAGER)
  return () => reloads
}

/** The AI goes on after its turn, as when work behind the chat ends: only its own file has it. */
function goOnInFile(home: string, text: string): void {
  const dir = path.join(home, ".claude", "projects", "e2e")
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl"))
  expect(files).toHaveLength(1)
  const file = path.join(dir, files[0])
  const rows = fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { type: string; uuid?: string; cwd?: string })
  const last = rows.filter(({ type }) => type === "assistant").pop()
  expect(last?.uuid).toBeTruthy()
  const added = [
    { type: "assistant", uuid: "later-1", parentUuid: last!.uuid, message: { role: "assistant", content: [{ type: "tool_use", id: "later", name: "Bash", input: { command: "cat build.log" } }] } },
    { type: "user", uuid: "later-2", parentUuid: "later-1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "later", content: "done" }] } },
    { type: "assistant", uuid: "later-3", parentUuid: "later-2", message: { role: "assistant", content: [{ type: "text", text }] } },
  ]
  fs.appendFileSync(file, added.map((row) => JSON.stringify({ cwd: last!.cwd, ...row }) + "\n").join(""))
}

test.describe("Update from a release with AI chats while Obsidian is open", () => {
  for (const release of RELEASES_WITH_CHATS) {
    test(`from ${release.version}: the window reloads once, the chat is still there, and a message waits when its AI does not start in Auto`, async ({ obsidian, home }, testInfo) => {
      test.setTimeout(180_000)
      const { page, vaultDir } = obsidian
      const turns = [[reply(ANSWER)]]
      const agent = writeFakeAgent(home!, { readable: true, turns })

      await startOn(release, page, vaultDir, agent)
      await newChat(page)
      await input(page).fill(QUESTION)
      await input(page).press("Enter")
      await expect(chat(page).locator(".ai-chat__reply")).toHaveText(ANSWER, { timeout: 20_000 })
      await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)
      await input(page).fill(DRAFT)
      expect(agent.messages()).toHaveLength(1)

      const reloads = await updateToThisBuild(page, vaultDir, agent)

      await openChat(page, QUESTION)
      await expect(chat(page).locator(".ai-chat__reply")).toHaveText(ANSWER, { timeout: 20_000 })
      // Only noted: whether the text is kept is not what this test decides.
      const inInput = (await input(page).count()) === 1 && (await input(page).inputValue()) === DRAFT
      const elsewhere = await page.getByText(DRAFT).filter({ visible: true }).count()
      console.log(`[update] draft kept=${inInput || elsewhere > 0} input=${inInput} elsewhere=${elsewhere}`)
      await page.screenshot({ path: testInfo.outputPath("after-update.png") })

      // Time for a second reload, or for a message that is sent by itself.
      await page.waitForTimeout(5_000)
      expect(reloads()).toBe(1)
      expect(agent.messages()).toHaveLength(1)

      // Typing already starts the AI. It is held back until the message was sent: one sent
      // after it has connected is written under the permission it is really in.
      const canStart = path.join(home!, "can-start")
      writeAgentWithoutAuto(home!, { readable: true, turns, startsWith: canStart })
      await newChat(page)
      await expect(chat(page).locator(".ai-chat-mode__trigger")).toHaveText("Auto")
      await input(page).fill(NEXT)
      await input(page).press("Enter")
      await expect(input(page)).toHaveValue("")
      fs.writeFileSync(canStart, "")
      await expect(chat(page)).toContainText(HELD, { timeout: 30_000 })
      await expect(chat(page)).toContainText(NEXT)
      await page.screenshot({ path: testInfo.outputPath("held.png") })
      await page.waitForTimeout(2_000)
      expect(agent.messages()).toHaveLength(1)
      expect(reloads()).toBe(1)
    })

    test(`from ${release.version}: what the AI said after its turn is in the Home chat, without a message to it`, async ({ obsidian, home }, testInfo) => {
      test.setTimeout(180_000)
      const { page, vaultDir } = obsidian
      const agent = writeFakeAgent(home!, { readable: true, turns: [[reply(TURN_ANSWER)]] })

      await startOn(release, page, vaultDir, agent)
      const homeTab = chat(page).locator(".ai-chat__tab.is-home")
      await homeTab.getByRole("tab").click()
      await input(page).fill(QUESTION)
      await input(page).press("Enter")
      await expect(chat(page).locator(".ai-chat__reply")).toHaveText(TURN_ANSWER, { timeout: 20_000 })
      await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)
      goOnInFile(home!, LATER_ANSWER)
      await expect(chat(page)).not.toContainText(LATER_ANSWER)
      const starts = agent.starts()
      expect(agent.messages()).toHaveLength(1)

      const reloads = await updateToThisBuild(page, vaultDir, agent)

      await openBot(page)
      await homeTab.getByRole("tab").click()
      await expect(chat(page).locator(".ai-chat__reply")).toHaveText([TURN_ANSWER, LATER_ANSWER], { timeout: 20_000 })
      await expect(chat(page).locator('[data-kind="user"]')).toHaveText([QUESTION])
      await page.screenshot({ path: testInfo.outputPath("home-after-update.png") })

      // Time for a second reload, or for an AI that starts by itself.
      await page.waitForTimeout(5_000)
      expect(reloads()).toBe(1)
      expect(agent.messages()).toHaveLength(1)
      expect(agent.starts()).toEqual(starts)
    })
  }
})
