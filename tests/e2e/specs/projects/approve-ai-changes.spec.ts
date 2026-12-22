import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute } from "../../helpers/aiTask"
import { startFromAiMenu } from "../../helpers/aiLaunchMenu"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-648, LEV-647: tasks an AI proposes for a project are made at once; its
// text is saved only as far as the user chose after seeing what changes. What
// was left when the chat closed is offered again.

const NOTE = "Projects/Course site.md"

const proposal = (tasks: string[], content: string): string =>
  JSON.stringify({
    version: 1,
    target: { kind: "project", name: "Course site" },
    tasks: tasks.map((name) => ({ name })),
    update: { content, instructions: "Check the links before a page goes out." },
  })

async function brainstormOnProject(page: Page): Promise<void> {
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Course site" }).locator(".project-board-card__ai").click()
  await startFromAiMenu(page)
}

test("a project's text is saved as chosen from the changes, and the rest is offered after the chat closes", async ({ obsidian, home }) => {
  test.setTimeout(120_000)
  const { page, vaultDir } = obsidian
  const agent = writeFakeAgent(home!)
  await enableAiTasks(page, agent.cli)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    Object.assign(plugin.settings, { projectsFolder: "Projects", goalFeatureEnabled: true, goalsFolder: "Goals" })
  }, PLUGIN_ID)
  await createNotes(page, { [NOTE]: "---\nstatus: in-progress\n---\nThree lessons.\n" })
  await brainstormOnProject(page)
  await expect.poll(() => agent.messages().length, { timeout: 20_000 }).toBe(1)
  const file = /\S*[\\/]inbox[\\/]proposal-[\w-]+\.json/.exec(agent.messages()[0])![0]
  const body = () => fs.readFileSync(path.join(vaultDir, NOTE), "utf8").split("---\n")[2].trim()
  const hasTask = (name: string) => fs.existsSync(path.join(vaultDir, TASK_FOLDER, `${name}.md`))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, proposal(["Add the FAQ"], "Five lessons."))

  const dialog = page.locator(".taskchute-proposal-confirm")
  const save = dialog.getByRole("button", { name: "Save selected changes" })
  await expect(dialog.locator("del")).toHaveText("Three lessons.")
  await expect(dialog.locator("ins")).toHaveText(["Five lessons.", "Check the links before a page goes out."])
  await expect(save).toBeDisabled()
  expect(hasTask("Add the FAQ")).toBe(true)
  expect(body()).toBe("Three lessons.")
  await dialog.locator('[data-field="content"]').check()
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(body).toBe("Five lessons.")

  // Another one, still undecided when the chat closes.
  fs.writeFileSync(file, proposal(["Add the FAQ", "Collect voices"], "Six lessons."))
  await expect(dialog.locator("ins").first()).toHaveText("Six lessons.")
  await expect.poll(() => hasTask("Collect voices")).toBe(true)
  await dialog.getByRole("button", { name: "Cancel" }).focus()
  await page.evaluate((id) => {
    const { aiTaskManager } = window.app.plugins.plugins[id] as { aiTaskManager: { getRuns(): { id: string }[]; stopRun(id: string): unknown } }
    for (const run of aiTaskManager.getRuns()) void aiTaskManager.stopRun(run.id)
  }, PLUGIN_ID)
  await expect(dialog).toHaveCount(0)

  await page.locator(".notice .taskchute-proposal-review").click({ timeout: 40_000 })
  const review = dialog
  await expect(review.locator('[data-field="task-0"]')).toBeDisabled()
  await expect(review.locator('[data-field="task-1"]')).toBeDisabled()
  await review.locator('[data-field="content"]').check()
  await review.getByRole("button", { name: "Apply selected items" }).click()
  await expect.poll(body).toBe("Six lessons.")
})
