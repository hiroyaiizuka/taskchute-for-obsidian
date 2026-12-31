import fs from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { openTaskChute, PLUGIN_ID, todayKey } from "../../helpers/aiTask"
import { readJsonFile } from "../../helpers/readJsonFile"

const text = "Finish the draft before lunch"
const fault = "TC303 pre-write fault"
const control = process.env.TC303_MODE === "base"
const failure = /not (?:been )?saved|could(?: not|n't) (?:save|confirm)|failed to save|save failed|unsaved/i

type Month = { days: Record<string, { comments?: { text: string; instanceId?: string; deletedAt?: number }[] }> }

async function savedComments(vaultDir: string) {
  const dir = path.join(vaultDir, "TaskChute", "Logs")
  const saved = []
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!/^\d{4}-\d{2}-state\.json$/.test(name)) continue
    const month = await readJsonFile<Month>(path.join(dir, name))
    for (const [date, day] of Object.entries(month.days)) {
      for (const comment of day.comments ?? []) {
        saved.push({ name, date, text: comment.text, instanceId: comment.instanceId, deletedAt: comment.deletedAt })
      }
    }
  }
  return saved
}

async function reloadList(page: Page) {
  await page.evaluate(async () => {
    const leaf = window.app.workspace.getLeavesOfType("taskchute-view")[0] as {
      view: { reloadTasksAndRestore(options: { clearDayStateCache: "all" }): Promise<void> }
    }
    await leaf.view.reloadTasksAndRestore({ clearDayStateCache: "all" })
  })
}

async function failFirstWrite(page: Page, file: string) {
  return page.evaluateHandle(({ file, text, fault }) => {
    type FileRef = { path: string }
    const vault = window.app.vault as unknown as {
      create(path: string, data: string, ...args: unknown[]): Promise<FileRef>
      modify(file: FileRef, data: string, ...args: unknown[]): Promise<void>
    }
    const state = { attempts: 0, sawNotice: false }
    const notices = new MutationObserver(() => {
      if (document.querySelector(".notice")) state.sawNotice = true
    })
    notices.observe(document.body, { childList: true, subtree: true })
    const check = (target: string, data: string) => {
      if (target !== file || !data.includes(text)) return
      state.attempts += 1
      if (state.attempts === 1) throw new Error(fault)
    }
    const create = vault.create.bind(vault)
    const modify = vault.modify.bind(vault)
    vault.create = async (target, data, ...args) => {
      check(target, data)
      return create(target, data, ...args)
    }
    vault.modify = async (target, data, ...args) => {
      check(target.path, data)
      return modify(target, data, ...args)
    }
    return state
  }, { file, text, fault })
}

test.describe("Recover a comment after a failed save", () => {
  for (const route of ["reload", "change-day"]) {
    test(`${route} keeps the draft for a single retry today`, async ({ obsidian }) => {
      const { page, vaultDir } = obsidian
      const output = process.env.TC303_ASSETS
      if (!output) throw new Error("Run on the TC303 verification branch")
      const frame = (name: string) => page.screenshot({ path: path.join(output, `${route}-${name}.png`) })
      await page.evaluate(async (id) => {
        const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> }
        plugin.settings.dayCommentsEnabled = true
        await plugin.saveSettings()
      }, PLUGIN_ID)
      await openTaskChute(page)
      const today = await todayKey(page)
      const name = `${today.slice(0, 7)}-state.json`
      const panel = page.locator(".taskchute-day-comments-window")
      const input = panel.locator(".taskchute-day-comments-window__input textarea")
      const comments = panel.locator(".taskchute-comment-text")
      const add = panel.locator(".taskchute-comment-composer__add")
      const notices = page.locator(".notice")
      const submit = async (step: string) => {
        await add.hover()
        await page.mouse.down()
        await frame(step)
        await page.mouse.up()
      }
      await page.locator(".taskchute-day-comments-button").click()
      await expect(input).toBeFocused()
      await expect(notices).toHaveCount(0)
      await frame("01-empty")
      await input.pressSequentially(text.slice(0, 10))
      await frame("01-typing")
      await input.pressSequentially(text.slice(10))
      await expect(input).toHaveValue(text)
      const state = await failFirstWrite(page, `TaskChute/Logs/${name}`)
      const attempts = () => state.evaluate((s) => s.attempts)
      await submit("02-typed")
      await expect.poll(attempts).toBe(1)
      if (control) {
        await expect(comments).toHaveText([text])
        await expect(input).toHaveValue("")
        expect(await notices.count()).toBe(0)
      } else {
        await expect(notices.filter({ hasText: failure })).toBeVisible()
        await expect(input).toHaveValue(text)
      }
      await frame("03-failed")
      expect(await savedComments(vaultDir)).toEqual([])

      if (route === "reload") {
        await reloadList(page)
      } else {
        const arrows = page.locator(".taskchute-view-root .date-nav-arrow")
        await arrows.last().click()
        await expect(panel.locator(".taskchute-day-comments-window__only-today")).toBeVisible()
        await expect(panel.locator("textarea")).toHaveCount(0)
        await expect(comments).toHaveCount(0)
        expect(await savedComments(vaultDir)).toEqual([])
        await frame("04-tomorrow")
        await arrows.first().click()
      }
      await expect(input).toBeVisible()
      await expect(comments).toHaveCount(0)
      await expect(input).toHaveValue(control ? "" : text)
      await frame("05-returned")
      expect(await savedComments(vaultDir)).toEqual([])
      expect(await attempts()).toBe(1)
      if (control) {
        expect(await state.evaluate((s) => s.sawNotice)).toBe(false)
        expect(obsidian.errors.filter((line) => !line.includes(fault))).toEqual([])
        test.fail(true, "The base loses the draft without a notice")
      }
      expect(await input.inputValue(), "TC303 draft after the failed save").toBe(text)
      await submit("06-retry")
      const expected = [{ name, date: today, text, instanceId: undefined, deletedAt: undefined }]
      await expect.poll(() => savedComments(vaultDir)).toEqual(expected)
      await expect(input).toHaveValue("")
      await expect(comments).toHaveText([text])
      await frame("07-saved")
      await reloadList(page)
      await expect(comments).toHaveText([text])
      await expect(input).toHaveValue("")
      expect(await savedComments(vaultDir)).toEqual(expected)
      expect(await attempts()).toBe(2)
      await frame("08-reread")
    })
  }
})
