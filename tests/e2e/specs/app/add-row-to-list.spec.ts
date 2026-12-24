import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

// LEV-677: the button that adds one more item is drawn as the next row of the
// list above it, in the Actions dialog, the recipe editor and the project
// board. What is checked is where the boxes are in the real app.

const PROJECTS = "Projects"
const TASK = `${TASK_FOLDER}/Stand-up.md`
const BUSY = Array.from({ length: 12 }, (_, i) => `Running ${String(i + 1).padStart(2, "0")}`)

const recipe = [
  "---",
  "taskchute_recipe: true",
  "taskchute_recipe_version: 2",
  "title: Weekly review",
  "---",
  "<!-- taskchute-recipe:goal:start -->",
  "<!-- taskchute-recipe:goal:end -->",
  "<!-- taskchute-recipe:checklist:start -->",
  "- [ ] Look back <!-- taskchute-step-id: step-1 -->",
  "- [ ] Plan ahead <!-- taskchute-step-id: step-2 -->",
  "<!-- taskchute-recipe:checklist:end -->",
  "<!-- taskchute-recipe:quality-checklist:start -->",
  "<!-- taskchute-recipe:quality-checklist:end -->",
  "<!-- taskchute-recipe:constraints:start -->",
  "<!-- taskchute-recipe:constraints:end -->",
].join("\n")

async function seed(page: Page): Promise<void> {
  await page.evaluate(
    ([id, projects]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.recipeFeatureEnabled = true
      plugin.settings.projectsFolder = projects
      plugin.settings.projectBoardView = "board"
    },
    [PLUGIN_ID, PROJECTS] as const,
  )
  const project = (status: string, order: number) => `---\nstatus: ${status}\norder: ${order}\n---\n`
  await createNotes(page, {
    [TASK]: [
      "---",
      "tags:",
      "  - task",
      `target_date: "${await todayKey(page)}"`,
      "task_actions:",
      "  - type: open_url",
      "    url: https://example.com/one",
      "  - type: open_url",
      "    url: https://example.com/two",
      "---",
      "",
    ].join("\n"),
    [`${PROJECTS}/Course site.md`]: project("todo", 1),
    [`${PROJECTS}/Newsletter.md`]: project("todo", 2),
    ...Object.fromEntries(BUSY.map((name, i) => [`${PROJECTS}/${name}.md`, project("in-progress", i + 1)])),
  })
  await openTaskChute(page)
}

async function openSection(page: Page, section: "projects" | "recipes"): Promise<void> {
  await page.locator(".taskchute-view-root .drawer-toggle").click()
  await page.locator(`.navigation-nav-item[data-section="${section}"]`).click()
}

async function openActions(page: Page): Promise<Locator> {
  await taskRow(page, TASK).locator(".task-actions-badge").click()
  const modal = page.locator(".modal.task-actions-modal")
  await expect(modal.locator(".task-actions-row")).toHaveCount(2)
  return modal
}

async function openRecipe(page: Page): Promise<Locator> {
  await openSection(page, "recipes")
  await page.locator(".recipe-card-edit-button").click()
  const modal = page.locator(".modal.recipe-modal-content")
  await expect(modal.locator(".recipe-step-input")).toHaveCount(2)
  return modal
}

interface Box { left: number; right: number; top: number; bottom: number; height: number }

async function box(target: Locator): Promise<Box> {
  // A dialog slides into place on a phone: wait until nothing around it moves.
  await target.click({ trial: true })
  return target.evaluate((el) => {
    const { left, right, top, bottom, height } = el.getBoundingClientRect()
    return { left, right, top, bottom, height }
  })
}

const near = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1)

