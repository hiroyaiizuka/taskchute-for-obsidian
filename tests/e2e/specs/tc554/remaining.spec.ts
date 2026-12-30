import fs from "node:fs"
import path from "node:path"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, rowState, taskRow } from "../../helpers/aiTask"
import { readRunningTimers, waitForTaskListSettled } from "../../helpers/tc554"
import { add, choice, chooser, comments, data, day, disk, draft, input, posts,
  retained, seed, settings, start } from "./common"
import { install } from "./gates"
import { record, step } from "./trace"

test.describe.configure({ timeout: 120000 })

test.describe("Running task", () => {
  const file = TASK_FOLDER + "/Write report.md"
  test.use({ seedVault: {
    ...seed,
    [data]: JSON.stringify({ folderNames: { log: "Logs" } }),
    [file]: "---\ntags: [task]\n---\n",
  } })

  // 0f080324: cancel leaves an in-memory post and an empty composer.
  test("C2 a running comment waits for a second Add after choosing Logs", async ({ obsidian: s }) => {
    const date = await start(s)
    const p = s.page
    const row = taskRow(p, file)
    await row.locator(".play-stop-button").click()
    await expect.poll(() => rowState(row)).toBe("running")
    const instanceId = await row.getAttribute("data-instance-id")
    expect(instanceId).toBeTruthy()
    const timer = async () => expect.poll(async () =>
      (await readRunningTimers(s.vaultDir)).map(t => [t.instanceId, t.taskPath])).toEqual([[instanceId, file]])
    await timer()

    // A timer cannot start or restore while held. Model a settings reset on
    // the live row, without seeding or replacing a timer or comment store.
    step("fixture: forget log selection after starting")
    await p.evaluate(async id => {
      const plugin = window.app.plugins.plugins[id] as {
        settings: { folderNames: { log?: string } }; saveSettings(): Promise<void>
      }
      delete plugin.settings.folderNames.log
      await plugin.saveSettings()
    }, PLUGIN_ID)
    await settings(s)
    await row.hover()
    await row.locator(".comment-button").click()
    const panel = p.locator(".taskchute-task-comments-popover")
    const inspectDraft = async (after: "cancel" | "choice") => {
      await waitForTaskListSettled(p)
      await expect.poll(() => rowState(row)).toBe("running")
      await timer()
      await expect(row).toHaveAttribute("data-instance-id", instanceId!)
      const stayedOpen = await input(panel).isVisible()
      record("after " + after, { stayedOpen, sameTimer: true })
      await disk(s, date, "Logs", [])
      if (!stayedOpen) {
        step("reopen same running row")
        await row.hover()
        await row.locator(".comment-button").click()
        await expect(input(panel)).toBeVisible()
      }
      await expect(row).toHaveAttribute("data-instance-id", instanceId!)
      const text = await input(panel).inputValue()
      record("running draft", { after, stayedOpen, sameTimer: true, retained: text === draft, empty: !text, posts: await posts(panel).count() })
      await retained(panel, "C2")
      return stayedOpen
    }
    await input(panel).fill(draft)
    step("cancel")
    await add(panel).click()
    await chooser(p).getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(chooser(p)).toHaveCount(0)
    const openAfterCancel = await inspectDraft("cancel")
    await expect(p.locator(".notice").filter({ hasText: "still in the input" })).toBeVisible()
    await settings(s)
    await disk(s, date, "Logs", [])
    step("choose Logs")
    await add(panel).click()
    await choice(p, "Logs").click()
    await expect(p.locator(".notice").filter({ hasText: "not been added yet" })).toBeVisible()
    await settings(s, "Logs")
    const stayedOpen = await inspectDraft("choice")
    await disk(s, date, "Logs", [])
    step("post")
    await add(panel).click()
    await expect(posts(panel)).toHaveText([draft])
    await expect(input(panel)).toHaveValue("")
    const [posted] = await disk(s, date, "Logs", [draft])
    expect(posted.instanceId).toBe(instanceId)
    await timer()
    step("reopen")
    await s.reopen()
    expect(await start(s)).toBe(date)
    await settings(s, "Logs")
    await timer()
    const restored = taskRow(s.page, file)
    await expect.poll(() => rowState(restored)).toBe("running")
    await expect(restored).toHaveAttribute("data-instance-id", instanceId!)
    await restored.hover()
    await restored.locator(".comment-button").click()
    await expect(posts(s.page.locator(".taskchute-task-comments-popover"))).toHaveText([draft])
    expect(await disk(s, date, "Logs", [draft])).toEqual([posted])
    // Keep the original gate even when reopening recovered the draft.
    expect({ openAfterCancel, openAfterChoice: stayedOpen }, "running comment window closed").toEqual({ openAfterCancel: true, openAfterChoice: true })
  })
})

