import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, readRunningTaskPaths, rowState, taskRow, todayKey } from "../../helpers/aiTask"

// A project's screen (LEV-424): opened from its card, with its tasks in four
// columns. Moving a card starts, stops or undoes the task, as today's list does.

const PROJECTS = "Projects"

async function setUp(page: Page): Promise<void> {
  // Wide enough for all four columns.
  await page.setViewportSize({ width: 1440, height: 900 })
  await seed(page)
  await openScreen(page)
}

async function seed(page: Page): Promise<void> {
  const today = await todayKey(page)
  await page.evaluate(
    async ([id, projects, tasks, day]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
      Object.assign(plugin.settings, {
        projectsFolder: projects,
        projectBoardView: "board",
        goalFeatureEnabled: true,
        goalsFolder: "Goals",
      })
      await plugin.saveSettings()
      const vault = window.app.vault as unknown as {
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      for (const folder of ["Goals", projects, tasks]) await vault.createFolder(folder).catch(() => undefined)
      await vault.create("Goals/Open the school.md", "---\nstatus: in-progress\n---\n## Purpose\nTeach more people\n\n## Success line\n100 students\n")
      await vault.create(`${projects}/Course site.md`, '---\nstatus: todo\ngoal: "[[Goals/Open the school]]"\n---\n')
      const task = (name: string, lines: string) =>
        vault.create(`${tasks}/${name}.md`, `---\ntags:\n  - task\nproject: "[[Course site]]"\n${lines}\n---\n`)
      await task("Write the outline", `target_date: "${day}"`)
      await task("Record the first lesson", 'target_date: "2099-01-05"')
      await task("Answer questions", `isRoutine: true\nroutine_type: daily\nroutine_interval: 1\nroutine_enabled: true\nroutine_start: "2026-01-01"`)
      await task("Check the slides", 'target_date: "2099-01-05"\nparent_task: "[[Record the first lesson]]"')
    },
    [PLUGIN_ID, PROJECTS, TASK_FOLDER, today] as const,
  )
  await page.waitForFunction(
    (paths) => {
      const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
      return paths.every((p) => !!app.metadataCache.getCache(p)?.frontmatter)
    },
    [`${PROJECTS}/Course site.md`, `${TASK_FOLDER}/Check the slides.md`, `${TASK_FOLDER}/Answer questions.md`],
  )
}

async function openScreen(page: Page): Promise<void> {
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  await page.locator(".project-board-card", { hasText: "Course site" }).click()
  await expect(page.locator(".project-screen__title")).toHaveText("📁 Course site")
}

const column = (page: Page, id: string) => page.locator(`.project-screen__cards[data-column="${id}"]`)
const card = (page: Page, name: string) => page.locator(".project-screen__card", { hasText: name })

async function dragTo(page: Page, name: string, to: string): Promise<void> {
  const from = (await card(page, name).boundingBox())!
  const target = (await page.locator(`.project-screen__column[data-column="${to}"]`).boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 })
}

const note = (vaultDir: string, name: string) => fs.readFileSync(path.join(vaultDir, TASK_FOLDER, `${name}.md`), "utf8")

test("the screen is there beside a plugin that adds to the header of every tab", async ({ obsidian }) => {
  const { page } = obsidian
  await seed(page)
  await openTaskChute(page)
  // As Pane Relief and Hover Editor do.
  await page.evaluate(() => {
    type View = { load(): void; headerEl: HTMLElement & { createDiv(options: { cls: string }): HTMLElement } }
    let shared = Object.getPrototypeOf((window.app.workspace as unknown as { getLeavesOfType(type: string): { view: View }[] }).getLeavesOfType("taskchute-view")[0].view) as View
    while (!Object.prototype.hasOwnProperty.call(shared, "addAction")) shared = Object.getPrototypeOf(shared) as View
    const original = Object.getOwnPropertyDescriptor(shared, "load")!.value as (this: View) => void
    shared.load = function (this: View) {
      this.headerEl.createDiv({ cls: "added-by-another-plugin" })
      original.call(this)
    }
  })
  await openScreen(page)
  await expect(column(page, "today").locator(".project-screen__card")).toHaveCount(2)
  await expect(page.locator(".workspace-leaf-content").filter({ has: page.locator(".project-screen") }).locator(".added-by-another-plugin")).toHaveCount(1)
})