/** The room between a button and the edges that would cut its focus ring (2px, 2px out). */
function roomForRing(button: Locator): Promise<number> {
  return button.evaluate((el) => {
    el.scrollIntoView({ block: "nearest" })
    const own = el.getBoundingClientRect()
    let room = Infinity
    for (let outer = el.parentElement; outer; outer = outer.parentElement) {
      const style = getComputedStyle(outer)
      if (style.overflowX === "visible" && style.overflowY === "visible") continue
      const rect = outer.getBoundingClientRect()
      const left = rect.left + outer.clientLeft
      const top = rect.top + outer.clientTop
      room = Math.min(room, own.left - left, left + outer.clientWidth - own.right, own.top - top, top + outer.clientHeight - own.bottom)
    }
    return room
  })
}

async function expectRing(page: Page, button: Locator): Promise<void> {
  expect(await roomForRing(button)).toBeGreaterThanOrEqual(3.5)
  // A key first, so that the focus counts as the keyboard's.
  await page.keyboard.press("Shift")
  await button.focus()
  await expect(button).toHaveCSS("outline-style", "solid")
  await expect(button).toHaveCSS("outline-width", "2px")
  await expect(button).toHaveCSS("outline-offset", "2px")
}

async function expectActionsLineUp(modal: Locator): Promise<void> {
  const add = await box(modal.locator(".taskchute-add-row"))
  const row = await box(modal.locator(".task-actions-row").last())
  near(add.left, row.left)
  near(add.right, row.right - 30)
  near(add.height, (await box(modal.locator(".task-actions-url").last())).height)
  near(add.top - row.bottom, 6)
}

async function expectStepsLineUp(modal: Locator): Promise<void> {
  const add = await box(modal.locator(".recipe-steps-group > .taskchute-add-row"))
  const input = await box(modal.locator(".recipe-step-input").last())
  near(add.left, input.left)
  near(add.right, input.right)
  near(add.height, input.height)
  near(add.top - input.bottom, 8)
}

