import fs from "node:fs"
import path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, activateProLicense, openTaskChute } from "../../helpers/aiTask"
import { picture, record } from "../../helpers/repro"

// Reproduction only (branch ci/lev-repro-428map, not for a release): the
// project's Edit dialog against an AGENTS.md that something else changed while
// it was open, or that could not be read when it opened. Runs on 3.1.13 as it is.

const ROOMS = "TaskChute/AI/Projects"
const PROJECT = "Projects/Site.md"
const AGENTS = `${ROOMS}/Site/AGENTS.md`
const LINKED = `---\nstatus: todo\nai_instructions: "[[${ROOMS}/Site/AGENTS]]"\n---\n`
const NOT_LINKED = "---\nstatus: todo\n---\n"
const FIRST = "Rule one.\n"
const OUTSIDE = "Rule one.\nRule two, written on another device.\n"

const linkedVault = { [PROJECT]: LINKED, [AGENTS]: FIRST, [`${ROOMS}/Site/CLAUDE.md`]: "@AGENTS.md\n", [`${ROOMS}/Site/MEMORY.md`]: "", [`${ROOMS}/Site/sources`]: null }

const field = (page: Page): Locator => page.locator(".modal.project-edit-modal .project-instructions-input")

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

async function openEdit(page: Page, name = "Site"): Promise<void> {
  await page.locator(".project-board-card", { hasText: name }).locator(".project-board-card__menu").click()
  await page.locator(".menu .menu-item", { hasText: "Edit" }).click()
  await expect(field(page)).toBeVisible()
}

/** What the person is told once the dialog has closed. */
async function save(page: Page): Promise<string[]> {
  await page.locator(".modal.project-edit-modal").getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.locator(".modal.project-edit-modal")).toHaveCount(0)
  return page.locator(".notice").allTextContents()
}

/** Another program writes the file, as a sync or an AI does, and Obsidian has read it again. */
async function writeOutside(page: Page, vaultDir: string, file: string, text: string): Promise<void> {
  fs.mkdirSync(path.dirname(path.join(vaultDir, file)), { recursive: true })
  fs.writeFileSync(path.join(vaultDir, file), text)
  await expect
    .poll(() =>
      page.evaluate(async (target) => {
        const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown; read(file: unknown): Promise<string>; cachedRead(file: unknown): Promise<string> }
        const found = vault.getAbstractFileByPath(target)
        return found ? vault.cachedRead(found) : null
      }, file),
    )
    .toBe(text)
}

