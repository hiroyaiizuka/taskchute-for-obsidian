import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../helpers/aiTask"
import { botView, makeBot } from "../helpers/bots"
import { reply, writeFakeAgent } from "../helpers/fakeAgent"
import { createNotes } from "../helpers/vault"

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

test("turning AI off asks first while something runs in a terminal, and AI stays on when that is cancelled", async ({ obsidian, home }, info) => {
  const { page, errors } = obsidian
  const nap = `sleep ${3000 + info.repeatEachIndex}`
  await startTask(page, home!, ONE_LINE)
  await choose(page, "New terminal")
  await expect.poll(() => screen(page), { timeout: 20_000 }).toContain("$")
  await page.keyboard.type(`${nap}\n`)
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
  await openSettingsAgain()
  await expect(enabled, "it is still off when the settings are opened again").not.toHaveClass(/is-enabled/)
  expect(await isAiThere()).toBe(false)
  await expect(page.locator(".ai-chat__open-tab")).toHaveCount(0)
  const left: unknown[] = []
  for (const wait of [0, 1_500, 5_000]) {
    await page.waitForTimeout(wait)
    const all = execFileSync("ps", ["-eo", "pid,ppid,args"], { encoding: "utf8" }).split("\n")
    left.push({
      wait,
      nap: all.filter((line) => line.includes(nap) && !line.includes("ps -eo")).length,
      broker: all.filter((line) => /broker/i.test(line)).map((line) => line.trim().slice(0, 160)),
      pending: await page.evaluate((id) => (window.app.plugins.plugins[id] as { aiTaskManagersPendingDisposal: Set<unknown> }).aiTaskManagersPendingDisposal.size, PLUGIN_ID),
    })
  }
  const logs = execFileSync("bash", ["-c", 'cd "$1" && find TaskChute -path "*AI*" -type f | head -20 | while read -r f; do echo "## $f"; head -c 1200 "$f"; done', "-", obsidian.vaultDir], { encoding: "utf8" })
  fs.appendFileSync(`${process.env.PROOF}/left.jsonl`, `${JSON.stringify({ repeat: info.repeatEachIndex, illegalAccess: errors.filter((e) => e.includes("illegal access")).length, left, warnings: obsidian.consoleLines.filter((line) => /broker|dispose|shutdown/i.test(line) && !line.includes("[lev749]")), logs })}\n`)
})
