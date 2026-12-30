import fs from "node:fs"
import path from "node:path"
import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, openTaskChute, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"
import { assetsDir, stripChromiumBlockedBeforeUnloadError } from "../../helpers/tc554"

// PR #554 operation 8 (UI choice, cancel, reopen, and PR replacement screenshots + GIF frames):
// When both singular and plural review folders hold notes, cancelling writes to neither,
// choosing one writes only to the chosen folder while keeping both existing notes, and
// reopening Obsidian remembers the choice without asking again.

test.use({
  language: "ja",
  seedVault: {
    "TaskChute/Review/記録A.md": "# 記録A\n",
    "TaskChute/Reviews/記録B.md": "# 記録B\n",
  },
})

const listNormalized = (dir: string): string[] =>
  fs.readdirSync(dir).map((name) => name.normalize("NFC")).sort()

async function rememberedReview(vaultDir: string): Promise<string | undefined> {
  const file = path.join(vaultDir, ".obsidian", "plugins", PLUGIN_ID, "data.json")
  if (!fs.existsSync(file)) return undefined
  const parsed = await readJsonFile<{ folderNames?: Record<string, string> }>(file)
  return parsed.folderNames?.review
}

async function flushRememberedFolders(page: Page): Promise<void> {
  await page.evaluate(async (id) => {
    const plugin = window.app.plugins.plugins[id] as
      | { pathManager?: { flushRememberedFolderNames?: () => Promise<void> } }
      | undefined
    await plugin?.pathManager?.flushRememberedFolderNames?.()
  }, PLUGIN_ID)
}

async function markdownLeafPaths(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    interface MarkdownLeaf {
      view?: { file?: { path?: string } }
    }
    const leaves = window.app.workspace.getLeavesOfType("markdown") as MarkdownLeaf[]
    return leaves.map((l) => l.view?.file?.path ?? "").filter(Boolean)
  })
}

async function openReviewFromDrawer(page: Page): Promise<void> {
  const panel = page.locator(".taskchute-view-root .navigation-panel")
  const isHidden = await panel
    .evaluate((el) => el.classList.contains("navigation-panel-hidden"))
    .catch(() => true)
  if (isHidden) {
    await page.locator(".taskchute-view-root .drawer-toggle").click()
  }
  const reviewItem = page.locator('.taskchute-view-root .navigation-nav-item[data-section="review"]')
  await expect(reviewItem).toBeVisible()
  await reviewItem.click()
}

async function revealInFileExplorer(page: Page, targetPath: string): Promise<void> {
  await page.evaluate((p) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(filePath: string): unknown }
      internalPlugins?: {
        getPluginById(id: string): {
          instance?: { revealInFolder?: (file: unknown) => void }
        } | null
      }
    }
    const file = app.vault.getAbstractFileByPath(p)
    if (file) app.internalPlugins?.getPluginById("file-explorer")?.instance?.revealInFolder?.(file)
  }, targetPath)
}

class GifFrameRecorder {
  private index = 0
  private readonly framesDir: string | undefined

  constructor() {
    const root = assetsDir()
    if (root) {
      this.framesDir = path.join(root, "tc266-choice", "frames")
      fs.rmSync(this.framesDir, { recursive: true, force: true })
      fs.mkdirSync(this.framesDir, { recursive: true })
    }
  }

  async capture(page: Page, repeat = 1): Promise<Buffer> {
    const png = await page.screenshot()
    if (this.framesDir) {
      for (let i = 0; i < repeat; i++) {
        this.index += 1
        const name = `frame-${String(this.index).padStart(3, "0")}.png`
        fs.writeFileSync(path.join(this.framesDir, name), png)
      }
    }
    return png
  }
}

async function saveNamedAsset(testInfo: TestInfo, relPath: string, label: string, png: Buffer): Promise<void> {
  await testInfo.attach(label, { body: png, contentType: "image/png" })
  const root = assetsDir()
  if (root) {
    const dest = path.join(root, relPath)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, png)
  }
}

