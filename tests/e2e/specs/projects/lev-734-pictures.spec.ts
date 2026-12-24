import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, activateProLicense, openTaskChute } from "../../helpers/aiTask"

// Pictures for the pull request (branch ci/lev-734-edit-keeps-agents only). Checks nothing.

const OUT = process.env.PICTURES ?? path.join(process.cwd(), "e2e-results", "pictures")
const ROOMS = "TaskChute/AI/Projects"
const AGENTS = `${ROOMS}/Site/AGENTS.md`
const FIRST = "Rule one.\n"
const OUTSIDE = "Rule one.\nRule two, written on another device.\n"

test.use({
  seedVault: {
    "Projects/Site.md": `---\nstatus: todo\nai_instructions: "[[${ROOMS}/Site/AGENTS]]"\n---\n`,
    [AGENTS]: FIRST,
    [`${ROOMS}/Site/CLAUDE.md`]: "@AGENTS.md\n",
    [`${ROOMS}/Site/MEMORY.md`]: "",
    [`${ROOMS}/Site/sources`]: null,
  },
})

async function openBoard(page: Page): Promise<void> {
  await activateProLicense(page)
  await page.evaluate((id) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
    plugin.settings.projectsFolder = "Projects"
  }, PLUGIN_ID)
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="projects"]').click()
}

async function openEdit(page: Page): Promise<void> {
  await page.locator(".project-board-card", { hasText: "Site" }).locator(".project-board-card__menu").click()
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  await expect(page.locator(".modal.project-edit-modal")).toBeVisible()
}

async function picture(page: Page, name: string): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true })
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(OUT, `${name}.png`) })
}

test("picture: Save after a change elsewhere", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await openBoard(page)
  await openEdit(page)
  fs.writeFileSync(path.join(vaultDir, AGENTS), OUTSIDE)
  await page.waitForTimeout(2_000)
  await page.locator(".project-instructions-input").fill("Rule one, clearer.")
  await page.locator(".project-edit-modal").getByRole("button", { name: "Save", exact: true }).click()
  await picture(page, "save")
  if ((await page.locator(".project-edit-modal").count()) === 0) await openEdit(page)
  await picture(page, "save-then")
  fs.writeFileSync(path.join(OUT, "save-agents.txt"), fs.readFileSync(path.join(vaultDir, AGENTS), "utf8"))
})

test("picture: the instructions cannot be read", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await openBoard(page)
  const file = path.join(vaultDir, AGENTS)
  fs.writeFileSync(file, OUTSIDE)
  fs.chmodSync(file, 0o000)
  await page.waitForTimeout(2_000)
  await openEdit(page)
  await picture(page, "unreadable")
  fs.chmodSync(file, 0o644)
  obsidian.errors.splice(0)
})
