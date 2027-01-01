import fs from "node:fs"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, processAlive } from "../../helpers/aiTask"
import { botView } from "../../helpers/bots"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"

const project = "TaskChute/Projects/Course site.md"
const original = "---\nstatus: todo\nrevision: initial\n---\nCourse outline.\n"
const updated = "---\nstatus: todo\nrevision: updated\n---\nCourse outline and lesson dates.\n"

test.use({ isolatedHome: true, seedVault: { [project]: original } })
test.skip(process.env.GITHUB_ACTIONS !== "true", "External writes only in the Actions test vault")

for (const operation of ["overwrite", "atomic replacement"]) {
  test(`project note events during a reply: ${operation}`, async ({ obsidian: { page, vaultDir }, home }) => {
    const prompt = "Review the course outline"
    const partial = "Checking the lesson dates."
    const agent = writeFakeAgent(home!, { turns: [[reply(partial), "until-stopped"]] })
    await enableAiTasks(page, agent.cli)
    await page.setViewportSize({ width: 1440, height: 900 })
    await openTaskChute(page)
    await page.locator('.taskchute-view-root [data-screen="bots"]').click()
    const view = botView(page)
    await view.locator(`[data-project="${project}"] .bot-view__open`).click()
    const chat = view.locator(".project-conversation")
    await expect(chat.locator("strong")).toHaveText("Course site")
    await chat.getByRole("textbox").fill(prompt)
    await chat.getByRole("button", { name: "Send", exact: true }).click()
    await expect(chat.getByRole("log").locator(".ai-chat__item")).toHaveText([prompt, partial])
    await expect(chat.getByRole("button", { name: "Stop", exact: true })).toBeVisible()
    expect(agent.messages()).toEqual([expect.stringContaining(prompt)])
    const pid = Number(agent.received().find(e => e.method === "started")?.params.pid)
    expect(Number.isSafeInteger(pid) && pid > 0 && processAlive(pid)).toBe(true)

    const note = path.join(vaultDir, project)
    expect(vaultDir).toBe(test.info().outputPath("run", "vault"))
    expect(fs.readFileSync(note, "utf8")).toBe(original)
    const monitor = await page.evaluateHandle(({ id, project, updated }) => {
      type FileRef = { path: string }
      const vault = window.app.vault as unknown as {
        on(event: string, callback: (file: FileRef, from?: string) => void): unknown
        offref(ref: unknown): void
        getFileByPath(path: string): FileRef | null
        read(file: FileRef): Promise<string>
      }
      const { metadataCache } = window.app as unknown as {
        metadataCache: { getCache(path: string): { frontmatter?: { revision?: string } } | null }
      }
      const { aiTaskManager } = window.app.plugins.plugins[id] as {
        aiTaskManager: {
          getRuns(): { id: string; origin?: { role?: string; project?: string } }[]
          getConversation(id: string): { phase: { kind: string }; onChange(listener: () => void): () => void } | undefined
        }
      }
      const run = aiTaskManager.getRuns().find(r => r.origin?.role === "coordinator" && r.origin.project === project)
      const active = run && aiTaskManager.getConversation(run.id)
      if (active?.phase.kind !== "working") throw new Error("Project reply is not in progress")
      const initial = vault.getFileByPath(project)
      const start = performance.now()
      const elapsed = () => Math.round(performance.now() - start)
      const events: { event: string; ms: number }[] = []
      const refs = ["modify", "create", "delete", "rename"].map(event =>
        vault.on(event, (file, from) => {
          if (file.path === project || from === project) events.push({ event, ms: elapsed() })
        }),
      )
      let stoppedAtMs: number | null = null
      const unsubscribe = active.onChange(() => {
        if (active.phase.kind !== "working") stoppedAtMs ??= elapsed()
      })
      return {
        async result() {
          const file = vault.getFileByPath(project)
          const visible = !!file && await vault.read(file) === updated
          return {
            observedMs: elapsed(), events, visible, sameFile: initial === file,
            indexed: metadataCache.getCache(project)?.frontmatter?.revision === "updated",
            deleted: events.some(e => e.event === "delete"), created: events.some(e => e.event === "create"),
            phase: active.phase.kind, stopped: stoppedAtMs !== null || active.phase.kind !== "working", stoppedAtMs,
          }
        },
        close() {
          unsubscribe()
          for (const ref of refs) vault.offref(ref)
        },
      }
    }, { id: PLUGIN_ID, project, updated })
    try {
      if (operation === "overwrite") fs.writeFileSync(note, updated)
      else {
        const temporary = note + ".tmp"
        fs.writeFileSync(temporary, updated, { flag: "wx" })
        fs.renameSync(temporary, note)
      }
      // Keep observing after the first event so a later delete/create pair is included.
      await delay(5_000)
      const result = await monitor.evaluate(m => m.result())
      const cancelled = agent.received().some(e => e.method === "session/cancel")
      console.log("TC310_NOTE_EVENTS", JSON.stringify({ operation, ...result, cancelled, alive: processAlive(pid) }))
      expect(result.visible).toBe(true)
      expect(result.indexed).toBe(true)
      expect(agent.messages()).toHaveLength(1)
    } finally {
      await monitor.evaluate(m => m.close())
      await monitor.dispose()
    }
  })
}