test("cards stand where today's list and the records put them, and moving one works its timer", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const today = await todayKey(page)
  await setUp(page)
  const outline = `${TASK_FOLDER}/Write the outline.md`

  await expect(page.locator(".project-screen__goal")).toContainText("🎯 Open the school")
  await expect(page.locator(".project-screen__goal")).toContainText("Teach more people")
  await expect(column(page, "todo").locator(".project-screen__card")).toHaveText([/Record the first lesson.*1\/5.*Subtasks 1/])
  await expect(column(page, "today").locator(".project-screen__card")).toHaveCount(2)
  await expect(column(page, "running")).toHaveText("Drag here")
  await expect(column(page, "done")).toHaveText("Nothing yet.")

  // Today -> In progress -> Done: the timer runs, then stops.
  await dragTo(page, "Write the outline", "running")
  await expect(page.locator('.project-screen__column[data-column="running"]')).toHaveClass(/is-drop-target/)
  await page.mouse.up()
  await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([outline])
  await expect(column(page, "running").locator(".project-screen__card")).toHaveText([/Write the outline.*\d\d:\d\d/])
  await dragTo(page, "Write the outline", "done")
  await page.mouse.up()
  await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([])
  await expect(column(page, "done").locator(".project-screen__card")).toHaveText([/Write the outline.*Started \d\d:\d\d/])

  // Finished, it asks how it went, as today's list does.
  const completion = page.locator(".modal", { has: page.locator(".star-rating") })
  await expect(completion).toBeVisible()
  await completion.locator("button", { hasText: "Cancel" }).click()
  await expect(page.locator(".modal")).toHaveCount(0)

  // Done -> To do: undone, and off today's list for good.
  await dragTo(page, "Write the outline", "todo")
  await page.mouse.up()
  await expect.poll(() => note(vaultDir, "Write the outline")).not.toContain(today)
  await page.waitForTimeout(3000)
  await expect(column(page, "todo").locator(".project-screen__card")).toHaveCount(2)

  // A routine has no "To do" to go to.
  await dragTo(page, "Answer questions", "todo")
  await expect(page.locator('.project-screen__column[data-column="todo"]')).toHaveClass(/is-refused/)
  await expect(page.locator(".project-screen__refusal")).toHaveText("Not for a routine")
  await page.mouse.up()
  await expect(page.locator(".notice", { hasText: "A routine cannot be put back" })).toBeVisible()
  await expect(column(page, "today").locator(".project-screen__card")).toHaveText([/Answer questions/])
  await expect(page.locator(".project-screen__refusal")).toHaveCount(0)

  // The drops opened nothing.
  await expect(page.locator(".modal")).toHaveCount(0)
  expect(await page.evaluate(() => window.app.workspace.getLeavesOfType("markdown").length)).toBe(0)
})

test("a task that was not timed is done with the times given", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await setUp(page)
  await dragTo(page, "Record the first lesson", "done")
  await page.mouse.up()
  const modal = page.locator(".task-times-modal")
  await expect(modal).toContainText('"Record the first lesson" was not timed.')
  // Cancelled, it stays where it was.
  await modal.locator("button", { hasText: "Cancel" }).click()
  await expect(column(page, "todo").locator(".project-screen__card")).toHaveCount(1)

  await dragTo(page, "Record the first lesson", "done")
  await page.mouse.up()
  await modal.locator('input[type="time"]').first().fill("00:00")
  await modal.locator('input[type="time"]').nth(1).fill("00:01")
  await modal.locator("button", { hasText: "Mark as done" }).click()
  await expect(modal).toHaveCount(0)
  await expect(column(page, "done").locator(".project-screen__card")).toHaveText([/Record the first lesson.*Started 00:00/])
  expect(note(vaultDir, "Record the first lesson")).not.toContain("2099")

  // Today's list has it done too, and the screen is the same tab when opened again.
  await openTaskChute(page)
  await expect.poll(() => rowState(taskRow(page, `${TASK_FOLDER}/Record the first lesson.md`))).toBe("done")
})

