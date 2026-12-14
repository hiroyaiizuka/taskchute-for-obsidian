import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../fixtures"
import {
  PLUGIN_ID,
  aiRunLogStatuses,
  aiRuns,
  enableAiTasks,
  openTaskChute,
  taskRow,
  writeNodeCli,
} from "../helpers/aiTask"

// LEV-509: Antigravity CLI (agy) as the 4th agent + Pro settings "使う AI"
// toggles, collapsible path settings, default AI unification, and filtering.
// Always uses an isolated home directory and minimal PATH so the real user
// HOME / vault are never touched and CLI auto-detection is deterministic.
test.use({ isolatedHome: true, language: "ja", processPath: "/usr/bin:/bin" })

/**
 * Stand-in for `agy`: records argv one per line, emits v1.5.28-shaped
 * stream-json events with chunked `text_delta` fragments, and exits 0.
 */
function writeFakeAgy(dir: string, argvFile: string): string {
  fs.mkdirSync(dir, { recursive: true })
  const lines = [
    JSON.stringify({
      event: "init",
      conversation_id: "e2e-agy-conv",
      init: { model: "gemini-4-neon", cwd: dir },
    }),
    JSON.stringify({
      event: "step_update",
      step_update: {
        conversation_id: "e2e-agy-conv",
        step_index: 0,
        state: "DONE",
        step_type: "user_input",
      },
    }),
    ...["Antigravity", " ", "summary ", "ready"].map((delta) =>
      JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "e2e-agy-conv",
          step_index: 1,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: delta,
        },
      }),
    ),
    JSON.stringify({
      event: "step_update",
      step_update: {
        conversation_id: "e2e-agy-conv",
        step_index: 1,
        state: "DONE",
        step_type: "agent_response",
        text_delta: "\n",
      },
    }),
    JSON.stringify({
      event: "result",
      result: {
        conversation_id: "e2e-agy-conv",
        status: "SUCCESS",
        response: "Antigravity summary ready\n",
        num_turns: 1,
      },
    }),
  ]
  return writeNodeCli(
    dir,
    "agy",
    [
      `require("node:fs").writeFileSync(${JSON.stringify(argvFile)}, process.argv.slice(2).map((a) => a + "\\n").join(""))`,
      ...lines.map((line) => `console.log(${JSON.stringify(line)})`),
      "setTimeout(() => process.exit(0), 1_000)",
    ].join("\n"),
  )
}

/** Writes a minimal fake CLI executable named `name` into `dir`. */
function writeFakeSimpleCli(dir: string, name: string): string {
  const init = `{"type":"system","subtype":"init","session_id":"e2e-${name}","model":"fake"}`
  const result = `{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"e2e-${name}"}`
  return writeNodeCli(
    dir,
    name,
    `console.log(${JSON.stringify(init)})\nsetTimeout(() => { console.log(${JSON.stringify(result)}); process.exit(0) }, 1_000)`,
  )
}

