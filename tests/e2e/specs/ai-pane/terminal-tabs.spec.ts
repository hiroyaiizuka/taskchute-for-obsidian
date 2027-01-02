import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { botView, makeBot } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { reloadWindow } from "../../helpers/reloadWindow"
import { createNotes } from "../../helpers/vault"

// Chats and terminals are tabs of one pane, so that a command the AI cannot run
// itself is run beside the chat that gave it.

const TASK = `${TASK_FOLDER}/Install tco.md`
const ONE_LINE = '```bash\necho "tco $((3+1)).2.0"\n```'
const TWO_LINES = "```sh\necho a_$((1+1))\necho b_$((2+2))\n```"
const NOT_A_COMMAND = "```json\n{}\n```"

const tab = (page: Page, name: string) => page.locator(".ai-chat__open-tab", { hasText: name })
const tabNames = (page: Page) => page.locator(".ai-chat__open-tab-name").allInnerTexts()
const screen = (page: Page) => page.locator(".ai-chat__terminal:not(.is-hidden) .xterm-rows").innerText()
const input = (page: Page) => page.locator(".ai-chat__input")
const putButtons = (page: Page) => page.locator(".ai-chat__to-terminal")

function writePlainPrompt(home: string): void {
  for (const file of [".zshrc", ".zprofile", ".bashrc", ".bash_profile"]) {
    fs.writeFileSync(path.join(home, file), "PS1='~ $ '\n")
  }
}

async function choose(page: Page, item: string): Promise<void> {
  await page.locator(".ai-chat__new").click()
  await page.locator(".menu-item", { hasText: item }).first().click()
}

async function startTask(page: Page, home: string, answer: string): Promise<void> {
  writePlainPrompt(home)
  await enableAiTasks(page, writeFakeAgent(home, { turns: [[reply(answer)]] }).cli)
  await createNotes(page, {
    [TASK]: ["---", "tags: [task]", `target_date: "${await todayKey(page)}"`, "ai_task: true", "ai_task_host: claude", "---", "", "## Prompt", "", "Install tco.", ""].join("\n"),
  })
  await openTaskChute(page)
  await taskRow(page, TASK).locator(".play-stop-button").click()
  await expect(page.locator(".ai-chat__reply pre").first()).toBeVisible({ timeout: 20_000 })
}

test("a command of the AI is put in a terminal, and runs once Enter is pressed", async ({ obsidian, home }) => {
  const { page } = obsidian
  await startTask(page, home!, [ONE_LINE, TWO_LINES, NOT_A_COMMAND].join("\n\n"))
  await expect(putButtons(page), "a block that is no command has no button").toHaveCount(2)
  await input(page).fill("half written")

  await putButtons(page).first().click()
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain('echo "tco')
  await page.waitForTimeout(500)
  expect(await screen(page), "it waits for Enter").not.toContain("tco 4.2.0")
  await page.keyboard.press("Enter")
  await expect.poll(() => screen(page)).toContain("tco 4.2.0")

  await tab(page, "Install tco").click()
  await expect(input(page)).toHaveValue("half written")
  await putButtons(page).nth(1).click()
  await expect.poll(() => screen(page)).toContain("echo b_")
  expect(await screen(page), "several lines wait too").not.toContain("a_2")
  await page.keyboard.press("Enter")
  await expect.poll(() => screen(page)).toContain("b_4")
  expect(await tabNames(page), "an idle terminal is used again").toEqual(["Install tco", "Terminal"])
})