test("a card opens on its state, its note and its comments", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await seed(page)
  const outline = `${TASK_FOLDER}/Write the outline.md`
  fs.appendFileSync(path.join(vaultDir, outline), "\nStart from the **questions** people ask.\n")
  await openScreen(page)
  await card(page, "Write the outline").click()
  const dialog = page.locator(".task-card-dialog")
  await expect(dialog.locator(".task-card-dialog__body strong")).toHaveText("questions")
  const input = dialog.locator(".taskchute-comment-input")
  await expect(input).toHaveCount(0)

  // Its state works its timer. Comments are written while it runs.
  await dialog.locator("select").selectOption("running")
  await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([outline])
  await expect(dialog.locator(".task-card-dialog__record")).toContainText(/StartedToday \d\d:\d\dElapsed00:0[1-9]/)
  await input.fill("Three parts are enough")
  await dialog.locator(".taskchute-comment-composer__add").click()
  await expect(dialog.locator(".taskchute-comment-list > li")).toHaveText([/Three parts are enough/])
  await expect(card(page, "Write the outline")).toContainText("💬 1")
  await expect.poll(() => fs.readFileSync(path.join(vaultDir, PROJECTS, "Course site.md"), "utf8")).toContain("Three parts are enough")

  // Deleted, it can be brought back.
  await dialog.locator(".taskchute-comment-list > li").hover()
  await dialog.locator(".taskchute-comment-actions button").click()
  await expect(dialog.locator(".taskchute-comment-list > li")).toHaveCount(0)
  await page.locator(".taskchute-undo-notice button").click()
  await expect(dialog.locator(".taskchute-comment-list > li")).toHaveCount(1)

  // Done, it asks how it went; what is written there is shown and can be changed.
  await dialog.locator("select").selectOption("done")
  const completion = page.locator(".modal", { has: page.locator(".star-rating") })
  await expect(completion).toContainText("Three parts are enough")
  await completion.locator("textarea").last().fill("Went quickly")
  await completion.locator("button", { hasText: "Save" }).click()
  await expect(completion).toHaveCount(0)
  await expect(dialog.locator(".task-card-dialog__completion")).toContainText("Went quickly")
  // One minute where the clock turned to the next one meanwhile.
  await expect(dialog.locator(".task-card-dialog__record")).toContainText(/Time spent[01] min/)
  await expect(input).toHaveCount(0)
  await expect(card(page, "Write the outline")).toContainText("💬 2")
  await dialog.locator('.task-card-dialog__completion button').click()
  await expect(completion.locator("textarea").last()).toHaveValue("Went quickly")
  await completion.locator("button", { hasText: "Cancel" }).click()

  await dialog.locator("button", { hasText: "Open note" }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (window.app.workspace as unknown as { getActiveFile(): { path: string } | null }).getActiveFile()?.path)).toBe(outline)
})

