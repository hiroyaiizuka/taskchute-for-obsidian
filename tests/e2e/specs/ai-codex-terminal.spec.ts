import { expect, test } from "../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, writeFakeClaude, writeNodeCli } from "../helpers/aiTask"

test.use({ isolatedHome: true })

// Codex 0.177.4 queries both ANSI and DEC modes before painting the prompt.
// Exercise the shipped parser in Obsidian, with no account or model call.
test("the Codex terminal paints output and accepts typing after startup queries", async ({ obsidian }, testInfo) => {
  const { page } = obsidian
  const dir = testInfo.outputPath("bin")
  const codex = writeNodeCli(dir, "test-codex", String.raw`
    if (!process.stdin.isTTY) process.exit(0)
    process.stdin.setRawMode(true)
    let input = ""
    let ready = false
    function showPrompt() {
      ready = true
      console.log("Codex-ready")
    }
    process.stdin.on("data", chunk => {
      input += chunk.toString()
      if (!ready && input.includes("\x1b[8;0$y") && input.includes("\x1b[?1007;0$y")) {
        showPrompt()
      }
      if (ready && input.includes("ping")) console.log("Received-ping")
    })
    process.stdout.write("\x1b[8$p\x1b[?1007$p")
    // ConPTY can consume the queries or answer them itself. Only POSIX
    // guarantees the replies reach us directly from xterm.
    if (process.platform === "win32") showPrompt()
  `)
  await page.evaluate(([id, binary]) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.aiTaskCodexPath = binary
  }, [PLUGIN_ID, codex] as const)
  await enableAiTasks(page, writeFakeClaude(dir, "runs-until-killed"), "terminal")
  await openTaskChute(page)

  await page.locator('.ai-board-view-switch__segment[data-view="ai"]').click()
  await page.locator(".taskchute-view-root .add-task-button").click()
  const modal = page.locator(".modal-container")
  await modal.locator("input").first().fill("Draft")
  await modal.locator('.ai-task-agent-card[data-ai-host="codex"]').click()
  await modal.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(modal).toHaveCount(0)
  await taskRow(page, `${TASK_FOLDER}/Draft.md`).locator(".play-stop-button").click()

  const terminal = page.locator(".ai-run-pane__body.is-active .xterm")
  const rows = terminal.locator(".xterm-rows")
  await expect(rows).toBeVisible()
  await expect(rows).toContainText("Codex-ready")
  await terminal.click()
  await page.keyboard.type("ping")
  await expect(rows).toContainText("Received-ping")
})