test.describe("AGENTS.md is linked", () => {
  test.use({ seedVault: linkedVault })

  test("1a control: a change from before the dialog opened stays", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await openBoard(page)
    await writeOutside(page, vaultDir, AGENTS, OUTSIDE)
    await openEdit(page)
    await expect(field(page)).toHaveValue(OUTSIDE.trim())
    const notices = await save(page)
    const after = fs.readFileSync(path.join(vaultDir, AGENTS), "utf8")
    record({ result: after === OUTSIDE ? "ok" : "bug", isControl: true, outside: OUTSIDE, after, notices })
    expect(after).toBe(OUTSIDE)
  })

  test("1a the instructions are edited in the dialog", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await openBoard(page)
    await openEdit(page)
    await expect(field(page)).toHaveValue(FIRST.trim())
    await picture(page, "1a-1-dialog-open")
    await writeOutside(page, vaultDir, AGENTS, OUTSIDE)
    await field(page).fill("Rule one, clearer.")
    await picture(page, "1a-2-changed-elsewhere-dialog-still-open")
    const notices = await save(page)
    await picture(page, "1a-3-saved")
    const after = fs.readFileSync(path.join(vaultDir, AGENTS), "utf8")
    record({ result: after.includes("Rule two") ? "ok" : "bug", before: FIRST, outside: OUTSIDE, after, notices })
    await openEdit(page)
    await picture(page, "1a-4-opened-again")
    expect(after).toContain("Rule two")
  })

  test("1a only the name is changed in the dialog", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await openBoard(page)
    await openEdit(page)
    await writeOutside(page, vaultDir, AGENTS, OUTSIDE)
    await page.locator(".project-edit-title").fill("Shop")
    const notices = await save(page)
    const after = fs.readFileSync(path.join(vaultDir, `${ROOMS}/Shop/AGENTS.md`), "utf8")
    record({ result: after.includes("Rule two") ? "ok" : "bug", before: FIRST, outside: OUTSIDE, after, notices })
    expect(after).toContain("Rule two")
  })

  test("1b the file cannot be read when the dialog opens, and only the name is changed", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    const file = path.join(vaultDir, AGENTS)
    await openBoard(page)
    await expect(page.locator(".project-board-card__instructions-mark")).toBeVisible()
    // Stands for a file the disk does not hand over for a moment, such as one that iCloud has not brought yet.
    fs.chmodSync(file, 0o000)
    await openEdit(page)
    const shown = await field(page).inputValue()
    const noticesAtOpen = await page.locator(".notice").allTextContents()
    await picture(page, "1b-1-dialog-open-field-empty")
    fs.chmodSync(file, 0o644)
    await page.locator(".project-edit-title").fill("Shop")
    const notices = await save(page)
    await picture(page, "1b-2-saved")
    const after = fs.readFileSync(path.join(vaultDir, `${ROOMS}/Shop/AGENTS.md`), "utf8")
    record({ result: after === FIRST ? "ok" : "bug", before: FIRST, shown, noticesAtOpen, after, notices })
    expect(after).toBe(FIRST)
  })

  // What Obsidian's own "File recovery" has of it afterwards. Takes 6 minutes: it keeps a version at most every 5.
  test("1a file recovery", async ({ obsidian }) => {
    test.skip(process.env.REPRO_RECOVERY !== "1", "Only in the round for the file recovery")
    test.setTimeout(15 * 60_000)
    const { page, vaultDir } = obsidian
    const kept = () => keptVersions(page, AGENTS)
    await openBoard(page)
    const atStart = await kept()

    // Changed elsewhere, and written over a moment later.
    await openEdit(page)
    await writeOutside(page, vaultDir, AGENTS, OUTSIDE)
    await field(page).fill("Written in the dialog 1.")
    await save(page)
    await page.waitForTimeout(5_000)
    const soon = await kept()

    // The same once more after more than 5 minutes.
    await page.waitForTimeout(6 * 60_000)
    await openEdit(page)
    await writeOutside(page, vaultDir, AGENTS, "Written elsewhere 2.\n")
    await page.waitForTimeout(3_000)
    await field(page).fill("Written in the dialog 2.")
    await save(page)
    await page.waitForTimeout(5_000)
    const later = await kept()
    record({ result: "bug", recovery: { atStart, soon, later } })
  })
})

test.describe("no instructions yet", () => {
  test.use({ seedVault: { [PROJECT]: NOT_LINKED } })

  test("1c those of another device arrive while the dialog is open, and only the name is changed", async ({ obsidian }) => {
    const { page, vaultDir } = obsidian
    await openBoard(page)
    await openEdit(page)
    await expect(field(page)).toHaveValue("")
    await writeOutside(page, vaultDir, AGENTS, OUTSIDE)
    await writeOutside(page, vaultDir, PROJECT, LINKED)
    await expect
      .poll(() =>
        page.evaluate((file) => {
          const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } }
          return app.metadataCache.getCache(file)?.frontmatter?.["ai_instructions"] !== undefined
        }, PROJECT),
      )
      .toBe(true)
    await page.locator(".project-edit-title").fill("Shop")
    const notices = await save(page)
    await picture(page, "1c-saved")
    const after = fs.readFileSync(path.join(vaultDir, `${ROOMS}/Shop/AGENTS.md`), "utf8")
    record({ result: after === OUTSIDE ? "ok" : "bug", outside: OUTSIDE, after, notices })
    expect(after).toBe(OUTSIDE)
  })
})

/** The versions of `file` in the databases of the window, whatever they are named. */
async function keptVersions(page: Page, file: string): Promise<unknown> {
  return page.evaluate(async (target) => {
    const plugins = (window.app as unknown as { internalPlugins: { plugins: Record<string, { enabled?: boolean } | undefined> } }).internalPlugins.plugins
    const done = <T>(request: IDBRequest<T>): Promise<T> =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    const versions: unknown[] = []
    // To see where they are when none is found.
    const stores: unknown[] = []
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue
      const db = await done(indexedDB.open(name))
      for (const store of Array.from(db.objectStoreNames)) {
        const rows = (await done(db.transaction(store).objectStore(store).getAll())) as Record<string, unknown>[]
        stores.push({ db: name, store, count: rows.length, keys: Object.keys(rows[0] ?? {}) })
        for (const row of rows) if (row && typeof row === "object" && row.path === target && typeof row.data === "string") versions.push({ store, ts: row.ts, data: row.data })
      }
      db.close()
    }
    return { enabled: plugins["file-recovery"]?.enabled ?? null, versions, stores }
  }, file)
}