test("a card put back can be returned with its timer or what was written about it", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  const today = await todayKey(page)
  await setUp(page)
  const outline = `${TASK_FOLDER}/Write the outline.md`
  const undo = page.locator(".taskchute-undo-notice", { hasText: "Write the outline" }).locator("button")
  const move = async (to: string) => {
    await dragTo(page, "Write the outline", to)
    await page.mouse.up()
  }

  // Running -> To do, and back: the timer goes on from its own start.
  await move("running")
  await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([outline])
  await page.waitForTimeout(3000)
  await move("todo")
  await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([])
  await expect.poll(() => note(vaultDir, "Write the outline")).not.toContain(today)
  await undo.click()
  await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([outline])
  await expect.poll(() => note(vaultDir, "Write the outline")).toContain(today)
  await expect(column(page, "running").locator(".project-screen__card")).toHaveText([/Write the outline.*00:(0[3-9]|[1-5]\d)/])

  // Done -> To do, and back: what was written when it was done is there again.
  await move("done")
  const completion = page.locator(".modal", { has: page.locator(".star-rating") })
  await completion.locator(".star").nth(3).click()
  await completion.locator("textarea").last().fill("Went quickly")
  await completion.locator("button", { hasText: "Save" }).click()
  await expect(card(page, "Write the outline")).toContainText("💬 1")
  await move("todo")
  await expect(column(page, "todo").locator(".project-screen__card")).toHaveCount(2)
  await expect(card(page, "Write the outline")).not.toContainText("💬")
  await undo.click()
  await expect(column(page, "done").locator(".project-screen__card")).toHaveText([/Write the outline.*💬 1/])
  await card(page, "Write the outline").click()
  await expect(page.locator(".task-card-dialog__completion")).toContainText("Went quickly")
  await expect(page.locator(".task-card-dialog__stars > .is-filled")).toHaveCount(4)
  await page.keyboard.press("Escape")
  await openTaskChute(page)
  await expect.poll(() => rowState(taskRow(page, outline))).toBe("done")
})

test("the round button opens the comments on the project, and today's", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await page.setViewportSize({ width: 1440, height: 900 })
  await seed(page)
  const projectNote = path.join(vaultDir, PROJECTS, "Course site.md")
  fs.appendFileSync(projectNote, "\n## Log\n- [[2026-01-05]]\n    - 💬 18:10 Opens on 1/31\n")
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
    plugin.settings.projectCommentsEnabled = true
    plugin.settings.dayCommentsEnabled = true
    await plugin.saveSettings()
  }, PLUGIN_ID)
  await openScreen(page)
  const button = page.locator(".project-screen-frame > .taskchute-day-comments-button")
  const comments = page.locator(".project-screen-frame > .taskchute-day-comments-window")
  await button.click()
  await expect(comments.locator(".taskchute-comment-list > li")).toHaveText([/18:10.*Opens on 1\/31/])
  await comments.locator("textarea").fill("Three fields at most")
  await page.keyboard.press("Enter")
  await expect(comments.locator(".taskchute-comment-list > li")).toHaveCount(2)
  await expect(comments.locator(".project-screen__comments-day").last()).toContainText("Today")
  expect(fs.readFileSync(projectNote, "utf8")).toMatch(/💬 \d\d:\d\d Three fields at most/)

  // Deleted, it can be brought back.
  await comments.locator(".taskchute-comment-list > li").last().hover()
  await comments.locator(".taskchute-comment-actions button").last().click()
  await expect(comments.locator(".taskchute-comment-list > li")).toHaveCount(1)
  await page.locator(".taskchute-undo-notice button").click()
  await expect(comments.locator(".taskchute-comment-list > li")).toHaveCount(2)

  // What a task was done with is among them, and opens the task.
  await button.click()
  await expect(comments).toHaveCount(0)
  await dragTo(page, "Record the first lesson", "done")
  await page.mouse.up()
  const times = page.locator(".task-times-modal")
  await times.locator('input[type="time"]').first().fill("00:00")
  await times.locator('input[type="time"]').nth(1).fill("00:01")
  await times.locator("button", { hasText: "Mark as done" }).click()
  await card(page, "Record the first lesson").click()
  await page.locator(".task-card-dialog button", { hasText: "Write a comment" }).click()
  const completion = page.locator(".modal", { has: page.locator(".star-rating") })
  await completion.locator("textarea").last().fill("One take")
  await completion.locator("button", { hasText: "Save" }).click()
  await expect(completion).toHaveCount(0)
  await page.keyboard.press("Escape")
  await button.click()
  const about = comments.locator(".taskchute-comment-about")
  await expect(about).toHaveText('When "Record the first lesson" was done')
  await about.click()
  await expect(page.locator(".task-card-dialog")).toContainText("One take")
  await page.keyboard.press("Escape")
  await expect(page.locator(".task-card-dialog")).toHaveCount(0)
  await expect(comments).toBeVisible()

  // Today's are those of today's list.
  await comments.locator("button", { hasText: "Today" }).click()
  await expect(comments).toContainText("No comments for this day yet")
  await comments.locator("textarea").fill("Slept well")
  await page.keyboard.press("Enter")
  await expect(comments.locator(".taskchute-comment-list > li")).toHaveText([/Slept well/])
  await page.keyboard.press("Escape")
  await expect(comments).toHaveCount(0)
  await openTaskChute(page)
  await page.locator(".taskchute-view-root .taskchute-day-comments-button").click()
  await expect(page.locator(".taskchute-view-root .taskchute-day-comments-window")).toContainText("Slept well")
})