test("a command of a Bot in the middle is put in a terminal of the pane on the right, and the chat stays as it is", async ({ obsidian, home }) => {
  const { page } = obsidian
  writePlainPrompt(home!)
  await enableAiTasks(page, writeFakeAgent(home!, { turns: [[reply(ONE_LINE)]] }).cli)
  await makeBot(page)
  await botView(page).locator(".ai-chat__input").click()
  const middle = botView(page).locator(".ai-chat")
  await input(page).fill("How do I see its version?")
  await input(page).press("Enter")
  await expect(putButtons(page)).toHaveCount(1, { timeout: 20_000 })
  await input(page).fill("half written")

  await putButtons(page).click()
  const right = page.locator(".mod-right-split .ai-chat")
  await expect(right.locator(".ai-chat__open-tab.is-active")).toHaveText("Terminal", { timeout: 20_000 })
  await expect(right.locator(".ai-chat__terminal")).toBeVisible()
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain('echo "tco')
  await page.waitForTimeout(500)
  expect(await screen(page), "it waits for Enter").not.toContain("tco 4.2.0")
  await page.keyboard.press("Enter")
  await expect.poll(() => screen(page), "the cursor is in the terminal").toContain("tco 4.2.0")

  await expect(middle.locator(".ai-chat__terminal")).toHaveCount(0)
  await expect(middle.locator('[data-kind="user"]')).toHaveText("How do I see its version?")
  await expect(middle.locator(".ai-chat__input")).toHaveValue("half written")
})

test("closing the tab of an AI task, or of a terminal that runs something, asks first and ends it", async ({ obsidian, home }) => {
  const { page } = obsidian
  await startTask(page, home!, ONE_LINE)

  await choose(page, "New terminal")
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain("$")
  await page.keyboard.type("sleep 300\n")
  await expect(tab(page, "sleep")).toBeVisible({ timeout: 15_000 })
  await tab(page, "Install tco").click()
  await putButtons(page).first().click()
  await expect.poll(() => tabNames(page), "a busy terminal is left alone").toHaveLength(3)

  await tab(page, "sleep").click()
  await tab(page, "sleep").locator(".ai-chat__open-tab-close").click()
  await page.locator(".taskchute-confirm-modal").getByRole("button", { name: "Stop and close" }).click()
  await expect(tab(page, "sleep"), "it has its tab and its name until it has stopped").toHaveCount(0, { timeout: 15_000 })

  await tab(page, "Terminal").click()
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain("echo")
  await page.keyboard.press("Control+C")
  await page.keyboard.type("exit\n")
  await expect.poll(() => tabNames(page), "a shell that ended takes its tab along").toEqual(["Install tco"])

  const close = async (answer: string) => {
    await tab(page, "Install tco").locator(".ai-chat__open-tab-close").click()
    await page.locator(".taskchute-confirm-modal").getByRole("button", { name: answer }).click()
  }
  await page.locator(".ai-chat__toggle-list").click()
  await expect(page.locator(".ai-chat__terminal")).toBeHidden()
  await page.locator(".ai-chat__toggle-list").click()
  expect(await rowState(taskRow(page, TASK)), "looking at the list ends nothing").toBe("running")
  await close("Cancel")
  await expect(tab(page, "Install tco")).toBeVisible()
  expect(await rowState(taskRow(page, TASK))).toBe("running")
  await close("Stop and close")
  await expect(page.locator(".ai-chat__open-tab"), "only an empty chat is left").toHaveText(["New chat"])
  await expect.poll(() => rowState(taskRow(page, TASK))).toBe("done")
  await expect.poll(() => aiRuns(page)).toEqual([])
})