test.describe("Choose between two candidate folders in the UI", () => {
  test("cancelling writes to neither folder, choosing writes only to the chosen one and reopening remembers it", async ({
    obsidian,
  }, testInfo) => {
    test.setTimeout(180_000)
    await obsidian.page.setViewportSize({ width: 1100, height: 740 })
    const today = await todayKey(obsidian.page)
    const reviewFileName = `Review - ${today}.md`
    const singularDir = path.join(obsidian.vaultDir, "TaskChute", "Review")
    const pluralDir = path.join(obsidian.vaultDir, "TaskChute", "Reviews")

    await openTaskChute(obsidian.page)
    const modal = obsidian.page.locator(".modal.taskchute-confirm-modal")

    // 1. Cancel: neither folder receives the daily review note, and no choice is saved.
    await openReviewFromDrawer(obsidian.page)
    await expect(modal).toBeVisible()
    await expect(modal.locator('[data-folder-choice="Review"]')).toBeVisible()
    await expect(modal.locator('[data-folder-choice="Reviews"]')).toBeVisible()

    await modal.getByRole("button", { name: "キャンセル" }).click()
    await expect(modal).toHaveCount(0)

    expect(listNormalized(singularDir)).toEqual(["記録A.md"])
    expect(listNormalized(pluralDir)).toEqual(["記録B.md"])
    expect(await rememberedReview(obsidian.vaultDir)).toBeUndefined()

    // Flush any queued settings write and wait briefly to catch delayed saves after cancel.
    await flushRememberedFolders(obsidian.page)
    await obsidian.page.waitForTimeout(300)
    expect(listNormalized(singularDir)).toEqual(["記録A.md"])
    expect(listNormalized(pluralDir)).toEqual(["記録B.md"])
    expect(await rememberedReview(obsidian.vaultDir)).toBeUndefined()

    await expect(
      obsidian.page.locator(".taskchute-view-root .navigation-panel"),
    ).toHaveClass(/navigation-panel-hidden/)
    const recorder = new GifFrameRecorder()
    await recorder.capture(obsidian.page, 3)

    // 2. Open the drawer -> click Review -> modal appears (before.png) -> choose TaskChute/Review -> note opens (after.png).
    await obsidian.page.locator(".taskchute-view-root .drawer-toggle").click()
    const reviewItem = obsidian.page.locator('.taskchute-view-root .navigation-nav-item[data-section="review"]')
    await expect(reviewItem).toBeVisible()
    await recorder.capture(obsidian.page, 4)

    await reviewItem.click()
    await expect(modal).toBeVisible()
    expect(listNormalized(singularDir)).toEqual(["記録A.md"])
    expect(listNormalized(pluralDir)).toEqual(["記録B.md"])
    expect(await rememberedReview(obsidian.vaultDir)).toBeUndefined()
    const beforePng = await recorder.capture(obsidian.page, 8)
    await saveNamedAsset(testInfo, "tc266-choice/before.png", "op8-before-choice", beforePng)

    await modal.locator('[data-folder-choice="Review"]').click()
    await expect(modal).toHaveCount(0)

    await expect
      .poll(() => fs.existsSync(path.join(singularDir, reviewFileName)))
      .toBe(true)
    await expect(
      obsidian.page.locator(".markdown-source-view, .markdown-reading-view").first(),
    ).toBeVisible()
    await revealInFileExplorer(obsidian.page, `TaskChute/Review/${reviewFileName}`)
    await expect(
      obsidian.page.locator(".taskchute-view-root .navigation-panel"),
    ).toHaveClass(/navigation-panel-hidden/)
    const afterPng = await recorder.capture(obsidian.page, 10)
    await saveNamedAsset(testInfo, "tc266-choice/after.png", "op8-after-choice", afterPng)

    // Chosen folder has both the existing note and the new review note; the other folder is untouched.
    expect(listNormalized(singularDir)).toEqual([reviewFileName, "記録A.md"].sort())
    expect(listNormalized(pluralDir)).toEqual(["記録B.md"])
    await expect.poll(() => rememberedReview(obsidian.vaultDir)).toBe("Review")

    // 3. Reopen Obsidian: close any restored markdown tabs and confirm 0 open notes first,
    //    then click Review, wait for the review note to open, and verify the choice modal stayed at 0.
    await obsidian.reopen()
    stripChromiumBlockedBeforeUnloadError(obsidian.errors, testInfo)
    await obsidian.page.setViewportSize({ width: 1100, height: 740 })
    await openTaskChute(obsidian.page)
    await obsidian.page.evaluate(() => window.app.workspace.detachLeavesOfType("markdown"))
    await expect.poll(() => markdownLeafPaths(obsidian.page)).toEqual([])
    await expect(obsidian.page.locator(".markdown-source-view, .markdown-reading-view")).toHaveCount(0)

    const reopenedModal = obsidian.page.locator(".modal.taskchute-confirm-modal")
    await openReviewFromDrawer(obsidian.page)

    await expect
      .poll(async () => ({
        paths: await markdownLeafPaths(obsidian.page),
        modalCount: await reopenedModal.count(),
      }))
      .toEqual({
        paths: [`TaskChute/Review/${reviewFileName}`],
        modalCount: 0,
      })
    await expect(
      obsidian.page.locator(".markdown-source-view, .markdown-reading-view").first(),
    ).toBeVisible()
    await expect(reopenedModal).toHaveCount(0)

    expect(listNormalized(singularDir)).toEqual([reviewFileName, "記録A.md"].sort())
    expect(listNormalized(pluralDir)).toEqual(["記録B.md"])
    expect(await rememberedReview(obsidian.vaultDir)).toBe("Review")
  })
})