test("the materials are the files that go with the project, the pinned ones on top", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await seed(page)
  const projectNote = path.join(vaultDir, PROJECTS, "Course site.md")
  await page.evaluate(
    async ([projects, tasks]) => {
      const vault = window.app.vault as unknown as {
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
        adapter: { append(path: string, data: string): Promise<void> }
      }
      await vault.createFolder("Docs").catch(() => undefined)
      await vault.create("Docs/How to run it.md", "Steps\n")
      await vault.create("Docs/form.html", "<form></form>\n")
      await vault.create("Docs/draft.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>\n")
      await vault.create("Docs/Meeting.md", "On [[Course site]]\n")
      await vault.adapter.append(`${projects}/Course site.md`, "\nSee [[How to run it]] and [[Open the school]].\n")
      await vault.adapter.append(`${tasks}/Write the outline.md`, "\n![[draft.svg]]\n")
      await vault.adapter.append(`${tasks}/Check the slides.md`, "\n[[form.html]]\n")
    },
    [PROJECTS, TASK_FOLDER] as const,
  )
  await openScreen(page)
  await expect(page.locator(".project-materials")).toBeHidden()
  await page.locator('.project-screen__tabs [data-tab="materials"]').click()
  await expect(page.locator(".project-screen__board")).toBeHidden()

  // Those of a subtask too; the goal and the tasks themselves are not materials.
  const row = (name: string) => page.locator(".project-materials__row", { hasText: name })
  await expect(page.locator(".project-materials__row")).toHaveCount(4)
  await expect(row("How to run it")).toContainText("DocsProject note · Link")
  await expect(row("draft.svg")).toContainText("DocsWrite the outline · Embedded")
  await expect(row("form.html")).toContainText("DocsCheck the slides · Link")
  await expect(row("Meeting")).toContainText("DocsProject note · Links here")
  await expect(page.locator(".project-materials__day")).toHaveText(["Today"])

  // Pinned, it goes on top, and the project note keeps it.
  await row("form.html").hover()
  await row("form.html").locator(".project-materials__pin").click()
  await expect(page.locator(".project-materials__day")).toHaveText(["Pinned", "Today"])
  await expect(page.locator(".project-materials__row").first()).toContainText("form.html")
  expect(fs.readFileSync(projectNote, "utf8")).toMatch(/pinned:\n\s*- "?\[\[Docs\/form\.html\]\]/)

  // One kind at a time.
  await page.locator(".project-materials__header button").click()
  await page.locator(".menu-item", { hasText: "Images and files" }).click()
  await expect(page.locator(".project-materials__row")).toHaveCount(2)
  await expect(page.locator(".project-materials__count")).toHaveText("2")
  await page.locator(".project-materials__header button").click()
  await page.locator(".menu-item", { hasText: "All" }).click()

  // A new link shows without reading again by hand.
  await page.evaluate(async (projects) => {
    const vault = window.app.vault as unknown as {
      create(path: string, data: string): Promise<unknown>
      adapter: { append(path: string, data: string): Promise<void> }
    }
    await vault.create("Docs/Prices.md", "10\n")
    await vault.adapter.append(`${projects}/Course site.md`, "\n[[Prices]]\n")
  }, PROJECTS)
  await expect(row("Prices")).toContainText("Project note · Link")

  await row("form.html").hover()
  await row("form.html").locator(".project-materials__pin").click()
  await expect(page.locator(".project-materials__day")).toHaveText(["Today"])
  // Obsidian has no view for this one: its app opens it, and no empty tab stays.
  await row("form.html").locator(".project-materials__open").click()
  await page.waitForTimeout(1000)
  expect(await page.evaluate(() => window.app.workspace.getLeavesOfType("empty").length)).toBe(0)
  await expect(page.locator(".project-materials")).toBeVisible()
  await row("How to run it").locator(".project-materials__open").click()
  await expect.poll(() => page.evaluate(() => (window.app.workspace as unknown as { getActiveFile(): { path: string } | null }).getActiveFile()?.path)).toBe("Docs/How to run it.md")
})

