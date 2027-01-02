import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, activateProLicense, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { type FakeAgentOptions, reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { installAndReload, releasedMainJs } from "../../helpers/pluginUpdate"
import { pluginArtifactsDir } from "../../obsidian/paths"

// LEV-851: updating from a beta that already ran the AI's chats.
//
// Updated in an open window, the new version took over the running AiTaskManager
// of 3.2.0-beta.18, so its fixes did nothing until Obsidian was opened again. The
// manager's number went up for that: the old one is let go, and the window reloads
// once. This test has a chat on the released beta.18 bundle, puts this build in its
// place, and looks at the chat and at the permission check afterwards.

const OLD_RELEASE = "3.2.0-beta.18"
const OLD_MANAGER = 13
const THIS_MANAGER = 14

const QUESTION = "How are things?"
const ANSWER = "Two lessons are left."
const DRAFT = "Half written before the update"
const NEXT = "Look at the prices"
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

/** Opens a chat from the Bot's column, where it is among the open ones or in the history. */
async function openChat(page: Page, title: string): Promise<void> {
  await openTaskChute(page)
  await page.locator('.taskchute-view-root [data-screen="bots"]').click()
  const view = botView(page)
  await view.locator(".bot-view__row[data-bot]", { hasText: "Course site" }).locator(".bot-view__open").click()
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

test.describe("Update from a release with AI chats while Obsidian is open", () => {
  test("the window reloads once, the chat is still there, and a message waits when its AI does not start in Auto", async ({ obsidian, home }, testInfo) => {
    test.setTimeout(180_000)
    const { page, vaultDir } = obsidian
    const turns = [[reply(ANSWER)]]
    const agent = writeFakeAgent(home!, { readable: true, turns })

    await installAndReload(page, vaultDir, await releasedMainJs(OLD_RELEASE))
    await enableAiTasks(page, agent.cli)
    expect(await managerNumber(page)).toBe(OLD_MANAGER)
    await makeBot(page)
    await stopSchedule(page)
    await page.setViewportSize({ width: 1920, height: 900 })
    await newChat(page)
    await input(page).fill(QUESTION)
    await input(page).press("Enter")
    await expect(chat(page).locator(".ai-chat__reply")).toHaveText(ANSWER, { timeout: 20_000 })
    await expect(chat(page).locator(".ai-chat__working")).toHaveCount(0)
    await input(page).fill(DRAFT)
    expect(agent.messages()).toHaveLength(1)

    let reloads = 0
    page.on("domcontentloaded", () => {
      reloads += 1
    })
    await installAndReload(page, vaultDir, path.join(pluginArtifactsDir(), "main.js"))
    // The settings are saved, but the stubbed license went with the old version. With
    // the license back, this build finds the old manager and reloads the window, which
    // may cut this call off. Wait for the reload either way.
    await activateProLicense(page).catch(() => undefined)
    await expect.poll(() => reloads, { timeout: 30_000 }).toBe(1)
    await page.waitForFunction(
      (id) => Boolean(window.app?.workspace?.layoutReady && window.app.plugins?.plugins?.[id]),
      PLUGIN_ID,
      { timeout: 30_000 },
    )
    await enableAiTasks(page, agent.cli)
    expect(await managerNumber(page)).toBe(THIS_MANAGER)

    await openChat(page, QUESTION)
    await expect(chat(page).locator(".ai-chat__reply")).toHaveText(ANSWER, { timeout: 20_000 })
    // Only noted: whether the text is kept is not what this test decides.
    const inInput = (await input(page).count()) === 1 && (await input(page).inputValue()) === DRAFT
    const elsewhere = await page.getByText(DRAFT).filter({ visible: true }).count()
    console.log(`[update] draft kept=${inInput || elsewhere > 0} input=${inInput} elsewhere=${elsewhere}`)
    await page.screenshot({ path: testInfo.outputPath("after-update.png") })

    // Time for a second reload, or for a message that is sent by itself.
    await page.waitForTimeout(5_000)
    expect(reloads).toBe(1)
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
    expect(reloads).toBe(1)
  })
})
