import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import {
  PLUGIN_ID,
  aiRuns,
  enableAiTasks,
  openTaskChute,
  taskRow,
  writeNodeCli,
} from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

// LEV-509: Antigravity CLI (agy) as the 4th agent + Pro settings "使う AI"
// toggles, collapsible path settings, default AI unification, and filtering.
// Always uses an isolated home directory and minimal PATH so the real user
// HOME / vault are never touched and CLI auto-detection is deterministic.
test.use({ isolatedHome: true, language: "ja", processPath: "/usr/bin:/bin" })
// The fake CLIs are extensionless POSIX launchers on a POSIX PATH; on Windows
// detection looks for agy.exe, so this scenario cannot run there.
test.skip(process.platform === "win32", "POSIX-only fake CLIs")

test("Pro settings manages enabled AI agents and creates/runs an Antigravity task", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  expect(home).toBeTruthy()

  // claude, codex and agy where auto-detection finds them, in <home>/.local/bin;
  // cursor-agent is left out.
  const resetsAt = new Date(2099, 11, 25, 19).toISOString()
  writeFakeAgent(home!, {
    quota: [{ poolId: "plan", state: "available", meters: [{ meterId: "weekly", window: "P7D", usedPercent: 62.8, resetsAt }] }],
  })
  writeNodeCli(path.join(home!, ".local", "bin"), "codex", "")
  const agy = writeFakeAgent(home!, { host: "antigravity", turns: [[reply("Antigravity summary ready")]] })
  const manualAgyPath = writeNodeCli(testInfo.outputPath("manual-agy-bin"), "agy", "")
  const screenshotDir = process.env.LEV509_SCREENSHOT_DIR?.trim() || ""

  await enableAiTasks(page, "")
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as {
      settings: Record<string, unknown>
      licenseManager?: {
        getState: () => unknown
        isActive: () => boolean
        syncFromServer: () => Promise<unknown>
        getStoredCode: () => string | undefined
        listDevices: () => Promise<unknown>
        refreshIfNeeded: () => Promise<unknown>
      }
    }
    // Keep all CLI paths empty so each CLI is found by itself.
    plugin.settings.aiTaskClaudePath = ""
    plugin.settings.aiTaskCodexPath = ""
    plugin.settings.aiTaskCursorPath = ""
    plugin.settings.aiTaskAntigravityPath = ""
    if (plugin.licenseManager) {
      const active = { status: "active" }
      plugin.licenseManager.getState = () => active
      plugin.licenseManager.isActive = () => true
      plugin.licenseManager.syncFromServer = () => Promise.resolve(active)
      plugin.licenseManager.refreshIfNeeded = () => Promise.resolve(active)
      plugin.licenseManager.getStoredCode = () => "TCP-E2E0-TEST-0000-0000"
      plugin.licenseManager.listDevices = () =>
        Promise.resolve({
          ok: true,
          devices: [{ id: "dev-1", label: "macOS (E2E)", current: true, lastSeenAt: new Date().toISOString() }],
          maxDevices: 3,
        })
    }
  }, PLUGIN_ID)

  // 1. Open Settings -> TaskChute Plus -> Pro 設定
  const popout = page.context().waitForEvent("page", { timeout: 5_000 }).catch(() => null)
  await page.evaluate((id) => {
    window.app.setting.open()
    window.app.setting.openTabById(id)
    const tab = window.app.setting.activeTab as { update?: () => void } | undefined
    tab?.update?.()
  }, PLUGIN_ID)
  const settingsPage = (await popout) ?? page
  await settingsPage.waitForLoadState()

  const proRow = settingsPage.locator(".setting-item", { hasText: "Pro 設定" }).first()
  await expect(proRow).toBeVisible()
  await proRow.click()

  const agentsList = settingsPage.locator(".taskchute-ai-agents")
  await expect(agentsList).toBeVisible()

  // All 4 agents are listed with official SVG brand logos and the state of their setup.
  for (const host of ["claude", "codex", "cursor", "antigravity"]) {
    const row = agentsList.locator(`.taskchute-ai-agent-row[data-ai-host="${host}"]`)
    await expect(row).toBeVisible()
    await expect(row.locator(`.taskchute-ai-agent-row__icon [data-ai-icon="${host}"] svg`)).toBeVisible()
  }
  // Nothing is checked until asked for; then each AI says whether it can chat.
  const statusOf = (host: string) =>
    agentsList.locator(`.taskchute-ai-agent-row[data-ai-host="${host}"] .taskchute-ai-agent-row__status`)
  const check = (host: string) => agentsList.locator(`[data-ai-check="${host}"]`).click()
  for (const host of ["claude", "codex", "cursor", "antigravity"]) {
    await expect(statusOf(host)).toHaveText("まだ確かめていません")
  }
  await check("claude")
  await check("antigravity")
  await expect(statusOf("claude")).toHaveText("使えます", { timeout: 30_000 })
  await expect(statusOf("antigravity")).toHaveText("使えます", { timeout: 30_000 })
  // What is left of the plan, for an AI that can say so.
  await expect(agentsList.locator('[data-ai-quota="claude"]')).toHaveText("週 残り 37%・12/25 19:00 に戻る")
  await expect(agentsList.locator('[data-ai-quota="antigravity"]')).toBeEmpty()
  await settingsPage.screenshot({ path: testInfo.outputPath("what-is-left.png") })

  // Cursor is not on this computer: the window says so, with the way out.
  await check("cursor")
  await expect(statusOf("cursor")).toHaveText("セットアップが必要です", { timeout: 30_000 })
  await agentsList.locator('.taskchute-ai-agent-row[data-ai-host="cursor"]').getByRole("button", { name: "セットアップを開く" }).click()
  const setup = settingsPage.locator(".modal.ai-setup")
  await expect(setup.locator('[data-item="cli"]')).toContainText("このパソコンに見つかりません", { timeout: 30_000 })
  await setup.getByRole("button", { name: "場所を選ぶ" }).click()
  await expect(setup).toHaveCount(0)
  await expect(agentsList.locator('input[data-ai-path-input="cursor"]')).toBeFocused()

  // 2. Open Antigravity's collapsible "パス設定", verify manual path input,
  // then clear back to auto-detect (keeping drawer open with clean placeholder).
  const agyPathToggle = agentsList.locator('button[data-ai-path-toggle="antigravity"]')
  const agyDrawer = agentsList.locator('div[data-ai-path-drawer="antigravity"]')
  await expect(agyDrawer).toBeHidden()
  await agyPathToggle.click()
  await expect(agyDrawer).toBeVisible()

  const agyPathInput = agentsList.locator('input[data-ai-path-input="antigravity"]')
  await agyPathInput.fill(manualAgyPath)
  await agyPathInput.blur()
  // Another program: what was found before no longer holds.
  await expect(statusOf("antigravity")).toHaveText("まだ確かめていません")

  // Clear manual path so auto-detection (<home>/.local/bin/agy) takes over cleanly.
  await agyPathInput.fill("")
  await agyPathInput.blur()
  await expect(agyPathInput).toHaveValue("")
  await check("antigravity")
  await expect(statusOf("antigravity")).toHaveText("使えます", { timeout: 30_000 })
  await expect(agyDrawer.locator(".ai-setup__item.is-ok")).not.toHaveCount(0)

  // Test default-AI auto-fallback when disabling the current default (claude -> codex).
  const claudeSwitch = agentsList.locator('[data-ai-host-toggle="claude"]')
  const codexSwitch = agentsList.locator('[data-ai-host-toggle="codex"]')
  const cursorSwitch = agentsList.locator('[data-ai-host-toggle="cursor"]')
  const agySwitch = agentsList.locator('[data-ai-host-toggle="antigravity"]')
  const defaultSelect = settingsPage
    .locator(".setting-item", { hasText: "既定の AI" })
    .locator("select:not(.is-measuring)")

  await expect(defaultSelect).toHaveValue("claude")
  await claudeSwitch.click()
  await expect(claudeSwitch).not.toHaveClass(/\bis-enabled\b/)
  await expect(defaultSelect).toHaveValue("codex")

  // Test minimum-1-enabled guard: turn off codex and cursor so only antigravity stays on.
  await codexSwitch.click()
  await expect(codexSwitch).not.toHaveClass(/\bis-enabled\b/)
  await cursorSwitch.click()
  await expect(cursorSwitch).not.toHaveClass(/\bis-enabled\b/)
  // The last enabled agent's Obsidian toggle is disabled: clicking it changes nothing.
  await agySwitch.click({ force: true })
  await expect(agySwitch).toHaveClass(/\bis-enabled\b/)

  // Turn Claude Code and Codex back on (leaving Cursor off) and keep Default AI = Antigravity.
  await claudeSwitch.click()
  await expect(claudeSwitch).toHaveClass(/\bis-enabled\b/)
  await codexSwitch.click()
  await expect(codexSwitch).toHaveClass(/\bis-enabled\b/)
  await expect(defaultSelect).toHaveValue("antigravity")

  // Ensure Antigravity's drawer is open with clean empty input (auto-detect placeholder)
  // and no stale warning before capturing screenshot #1.
  await expect(agyDrawer).toBeVisible()
  await expect(agyPathInput).toHaveValue("")
  await expect(agentsList.locator(".taskchute-ai-agents__warning")).toHaveText("")

  if (screenshotDir) {
    fs.mkdirSync(screenshotDir, { recursive: true })
    await settingsPage.setViewportSize({ width: 980, height: 860 })
    await agentsList.scrollIntoViewIfNeeded()
    await settingsPage.screenshot({
      path: path.join(screenshotDir, "lev-509-pro-settings.png"),
    })
  }

  await page.evaluate(() => window.app.setting.close())

  // 3. Open TaskChute and "新しいタスクを追加" modal.
  await openTaskChute(page)
  await page.locator(".taskchute-view-root .add-task-button").click()
  const modal = page.locator(".modal-container")
  await expect(modal).toBeVisible()

  await modal.locator("input").first().fill("Gemini 競合リサーチ")
  await modal.locator('.task-type-option[data-task-type="ai"]').click()

  // Only enabled agents (claude, codex, antigravity) are listed with official SVG logos; disabled cursor is hidden.
  const cards = modal.locator(".ai-task-agent-card")
  await expect(cards).toHaveCount(3)
  await expect(modal.locator('.ai-task-agent-card[data-ai-host="cursor"]')).toHaveCount(0)
  for (const host of ["claude", "codex", "antigravity"]) {
    await expect(
      modal.locator(`.ai-task-agent-card[data-ai-host="${host}"] .ai-task-agent-icon [data-ai-icon="${host}"] svg`),
    ).toBeVisible()
  }
  // Default AI (antigravity) is selected automatically.
  await expect(modal.locator('.ai-task-agent-card[data-ai-host="antigravity"]')).toHaveClass(
    /is-selected/,
  )

  await modal.locator(".ai-task-prompt-input").fill("競合リサーチを要約して")

  if (screenshotDir) {
    await page.setViewportSize({ width: 1120, height: 860 })
    await modal.locator(".modal").screenshot({
      path: path.join(screenshotDir, "lev-509-add-task-modal.png"),
    })
  }

  // 4. Submit task, verify frontmatter, and chat with the auto-detected agy.
  await modal.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(modal).toHaveCount(0)

  const taskPath = "TaskChute/Tasks/Gemini 競合リサーチ.md"
  const note = () => fs.readFileSync(path.join(vaultDir, taskPath), "utf8")
  await expect.poll(note).toContain("ai_task_host: antigravity")
  expect(note()).toMatch(/- "?--mode"?\n\s*- "?auto"?/)

  await taskRow(page, taskPath).locator(".play-stop-button").click()
  await expect(page.locator(".ai-chat__reply")).toHaveText("Antigravity summary ready", { timeout: 20_000 })
  expect(await aiRuns(page)).toEqual([{ taskPath, status: "running" }])
  expect(agy.messages()).toEqual([expect.stringContaining("競合リサーチを要約して")])
})