test("a link in the note opens from the card", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await seed(page)
  fs.appendFileSync(path.join(vaultDir, TASK_FOLDER, "Write the outline.md"), "\nFor [[Open the school]].\n")
  await openScreen(page)
  await card(page, "Write the outline").click()
  await page.locator(".task-card-dialog a.internal-link").click()
  await expect(page.locator(".task-card-dialog")).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (window.app.workspace as unknown as { getActiveFile(): { path: string } | null }).getActiveFile()?.path)).toBe("Goals/Open the school.md")
})

test("in a narrow pane the columns scroll, also under a card that is held at the edge", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await setUp(page)
  await page.setViewportSize({ width: 900, height: 800 })
  const board = page.locator(".project-screen__board")
  const { left, right } = await board.evaluate((el) => el.getBoundingClientRect())
  expect(right - left).toBeLessThan(960)
  const columns = page.locator(".project-screen__column")
  await expect(columns).toHaveCount(4)
  for (const box of await columns.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))) {
    expect(box.width).toBeGreaterThanOrEqual(240)
  }

  const from = (await card(page, "Write the outline").boundingBox())!
  const middle = from.y + from.height / 2
  await page.mouse.move(from.x + 40, middle)
  await page.mouse.down()
  await page.mouse.move(right - 10, middle, { steps: 10 })
  await expect.poll(() => board.evaluate((el) => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThan(2)
  await expect(page.locator('.project-screen__column[data-column="done"]')).toHaveClass(/is-drop-target/)
  const running = (await page.locator('.project-screen__column[data-column="running"]').boundingBox())!
  await page.mouse.move(running.x + running.width / 2, middle, { steps: 5 })
  await page.mouse.up()
  await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([`${TASK_FOLDER}/Write the outline.md`])
  await page.screenshot({ path: test.info().outputPath("narrow.png") })
})

test("on a phone a card moves by its grip, held with a finger", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await seed(page)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setDeviceMetricsOverride", { mobile: true, width: 412, height: 916, deviceScaleFactor: 1 })
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })
  await page.evaluate(() => {
    ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
  })
  await expect(page.locator("body")).toHaveClass(/is-phone/)
  await page.waitForFunction((id) => window.app.workspace.layoutReady && !!window.app.plugins.plugins[id], PLUGIN_ID)
  await openScreen(page)

  // The columns are one under another; the grip is always there.
  const grip = card(page, "Write the outline").locator(".project-board-card__grip")
  await expect(grip).toHaveCSS("opacity", "0.6")
  const from = (await grip.boundingBox())!
  const to = (await page.locator('.project-screen__column[data-column="running"]').boundingBox())!
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 }
  const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] })
  for (let step = 1; step <= 10; step += 1) {
    const at = (a: number, b: number) => a + ((b - a) * step) / 10
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at(start.x, end.x), y: at(start.y, end.y) }] })
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  await expect.poll(() => readRunningTaskPaths(vaultDir)).toEqual([`${TASK_FOLDER}/Write the outline.md`])
})
