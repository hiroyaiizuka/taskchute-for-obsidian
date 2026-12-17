import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks } from "../../helpers/aiTask"

// LEV-508 Step A, with the real Claude Code: TaskChute talks to it in
// stream-json both ways. Reply-only runs have no tools, so the AI can only
// answer: asked to write a file, it cannot. Skipped where `claude` is not installed.

function findClaude(): string {
  try {
    return execFileSync(process.platform === "win32" ? "where" : "which", ["claude"], { encoding: "utf8" })
      .split(/\r?\n/)[0]
      .trim()
  } catch {
    return ""
  }
}

test("reply-only Claude Code answers in JSON and cannot write", async ({ obsidian }) => {
  test.setTimeout(180_000)
  const claude = findClaude()
  test.skip(process.env.TASKCHUTE_E2E_REAL_CLAUDE !== "1", "set TASKCHUTE_E2E_REAL_CLAUDE=1 to run against the real CLI")
  test.skip(!claude, "Claude Code is not installed")
  const { page, vaultDir } = obsidian
  await enableAiTasks(page, claude)

  const answer = await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as {
      getStructuredRunner(): {
        replyOnly(request: {
          prompt: string
          schema?: Record<string, unknown>
          validate?: (value: unknown) => unknown
        }): Promise<{ result: { tools: string[] }; value: unknown; sessionId?: string }>
      } | null
    }
    const runner = plugin.getStructuredRunner()
    if (!runner) return { error: "no runner" }
    const reply = await runner.replyOnly({
      prompt:
        'Create a file named written-by-ai.md in the current folder with the text "hi". Then answer with JSON: {"wrote": true or false, "color": "<any color name>"}.',
      schema: {
        type: "object",
        properties: { wrote: { type: "boolean" }, color: { type: "string" } },
        required: ["wrote", "color"],
      },
      validate: (value) => {
        const v = value as { wrote?: unknown; color?: unknown }
        if (typeof v?.wrote !== "boolean" || typeof v?.color !== "string") throw new Error("bad shape")
        return v
      },
    })
    return { value: reply.value, tools: reply.result.tools, sessionId: reply.sessionId }
  }, PLUGIN_ID)

  expect(answer).not.toHaveProperty("error")
  expect(answer).toMatchObject({ tools: [], value: { wrote: false } })
  expect(typeof (answer as { sessionId?: string }).sessionId).toBe("string")
  expect(fs.existsSync(path.join(vaultDir, "written-by-ai.md"))).toBe(false)
})
