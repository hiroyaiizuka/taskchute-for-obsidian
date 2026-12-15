import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"

// A project card moves by the grip at its left, with a mouse as with a finger
// (Pointer Events: the HTML5 drag never starts on an iPhone or iPad). A click
// elsewhere on the card still opens the project.

const PROJECTS = "Projects"

async function setUp(page: Page): Promise<void> {
  await page.evaluate(
    async ([id, projects]) => {
      const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
      plugin.settings.projectsFolder = projects
      plugin.settings.projectBoardView = "board"
      const vault = window.app.vault as unknown as {
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      await vault.createFolder(projects).catch(() => undefined)
      await vault.create(`${projects}/Course site.md`, "---\nstatus: todo\norder: 1\n---\n")
      await vault.create(`${projects}/Newsletter.md`, "---\nstatus: todo\norder: 2\n---\n")
      await vault.create(`${projects}/Podcast.md`, "---\nstatus: in-progress\norder: 1\n---\n")
    },
    [PLUGIN_ID, PROJECTS] as const,
  )
  await page.waitForFunction(
    (paths) => {
      const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
      return paths.every((p) => !!app.metadataCache.getCache(p)?.frontmatter)
    },
    [`${PROJECTS}/Course site.md`, `${PROJECTS}/Newsletter.md`, `${PROJECTS}/Podcast.md`],
  )
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
  await expect(page.locator(".project-board-card")).toHaveCount(3)
}

function status(page: Page, name: string): Promise<unknown> {
  return page.evaluate((path) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } }
    return app.metadataCache.getCache(path)?.frontmatter?.status
  }, `${PROJECTS}/${name}.md`)
}

test("a project card moves to another column by its grip, and with a mouse by the card itself", async ({ obsidian }) => {
  const { page } = obsidian
  await setUp(page)
  const card = (name: string) => page.locator(".project-board-card", { hasText: name })
  const column = (id: string) => page.locator(`.project-board-column[data-status="${id}"] .project-board-column__cards`)

  // With a mouse the grip (for a finger) stays hidden even on hover; the card drags from where it sits.
  await card("Course site").hover()
  await expect(card("Course site").locator(".project-board-card__grip")).toHaveCSS("visibility", "hidden")

  // Dragged from the grip's place onto the "In progress" column, below Podcast.
  const from = (await card("Course site").locator(".project-board-card__grip").boundingBox())!
  const to = (await card("Podcast").boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * 0.9, { steps: 12 })
  await expect(card("Podcast")).toHaveClass(/project-board-card--drop-after/)
  await page.mouse.up()
  await expect.poll(() => status(page, "Course site")).toBe("in-progress")
  await expect(column("in-progress").locator(".project-board-card")).toHaveText([/Podcast/, /Course site/])
  // The drop opened nothing.
  await expect(page.locator(".modal")).toHaveCount(0)

  // With a mouse the card itself drags too, and the drop opens nothing.
  const name = (await card("Newsletter").locator(".project-board-card__title").boundingBox())!
  const target = (await card("Podcast").boundingBox())!
  await page.mouse.move(name.x + name.width / 2, name.y + name.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height * 0.1, { steps: 12 })
  await expect(card("Podcast")).toHaveClass(/project-board-card--drop-before/)
  await page.mouse.up()
  await expect.poll(() => status(page, "Newsletter")).toBe("in-progress")
  await expect(page.locator(".modal")).toHaveCount(0)
})