test.describe("Leaving without a choice", () => {
  test.use({ seedVault: seed })
  // Only persisted posts are gated across close. Reopening a draft is observational.
  test("C6 close and reopen without publishing the draft", async ({ obsidian: s }) => {
    const date = await start(s)
    const panel = await day(s.page)
    await input(panel).fill(draft)
    await add(panel).click()
    await chooser(s.page).getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(chooser(s.page)).toHaveCount(0)
    await retained(panel, "C6")
    await settings(s)
    await disk(s, date, "Log", [])
    await panel.locator(".taskchute-day-comments-window__close").click()
    await expect(panel).toHaveCount(0)
    const observe = async (when: string) => {
      const opened = await day(s.page)
      record("draft", { when, retained: await input(opened).inputValue() === draft })
      await expect(posts(opened)).toHaveCount(0)
      await disk(s, date, "Log", [])
      await settings(s)
    }
    await observe("panel reopened")
    step("reopen")
    await s.reopen()
    expect(await start(s)).toBe(date)
    await observe("Obsidian reopened")
  })
})

test.describe("Ordinary vault", () => {
  test.use({ seedVault: {
    [data]: JSON.stringify({ dayCommentsEnabled: true, projectCommentsEnabled: true, folderNames: { log: "Logs" } }),
    "TaskChute/Logs/second.md": "Second\n",
    "TaskChute/Projects/Course site.md": "---\nstatus: todo\n---\n",
  } })
  // Positive control on 0f080324. Today's list offers editing. The same
  // day's comments on the project's Today tab offer deletion with Undo.
  test("C7 add edit delete and undo each write the same day comment once", async ({ obsidian: s }) => {
    const date = await start(s)
    const p = s.page
    const panel = await day(p)
    await settings(s, "Logs")
    await install(p, "count")
    const edited = "Finish the outline after lunch"
    const count = async (n: number) => {
      const writes = await p.evaluate(() => window.tc554Gate.writes)
      expect(writes).toEqual(Array<string>(n).fill("TaskChute/Logs/" + date.slice(0, 7) + "-state.json"))
      record("writes", { count: writes.length })
    }
    step("add")
    await input(panel).fill(draft)
    await add(panel).click()
    await expect(posts(panel)).toHaveText([draft])
    await expect.poll(async () => (await comments(s, date, "Logs")).map(c => c.text)).toEqual([draft])
    const [{ id }] = await comments(s, date, "Logs")
    expect(id).toBeTruthy()
    await count(1)
    const verify = async (deleted: boolean) => {
      await expect.poll(async () => (await comments(s, date, "Logs")).map(c =>
        [c.id, c.text, c.deletedAt !== undefined])).toEqual([[id, edited, deleted]])
      expect(fs.existsSync(path.join(s.vaultDir, "TaskChute/Log"))).toBe(false)
    }
    step("edit")
    await panel.locator("li").hover()
    await panel.locator(".taskchute-comment-edit").click()
    const editor = panel.locator("li.is-editing textarea")
    // The first animation frame moves the caret to the end. Wait for the
    // editor to receive that focus before replacing the selected text.
    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue(draft)
    await editor.fill(edited)
    await expect(editor).toHaveValue(edited)
    await editor.press("Enter")
    await expect(posts(panel)).toHaveText([edited])
    await verify(false)
    await count(2)
    await panel.locator(".taskchute-day-comments-window__close").click()
    await p.locator(".taskchute-view-root .drawer-toggle").click()
    await p.locator('.navigation-nav-item[data-section="projects"]').click()
    await p.locator(".project-board-card", { hasText: "Course site" }).click()
    await p.locator(".project-screen-frame > .taskchute-day-comments-button").click()
    const today = p.locator(".project-screen-frame > .taskchute-day-comments-window")
    await today.getByRole("button", { name: "Today", exact: true }).click()
    await expect(posts(today)).toHaveText([edited])
    step("delete")
    await today.locator("li").hover()
    await today.locator(".taskchute-comment-delete").click()
    await expect(posts(today)).toHaveCount(0)
    await verify(true)
    await count(3)
    step("undo")
    await p.locator(".taskchute-undo-notice button").click()
    await expect(posts(today)).toHaveText([edited])
    await verify(false)
    await count(4)
    step("reopen")
    await s.reopen()
    expect(await start(s)).toBe(date)
    await settings(s, "Logs")
    await expect(posts(await day(s.page))).toHaveText([edited])
    await verify(false)
  })
})
