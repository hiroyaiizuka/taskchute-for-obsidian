import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../fixtures"
import { openTaskChute, rowState, taskRow, todayKey } from "../helpers/aiTask"

const sameName = "TaskChute/Task/Project - Atlas.md"
const atlas = "TaskChute/Project/Project - Atlas.md"
const log = "TaskChute/Log"

type Entry = { taskPath?: string; project?: string | null; project_path?: string | null; executionComment?: string }

function readLogs(root: string, day: string, task: string) {
  const month = day.slice(0, 7)
  const inbox = path.join(root, log, "inbox")
  const snapshotPath = path.join(root, log, `${month}-tasks.json`)
  const deltas = fs.readdirSync(inbox).flatMap((device) => {
    const file = path.join(inbox, device, `${month}.jsonl`)
    if (!fs.existsSync(file)) return []
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean)
      .map((line) => (JSON.parse(line) as { payload: Entry }).payload)
      .filter((entry) => entry.taskPath === task)
  })
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, "utf8")) as {
    taskExecutions: Record<string, Entry[]>
  }
  return { deltas, entries: (snapshot.taskExecutions[day] ?? []).filter((entry) => entry.taskPath === task) }
}

// The same add-task reload can reuse today's row or have to reconstruct the
// timer from running-task.json when the task has been rescheduled.
const scenarios = [
  "today", "rescheduled", "unlinked", "collision", "self", "missing",
  "alias", "missingAlias", "heading", "pathAlias", "hash", "hashPath", "extension",
] as const
scenarios.forEach((scenario) => test.describe(scenario, () => {
  const task = scenario === "self" ? sameName : "TaskChute/Task/Draft.md"
  const title = scenario === "hash" || scenario === "hashPath" ? "Atlas#2" : scenario === "extension" ? "Atlas.md" : "Atlas"
  const project = `TaskChute/Project/Project - ${title}.md`
  const link = `[[Project - ${title}]]`
  const sourceLink: Record<string, string> = {
    alias: "[[Project - Atlas|別名]]",
    missingAlias: "[[Project - Atlas|別名]]",
    heading: "[[Project - Atlas#Details]]",
    pathAlias: "[[TaskChute/Project/Project - Atlas|別名]]",
    hashPath: "[[TaskChute/Project/Project - Atlas#2]]",
  }
  const sibling = ["collision", "missing", "alias", "missingAlias", "heading", "pathAlias"].includes(scenario)
  const assigned = scenario !== "missing" && scenario !== "missingAlias"
  const wrongNote = project !== atlas ? atlas : sibling || scenario === "self" ? sameName : undefined
  test.use({
    language: "ja",
    isolatedHome: true,
    seedVault: {
      [log]: null,
      [assigned ? project : "TaskChute/Project"]: assigned ? "---\nstatus: in-progress\n---\n# Atlas\n" : null,
      ...(sibling ? { [sameName]: "---\nkind: unrelated\n---\n# Reference\n" } : {}),
      ...(project !== atlas ? { [atlas]: "---\nstatus: in-progress\n---\n# Other project\n" } : {}),
      [task]: `---\ntags: [task]\nproject: "${sourceLink[scenario] ?? link}"\n---\n`,
    },
  })

  test(`running project after adding another task: ${scenario}`, async ({ obsidian }, testInfo) => {
    const { page, vaultDir } = obsidian
    // Narrow panes intentionally hide the project column.
    await page.setViewportSize({ width: 1440, height: 850 })
    const day = await todayKey(page)
    const note = () => assigned ? fs.readFileSync(path.join(vaultDir, project), "utf8") : ""
    const other = () => wrongNote ? fs.readFileSync(path.join(vaultDir, wrongNote), "utf8") : ""
    if (scenario === "hashPath") {
      const generated = await page.evaluate(([from, dest]) => {
        const app = window.app as unknown as {
          vault: { getAbstractFileByPath(p: string): unknown; setConfig(key: string, value: string): void }
          metadataCache: { fileToLinktext(file: unknown, source: string, omitMd: boolean): string }
        }
        app.vault.setConfig("newLinkFormat", "absolute")
        return app.metadataCache.fileToLinktext(app.vault.getAbstractFileByPath(dest), from, true)
      }, [task, project] as const)
      expect.soft(`[[${generated}]]`, "picker link").toBe(sourceLink[scenario])
    }
    const row = taskRow(page, task)
    const button = row.locator(".taskchute-project-name")
    await openTaskChute(page)
    if (assigned) {
      await expect(button).toBeVisible()
      expect.soft(await button.allTextContents(), "initial row").toEqual([title])
    } else {
      await expect(row).toBeVisible()
      await expect.soft(button).toHaveCount(0)
    }
    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row)).toBe("running")
    if (assigned) expect.soft(await button.allTextContents(), "started row").toEqual([title])
    else await expect.soft(button).toHaveCount(0)

    if (scenario === "rescheduled") {
      await page.evaluate(async (file) => {
        const app = window.app as unknown as {
          vault: { getAbstractFileByPath(path: string): unknown }
          fileManager: { processFrontMatter(file: unknown, edit: (fm: Record<string, unknown>) => void): Promise<void> }
        }
        await app.fileManager.processFrontMatter(app.vault.getAbstractFileByPath(file), (fm) => {
          fm.target_date = "2099-12-31"
        })
      }, task)
      await page.waitForFunction((file) => {
        const app = window.app as unknown as { metadataCache: { getCache(p: string): { frontmatter?: { target_date?: string } } } }
        return app.metadataCache.getCache(file)?.frontmatter?.target_date === "2099-12-31"
      }, task)
    } else if (scenario === "unlinked") {
      await row.locator(".taskchute-project-button").click()
      await page.locator(".taskchute-project-picker .suggestion-item", { hasText: /外す|Remove project/ }).click()
      await expect(button).toHaveCount(0)
    }

    await page.locator(".taskchute-view-root .add-task-button").click()
    const form = page.locator(".modal-container form")
    await form.locator("input").first().fill("Checklist")
    await form.evaluate((el: HTMLFormElement) => el.requestSubmit())
    await expect(form).toHaveCount(0)
    await expect(taskRow(page, "TaskChute/Task/Checklist.md")).toBeVisible()
    await expect.poll(() => rowState(row)).toBe("running")
    const linked = assigned && scenario !== "unlinked"
    if (scenario === "rescheduled") {
      await row.hover()
      await row.screenshot({ path: testInfo.outputPath("running-project.png") })
    }
    expect.soft(await button.allTextContents(), "running row").toEqual(linked ? [title] : [])
    expect.soft(await row.locator(".taskchute-external-link").count(), "project link").toBe(linked ? 1 : 0)

    await row.locator(".comment-button").click()
    const popover = page.locator(".taskchute-task-comments-popover")
    const input = popover.locator(".taskchute-day-comments-window__input textarea")
    await input.fill("Draft ready")
    await input.press("Enter")
    await expect(popover.locator(".taskchute-comment-text")).toHaveText(["Draft ready"])
    await page.keyboard.press("Escape")
    await expect(popover).toHaveCount(0)
    if (linked) {
      await expect.soft.poll(() => note() + other(), "running comment").toContain("Draft ready")
      expect.soft(note(), "running destination").toContain("Draft ready")
    }

    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row)).toBe("done")
    const checkLogs = async (commented: boolean) => {
      // The file can be empty during an in-place snapshot write. Assert
      // against the same complete read that passed the readiness checks.
      let logs: ReturnType<typeof readLogs>
      await expect(() => {
        logs = readLogs(vaultDir, day, task)
        expect(logs.deltas).toHaveLength(commented ? 2 : 1)
        expect(logs.entries).toHaveLength(1)
        expect(logs.entries[0].executionComment ?? "").toBe(commented ? "Published" : "")
      }).toPass({ timeout: 10_000 })
      const { deltas, entries } = logs!
      const expected = linked ? [link, project] : [null, null]
      for (const [source, entry] of [["inbox", deltas.at(-1)!], ["snapshot", entries[0]]] as const) {
        expect.soft([entry.project ?? null, entry.project_path ?? null], `${source} ${commented ? "comment" : "stop"}`).toEqual(expected)
      }
    }
    await checkLogs(false)
    await row.locator(".comment-button").click()
    const modal = page.locator(".taskchute-comment-modal")
    await modal.locator(".taskchute-comment-setting textarea").fill("Published")
    await modal.locator(".modal-button-container button.create").click()
    await expect(modal).toHaveCount(0)
    await checkLogs(true)
    const content = note()
    expect.soft(content.match(/## ログ/g) ?? [], "log section").toHaveLength(linked ? 1 : 0)
    expect.soft(content.match(/Draft ready/g) ?? [], "running copies").toHaveLength(linked ? 1 : 0)
    expect.soft(content.match(/✓ Published/g) ?? [], "completion copies").toHaveLength(linked ? 1 : 0)
    if (wrongNote) {
      const unrelated = other()
      expect.soft(unrelated).not.toContain("## ログ")
      expect.soft(unrelated).not.toContain("Draft ready")
      expect.soft(unrelated).not.toContain("✓ Published")
    }
    if (!assigned) expect(fs.existsSync(path.join(vaultDir, project))).toBe(false)
  })
}))