test.describe("Add one more item to a list", () => {
  test.use({ seedVault: { "TaskChute/Recipes/Weekly review.md": recipe } })

  test("the add button lines up with the rows above it in the Actions dialog and in the recipe editor", async ({ obsidian }) => {
    const { page } = obsidian
    await page.setViewportSize({ width: 1360, height: 860 })
    await seed(page)

    const actions = await openActions(page)
    await expectActionsLineUp(actions)
    const remove = await box(actions.locator(".taskchute-remove-row").first())
    near(remove.height, 24)
    near(remove.right - remove.left, 24)
    await expectRing(page, actions.locator(".taskchute-add-row"))
    await expectRing(page, actions.locator(".taskchute-remove-row").first())
    await expectRing(page, actions.getByRole("button", { name: "Save" }))
    await page.keyboard.press("Escape")

    const editor = await openRecipe(page)
    await expectStepsLineUp(editor)
    await expectRing(page, editor.locator(".recipe-steps-group > .taskchute-add-row"))
    await expectRing(page, editor.locator(".taskchute-remove-row").first())
  })

  test("in a column of the project board it comes right under the last card, and stays in sight when the cards do not fit", async ({ obsidian }) => {
    const { page } = obsidian
    await page.setViewportSize({ width: 1360, height: 600 })
    await seed(page)
    await openSection(page, "projects")
    const column = (id: string) => page.locator(`.project-board-column[data-status="${id}"]`)
    const add = (id: string) => column(id).locator(".taskchute-add-row")

    const cards = column("todo").locator(".project-board-card")
    await expect(cards).toHaveCount(2)
    const [first, last, button] = [await box(cards.first()), await box(cards.last()), await box(add("todo"))]
    near(button.left, last.left)
    near(button.right, last.right)
    near(button.height, last.height)
    near(button.top - last.bottom, last.top - first.bottom)
    // An empty column starts on the same line as the others.
    near((await box(add("done"))).top, first.top)

    // Ten cards and "Load more": the cards scroll, the button does not.
    const list = column("in-progress").locator(".project-board-column__cards")
    expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0)
    const before = await box(add("in-progress"))
    near(before.left, (await box(list.locator(".project-board-card").first())).left)
    const inColumn = await column("in-progress").evaluate((el) => el.getBoundingClientRect().bottom)
    expect(before.bottom).toBeLessThan(inColumn)
    expect(inColumn).toBeLessThanOrEqual(600)
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
    near((await box(add("in-progress"))).top, before.top)
    await expect(list.locator(".project-board-column__load-more")).toBeInViewport()

    await expectRing(page, add("todo"))
    await expectRing(page, cards.first())
  })

  test("a project card can be dropped anywhere in a column: an empty one, under its last card, and on the add button", async ({ obsidian }) => {
    const { page } = obsidian
    await page.setViewportSize({ width: 1360, height: 860 })
    await seed(page)
    await openSection(page, "projects")
    const column = (id: string) => page.locator(`.project-board-column[data-status="${id}"]`)
    const add = (id: string) => column(id).locator(".taskchute-add-row")
    const cards = (id: string) => column(id).locator(".project-board-card")
    await expect(cards("todo")).toHaveCount(2)

    async function hold(name: string, x: number, y: number): Promise<void> {
      const title = (await page.locator(".project-board-card", { hasText: name }).locator(".project-board-card__title").boundingBox())!
      await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2)
      await page.mouse.down()
      await page.mouse.move(x, y, { steps: 12 })
    }
    /** The middle of the space between the add button and the column's foot. */
    async function under(id: string): Promise<[number, number]> {
      const button = await box(add(id))
      const foot = await column(id).evaluate((el) => el.getBoundingClientRect().bottom)
      expect(foot - button.bottom).toBeGreaterThan(40)
      return [(button.left + button.right) / 2, (button.bottom + foot) / 2]
    }
    const on = async (id: string): Promise<[number, number]> => {
      const button = await box(add(id))
      return [(button.left + button.right) / 2, (button.top + button.bottom) / 2]
    }

    // Into the space of an empty column, which shows where the card goes.
    const still = (await box(add("done"))).top
    await hold("Course site", ...(await under("done")))
    const empty = column("done").locator(".project-board-column__cards--drop-target-empty")
    await expect(empty).toHaveCSS("overflow-y", "visible")
    near(await add("done").evaluate((el) => el.getBoundingClientRect().top), still)
    await page.mouse.up()
    await expect(cards("done")).toHaveText([/Course site/])

    // Under the last card.
    await hold("Newsletter", ...(await under("done")))
    await expect(cards("done").last()).toHaveClass(/project-board-card--drop-after/)
    expect(await column("done").locator(".project-board-column__cards").evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
    await page.mouse.up()
    await expect(cards("done")).toHaveText([/Course site/, /Newsletter/])

    // On the button itself, which does not take it as a press.
    await hold("Course site", ...(await on("todo")))
    await page.mouse.up()
    await expect(cards("todo")).toHaveText([/Course site/])
    await hold("Newsletter", ...(await on("todo")))
    await page.mouse.up()
    await expect(cards("todo")).toHaveText([/Course site/, /Newsletter/])
    await expect(page.locator(".modal")).toHaveCount(0)
    await expect
      .poll(() =>
        page.evaluate((path) => {
          const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } }
          return app.metadataCache.getCache(path)?.frontmatter?.status
        }, `${PROJECTS}/Newsletter.md`),
      )
      .toBe("todo")

    // A column whose cards do not fit: its own ends, not the cards out of sight behind the button and the heading.
    await page.setViewportSize({ width: 1360, height: 600 })
    const list = column("in-progress").locator(".project-board-column__cards")
    const room = () => list.evaluate((el) => el.scrollHeight - el.clientHeight)
    /** The mark is a line 3px to 5px outside its card: is all of it inside the list? */
    const markInSight = (card: Locator) =>
      card.evaluate((el) => {
        const own = el.getBoundingClientRect()
        const seen = el.parentElement!.getBoundingClientRect()
        const before = el.classList.contains("project-board-card--drop-before")
        const [top, bottom] = before ? [own.top - 5, own.top - 3] : [own.bottom + 3, own.bottom + 5]
        return top >= seen.top && bottom <= seen.bottom
      })
    await expect.poll(room).toBeGreaterThan(0)
    await hold("Newsletter", ...(await on("in-progress")))
    await expect(cards("in-progress").last()).toHaveText(/Running 10/)
    await expect(cards("in-progress").last()).toHaveClass(/project-board-card--drop-after/)
    expect(await markInSight(cards("in-progress").last())).toBe(true)
    await page.mouse.up()
    await expect(cards("todo")).toHaveText([/Course site/])
    // "Load more" shows ten: the card is right after them.
    await list.locator(".project-board-column__load-more").click()
    await expect(cards("in-progress")).toHaveCount(13)
    await expect(cards("in-progress").nth(10)).toHaveText(/Newsletter/)

    await list.evaluate((el) => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2 })
    const heading = (await column("in-progress").locator(".project-board-column__header").boundingBox())!
    await hold("Course site", heading.x + heading.width / 2, heading.y + heading.height / 2)
    await expect(cards("in-progress").first()).toHaveClass(/project-board-card--drop-before/)
    expect(await markInSight(cards("in-progress").first())).toBe(true)
    await page.mouse.up()
    await expect(cards("in-progress").first()).toHaveText(/Course site/)
    await expect(cards("in-progress")).toHaveCount(14)
  })

  test("nothing runs off the side on a phone, and the × keeps a finger's size", async ({ obsidian }) => {
    const { page } = obsidian
    await page.setViewportSize({ width: 390, height: 844 })
    await page.evaluate(() => {
      ;(window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true)
    })
    await expect(page.locator("body")).toHaveClass(/is-phone/)
    await page.waitForFunction(
      (id) =>
        window.app?.workspace?.layoutReady &&
        !!(window.app.plugins?.plugins[id] as { settings?: unknown } | undefined)?.settings,
      PLUGIN_ID,
    )
    await seed(page)
    const fits = async (outer: Locator, inner: Locator) => {
      expect(await outer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      for (const item of await inner.all()) {
        const at = await box(item)
        expect(at.left).toBeGreaterThanOrEqual(0)
        expect(at.right).toBeLessThanOrEqual(390)
      }
    }
    const buttons = ".taskchute-add-row, .taskchute-remove-row"

    const actions = await openActions(page)
    await expectActionsLineUp(actions)
    await fits(actions.locator(".modal-content"), actions.locator(buttons))
    await actions.getByRole("button", { name: "Cancel" }).click()
    await expect(actions).toHaveCount(0)

    await openSection(page, "recipes")
    const list = page.locator(".modal.recipe-modal-content")
    const create = list.getByRole("button", { name: "Create recipe" })
    await fits(list.locator(".modal-content"), create)
    // Its words are on one line and whole.
    expect(await create.evaluate((el) => {
      const words = document.createRange()
      words.selectNodeContents(el)
      return words.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth
    })).toBe(true)
    await list.locator(".recipe-card-edit-button").click()
    await expectStepsLineUp(list)
    await fits(list.locator(".modal-content"), list.locator(buttons))
    const remove = list.locator(".recipe-step-row .taskchute-remove-row").first()
    await remove.scrollIntoViewIfNeeded()
    // It was 34px wide and as high as the input.
    expect(await remove.evaluate((el) => {
      const own = el.getBoundingClientRect()
      const high = el.parentElement!.getBoundingClientRect().height / 2 - 1
      const [x, y] = [(own.left + own.right) / 2, (own.top + own.bottom) / 2]
      return [[-16, 0], [16, 0], [0, -high], [0, high]].every(([dx, dy]) => el.contains(document.elementFromPoint(x + dx, y + dy)))
    })).toBe(true)
    await list.getByRole("button", { name: "Cancel" }).click()
    await page.keyboard.press("Escape")
    await expect(list).toHaveCount(0)

    await openSection(page, "projects")
    const board = page.locator(".project-board-view")
    await expect(board.locator(".project-board-column")).toHaveCount(3)
    await fits(board, board.locator(".taskchute-add-row"))
  })
})
