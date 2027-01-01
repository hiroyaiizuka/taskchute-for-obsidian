import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, enableAiTasks, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { reply, writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

test.use({ isolatedHome: true })

test("a long chat name fits beside the project controls and matches its tab", async ({ obsidian, home }) => {
  const { page } = obsidian
  await page.setViewportSize({ width: 1440, height: 900 })
  await enableAiTasks(page, writeFakeAgent(home!, { turns: [[reply("Ready.")]] }).cli)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.projectsFolder = "Projects"
  }, PLUGIN_ID)
  const project = "Course site design and preparation for next semester"
  const task = TASK_FOLDER + "/Review the entire course outline and prepare the new exercises.md"
  await createNotes(page, {
    [`Projects/${project}.md`]: "---\nstatus: in-progress\n---\n",
    [task]: `---\ntags: [task]\nai_task: true\nproject: "[[${project}]]"\ntarget_date: "${await todayKey(page)}"\n---\n## Prompt\n\nReview it.\n`,
  })
  await openTaskChute(page)
  await taskRow(page, task).locator(".play-stop-button").click()
  const pane = page.locator(".mod-right-split .ai-chat")
  await expect(pane.locator(".ai-chat__reply")).toHaveText("Ready.")
  const resize = (width: number) => page.evaluate((px) => {
    const workspace = window.app.workspace as unknown as { rightSplit: { setSize(width: number): void } }
    workspace.rightSplit.setSize(px)
  }, width)
  await resize(720)
  await pane.locator(".ai-chat__list-tab", { hasText: "All" }).click()
  const group = pane.locator(".ai-chat__group-head", { hasText: project })
  const title = pane.locator(".ai-chat__row:visible .nav-file-title-content", { hasText: "Review the entire" })
  const tab = pane.locator(".ai-chat__open-tab-name")
  for (const size of [16, 24]) {
    await pane.evaluate((el, px) => el.style.setProperty("--font-text-size", px + "px"), size)
    await expect(group.locator(".ai-chat__group-name")).toHaveCSS("font-size", size === 16 ? "12px" : "18px")
    if (size === 16) {
      await expect(group).toHaveCSS("height", "26px")
      await expect(pane.locator(".ai-chat__pane-tabs")).toHaveCSS("height", "30px")
    }
    for (const name of [title, tab]) {
      await expect(name).toHaveCSS("font-size", size === 16 ? "11px" : "16.5px")
      await expect(name).toHaveCSS("text-overflow", "ellipsis")
      expect(await name.evaluate((el) => el.clientHeight >= el.scrollHeight && el.clientWidth > 0)).toBe(true)
    }
  }
  await resize(320)
  await pane.locator(".ai-chat__back").click()
  await group.getByRole("button", { name: "New chat" }).click()
  await expect(pane.locator(".ai-chat__name")).toContainText(project)
})
