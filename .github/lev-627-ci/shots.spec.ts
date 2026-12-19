import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, todayKey } from "../../helpers/aiTask"
import { reindexVault } from "../../helpers/vault"

// Pictures for the pull request only, not a test of behaviour. Each picture is
// taken after a fixed wait, so the version before the fix shows what it shows.

const OUT = process.env.LEV627_SHOTS_DIR ?? ""
const VERSION = process.env.VERSION ?? "unknown"

function writeNote(vaultDir: string, notePath: string, fields: string[]): void {
  const file = path.join(vaultDir, notePath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, ["---", ...fields, "---", "", "# Note", ""].join("\n"))
}

async function shoot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(3000)
  const view = page.locator('.workspace-leaf-content[data-type="taskchute-view"]').first()
  await view.screenshot({ path: path.join(OUT, `${VERSION}-${name}.png`) })
}

test("pictures of the open list when task notes change outside it", async ({ obsidian }) => {
  test.skip(!OUT, "Set LEV627_SHOTS_DIR to take the pictures.")
  fs.mkdirSync(OUT, { recursive: true })
  const { page, vaultDir } = obsidian
  await reindexVault(page)
  const today = await todayKey(page)
  const first = `${TASK_FOLDER}/朝のメールを返す.md`
  writeNote(vaultDir, first, ["tags:", "  - task", `target_date: "${today}"`, "estimatedMinutes: 15"])
  await page.waitForFunction((p) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } }
    return !!app.metadataCache.getCache(p)?.frontmatter
  }, first)
  await openTaskChute(page)
  await shoot(page, "1-opened")

  writeNote(vaultDir, `${TASK_FOLDER}/銀行に電話する.md`, ["tags:", "  - task", `target_date: "${today}"`, "estimatedMinutes: 10"])
  await shoot(page, "2-added-outside")

  writeNote(vaultDir, first, ["tags:", "  - task", `target_date: "${today}"`, "estimatedMinutes: 45"])
  fs.renameSync(path.join(vaultDir, first), path.join(vaultDir, `${TASK_FOLDER}/朝のメールと Slack を返す.md`))
  await shoot(page, "3-edited-outside")
})