test("turning AI off asks first while something runs in a terminal, and AI stays on when that is cancelled", async ({ obsidian, home }) => {
  const { page } = obsidian
  await startTask(page, home!, ONE_LINE)
  await choose(page, "New terminal")
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain("$")
  await page.keyboard.type("sleep 300\n")
  await expect(tab(page, "sleep")).toBeVisible({ timeout: 15_000 })

  let settings = page
  let enabled = page.locator(".checkbox-container")
  const openSettings = async (isFirst = false): Promise<void> => {
    // They can be a window of their own.
    const ownWindow = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null)
    await page.evaluate(([id, isFirst]) => {
      const { licenseManager } = window.app.plugins.plugins[id] as { licenseManager: { syncFromServer: () => Promise<unknown> } }
      licenseManager.syncFromServer = () => Promise.resolve({ status: "active" })
      window.app.setting.open()
      window.app.setting.openTabById(id)
      // The rows were made as the plugin loaded, before the stubbed license.
      const tab = window.app.setting.activeTab as { update?: () => void } | undefined
      if (isFirst) tab?.update?.()
    }, [PLUGIN_ID, isFirst] as const)
    settings = (await ownWindow) ?? page
    enabled = settings.locator(".setting-item", { hasText: "Enable AI tasks" }).locator(".checkbox-container")
    const pro = settings.locator(".setting-item", { hasText: "Pro settings" }).first()
    await expect(enabled.or(pro).first()).toBeVisible()
    // Opened again, they may be on the page they were left on.
    if (!(await enabled.isVisible())) await pro.click()
  }
  const openSettingsAgain = async (): Promise<void> => {
    await page.evaluate(() => window.app.setting.close())
    await expect.poll(async () => settings.isClosed() || !(await enabled.isVisible().catch(() => false))).toBe(true)
    await openSettings()
  }
  const isStopping = () => page.evaluate((id) => (window.app.plugins.plugins[id] as { aiTaskManagersPendingDisposal: Set<unknown> }).aiTaskManagersPendingDisposal.size > 0, PLUGIN_ID)
  const isAiThere = () => page.evaluate((id) => Boolean((window.app.plugins.plugins[id] as { aiTaskManager?: unknown }).aiTaskManager), PLUGIN_ID)
  await openSettings(true)
  await expect(enabled).toHaveClass(/is-enabled/)
  const question = async (): Promise<Locator> => {
    const places = [page, settings].map((each) => each.locator(".taskchute-confirm-modal"))
    await expect.poll(async () => (await Promise.all(places.map((place) => place.count()))).some(Boolean), { timeout: 10_000 }).toBe(true)
    return (await places[0].count()) > 0 ? places[0] : places[1]
  }

  await enabled.click()
  await (await question()).getByRole("button", { name: "Cancel" }).click()
  await expect(enabled, "the switch is on again").toHaveClass(/is-enabled/)
  await openSettingsAgain()
  await expect(enabled, "it is still on when the settings are opened again").toHaveClass(/is-enabled/)
  expect(await isAiThere()).toBe(true)
  await expect(tab(page, "sleep")).toBeVisible()
  await expect(tab(page, "Install tco")).toBeVisible()

  await enabled.click()
  await (await question()).getByRole("button", { name: "Stop and turn off" }).click()
  await expect(enabled).not.toHaveClass(/is-enabled/)
  await expect(page.locator(".ai-chat__open-tab")).toHaveCount(0)
  // Obsidian drops what reaches it while a window closes, here the word that the terminals ended (LEV-753).
  await expect.poll(isStopping, "the terminals have ended").toBe(false)
  await openSettingsAgain()
  await expect(enabled, "it is still off when the settings are opened again").not.toHaveClass(/is-enabled/)
  expect(await isAiThere()).toBe(false)
  await expect(page.locator(".ai-chat__open-tab")).toHaveCount(0)
})

test("a terminal goes on after Obsidian reloads", async ({ obsidian, home }) => {
  const { page } = obsidian
  writePlainPrompt(home!)
  const agent = writeFakeAgent(home!)
  const openPane = async () => {
    await enableAiTasks(page, agent.cli)
    await openTaskChute(page)
    await page.evaluate(async () => {
      interface Leaf { setViewState(state: { type: string }): Promise<void> }
      const workspace = window.app.workspace as unknown as { getLeavesOfType(type: string): Leaf[]; getRightLeaf(split: boolean): Leaf; revealLeaf(leaf: Leaf): Promise<void> }
      const leaf = workspace.getLeavesOfType("taskchute-ai-chat")[0] ?? workspace.getRightLeaf(false)
      await leaf.setViewState({ type: "taskchute-ai-chat" })
      await workspace.revealLeaf(leaf)
    })
  }
  await openPane()
  await choose(page, "New terminal")
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain("$")
  await page.keyboard.type("export KEPT=yes; echo set_$((40+2))\n")
  await expect.poll(() => screen(page)).toContain("set_42")
  await page.waitForTimeout(800)

  await reloadWindow(page)
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  await openPane()
  await tab(page, "Terminal").click()
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain("set_42")
  await page.keyboard.type("echo again_$KEPT\n")
  await expect.poll(() => screen(page)).toContain("again_yes")
})