test("Pro settings manages enabled AI agents and creates/runs an Antigravity task", async ({ obsidian, home }, testInfo) => {
  const { page, vaultDir } = obsidian
  expect(home).toBeTruthy()
  const isolatedLocalBin = path.join(home as string, ".local", "bin")
  const argvFile = testInfo.outputPath("agy-argv.txt")

  // Place claude, codex, and agy under <isolatedHome>/.local/bin so auto-detection
  // finds them cleanly; leave cursor-agent absent so Cursor reports "未検出".
  writeFakeSimpleCli(isolatedLocalBin, "claude")
  writeFakeSimpleCli(isolatedLocalBin, "codex")
  writeFakeAgy(isolatedLocalBin, argvFile)
  const manualAgyPath = writeFakeAgy(
    testInfo.outputPath("manual-agy-bin"),
    testInfo.outputPath("manual-agy-argv.txt"),
  )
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
    // Keep all CLI paths empty so auto-detection drives the status badges.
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

  // All 4 agents are listed with official SVG brand logos and expected auto-detection badges.
  for (const host of ["claude", "codex", "cursor", "antigravity"]) {
    const row = agentsList.locator(`.taskchute-ai-agent-row[data-ai-host="${host}"]`)
    await expect(row).toBeVisible()
    await expect(row.locator(`.taskchute-ai-agent-row__icon [data-ai-icon="${host}"] svg`)).toBeVisible()
  }
  await expect(
    agentsList.locator('.taskchute-ai-agent-row[data-ai-host="claude"] .taskchute-ai-agent-row__badge'),
  ).toContainText("検出済み", { timeout: 10_000 })
  await expect(
    agentsList.locator('.taskchute-ai-agent-row[data-ai-host="codex"] .taskchute-ai-agent-row__badge'),
  ).toContainText("検出済み", { timeout: 10_000 })
  await expect(
    agentsList.locator('.taskchute-ai-agent-row[data-ai-host="cursor"] .taskchute-ai-agent-row__badge'),
  ).toContainText("未検出", { timeout: 10_000 })
  await expect(
    agentsList.locator('.taskchute-ai-agent-row[data-ai-host="antigravity"] .taskchute-ai-agent-row__badge'),
  ).toContainText("検出済み", { timeout: 10_000 })

  // 2. Open Antigravity's collapsible "パス設定", verify manual path input + detection,
  // then clear back to auto-detect (keeping drawer open with clean placeholder).
  const agyPathToggle = agentsList.locator('button[data-ai-path-toggle="antigravity"]')
  const agyDrawer = agentsList.locator('div[data-ai-path-drawer="antigravity"]')
  await expect(agyDrawer).toBeHidden()
  await agyPathToggle.click()
  await expect(agyDrawer).toBeVisible()

  const agyPathInput = agentsList.locator('input[data-ai-path-input="antigravity"]')
  await agyPathInput.fill(manualAgyPath)
  await agyPathInput.blur()
  await expect(
    agentsList.locator('.taskchute-ai-agent-row[data-ai-host="antigravity"] .taskchute-ai-agent-row__badge'),
  ).toContainText("検出済み", { timeout: 10_000 })

  // Clear manual path so auto-detection (<home>/.local/bin/agy) takes over cleanly.
  await agyPathInput.fill("")
  await agyPathInput.blur()
  await expect(agyPathInput).toHaveValue("")
  await expect(
    agentsList.locator('.taskchute-ai-agent-row[data-ai-host="antigravity"] .taskchute-ai-agent-row__badge'),
  ).toContainText("検出済み", { timeout: 10_000 })

  // Test default-AI auto-fallback when disabling the current default (claude -> codex).
  const claudeSwitch = agentsList.locator('button[data-ai-host-toggle="claude"]')
  const codexSwitch = agentsList.locator('button[data-ai-host-toggle="codex"]')
  const cursorSwitch = agentsList.locator('button[data-ai-host-toggle="cursor"]')
  const agySwitch = agentsList.locator('button[data-ai-host-toggle="antigravity"]')
  const defaultSelect = settingsPage
    .locator(".setting-item", { hasText: "既定の AI" })
    .locator("select:not(.is-measuring)")

  await expect(defaultSelect).toHaveValue("claude")
  await claudeSwitch.click()
  await expect(claudeSwitch).toHaveAttribute("aria-checked", "false")
  await expect(defaultSelect).toHaveValue("codex")

  // Test minimum-1-enabled guard: turn off codex and cursor so only antigravity stays on.
  await codexSwitch.click()
  await expect(codexSwitch).toHaveAttribute("aria-checked", "false")
  await cursorSwitch.click()
  await expect(cursorSwitch).toHaveAttribute("aria-checked", "false")
  await expect(agySwitch).toHaveAttribute("aria-disabled", "true")

  // Playwright treats aria-disabled="true" as non-enabled; force-click simulates
  // a user clicking the guarded last switch to confirm the inline warning fires.
  await agySwitch.click({ force: true })
  await expect(agySwitch).toHaveAttribute("aria-checked", "true")
  await expect(agentsList.locator(".taskchute-ai-agents__warning")).toContainText(
    "使う AI は最低 1 つオンのままにします",
  )

  // Turn Claude Code and Codex back on (leaving Cursor off) and keep Default AI = Antigravity.
  await claudeSwitch.click()
  await expect(claudeSwitch).toHaveAttribute("aria-checked", "true")
  await codexSwitch.click()
  await expect(codexSwitch).toHaveAttribute("aria-checked", "true")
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
  await expect(modal.locator(".ai-task-command-preview code")).toHaveText(
    'agy --mode auto -i="競合リサーチを要約して"',
  )

  if (screenshotDir) {
    await page.setViewportSize({ width: 1120, height: 860 })
    await modal.locator(".modal").screenshot({
      path: path.join(screenshotDir, "lev-509-add-task-modal.png"),
    })
  }

  // 4. Submit task, verify frontmatter, and run auto-detected fake agy CLI to succeeded.
  await modal.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(modal).toHaveCount(0)

  const taskPath = "TaskChute/Tasks/Gemini 競合リサーチ.md"
  const note = () => fs.readFileSync(path.join(vaultDir, taskPath), "utf8")
  await expect.poll(note).toContain("ai_task_host: antigravity")
  expect(note()).toMatch(/- "?--mode"?\n\s*- "?auto"?/)

  await taskRow(page, taskPath).locator(".play-stop-button").click()
  await expect
    .poll(() => aiRunLogStatuses(vaultDir), { timeout: 20_000 })
    .toEqual({ [taskPath]: "succeeded" })
  expect(await aiRuns(page)).toEqual([expect.objectContaining({ taskPath })])

  const argv = fs.readFileSync(argvFile, "utf8").trimEnd().split("\n")
  expect(argv[0].startsWith("-p=")).toBe(true)
  expect(argv[0]).toContain("競合リサーチを要約して")
  expect(argv.slice(1, 5)).toEqual(["--output-format", "stream-json", "--mode", "auto"])
})
