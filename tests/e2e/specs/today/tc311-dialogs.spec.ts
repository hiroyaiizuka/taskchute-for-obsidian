import fs from "node:fs"
import path from "node:path"
import { parse } from "yaml"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, openTaskChute, taskRow, todayKey } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

test.use({ language: "ja", isolatedHome: true })

const task = `${TASK_FOLDER}/週報を書く.md`
const nextDayTask = `${TASK_FOLDER}/明日だけの予定.md`
const warning = "保存結果を確認できませんでした。入力内容を控えてから閉じ、一覧で通知時刻を確認してください。"
type RecordingWindow = Window & { tc311Opened?: string[] }
type FileManager = { processFrontMatter(file: { path: string }, ...args: unknown[]): Promise<void> }

function readNote(vault: string) {
  const text = fs.readFileSync(path.join(vault, task), "utf8")
  const data = parse(text.split("---")[1]) as { target_date: string; reminder_time?: string }
  return { date: data.target_date, reminder: data.reminder_time ?? null }
}

function dateLabel(key: string) {
  const [, month, day] = key.split("-")
  return `${Number(month)}/${Number(day)} `
}

for (const action of ["calendar", "save", "clear"] as const) {
  for (const reject of [true, false]) {
    const name = `${action}-${reject ? "rejected" : "success"}`
    test(name, async ({ obsidian }, info) => {
      const { page, vaultDir, errors } = obsidian
      const base = process.env.TC311_VERSION === "base"
      const calendar = action === "calendar"
      const picture = (step: string) => page.screenshot({ path: info.outputPath(`${name}-${step}.png`) })
      await page.setViewportSize({ width: 1360, height: 820 })
      await page.evaluate((id) => {
        const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown> }
        plugin.settings.googleCalendar = { enabled: true }
        const opened: string[] = []
        ;(window as RecordingWindow).tc311Opened = opened
        window.open = (url) => {
          opened.push(String(url))
          return null
        }
      }, PLUGIN_ID)

      const today = await todayKey(page)
      const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10)
      await createNotes(page, {
        [task]: `---\ntags: [task]\ntarget_date: "${today}"\nscheduled_time: "09:00"\nreminder_time: "08:30"\n---\n`,
        ...(calendar ? { [nextDayTask]: `---\ntags: [task]\ntarget_date: "${tomorrow}"\n---\n` } : {}),
      })
      await openTaskChute(page)
      const row = taskRow(page, task)
      const nextDayRow = taskRow(page, nextDayTask)
      const listDate = () => page.evaluate(() => {
        const leaf = window.app.workspace.getLeavesOfType("taskchute-view")[0] as { view: { getCurrentDateString(): string } }
        return leaf.view.getCurrentDateString()
      })
      const label = page.locator(".taskchute-view-root .date-nav-label")
      const bell = row.locator(".reminder-icon")
      await expect(label).toContainText(dateLabel(today))
      await expect(bell).toHaveAttribute("title", /08:30/)
      await expect(nextDayRow).toHaveCount(0)
      expect(await listDate()).toBe(today)
      const before = readNote(vaultDir)
      expect(before).toEqual({ date: today, reminder: "08:30" })
      await picture("01-list")
      await row.locator(".settings-task-button").click()
      const item = page.locator(".task-settings-tooltip .tooltip-item", {
        hasText: calendar ? "Googleカレンダーに登録" : "リマインダー (08:30)",
      })
      await item.hover()
      await picture("02-menu")
      await item.click()

      const dialog = page.locator(calendar ? ".taskchute-calendar-export-modal" : ".taskchute-reminder-settings-modal")
      const input = dialog.locator(calendar ? 'input[type="date"]' : 'input[type="time"]')
      await expect(input).toHaveValue(calendar ? today : "08:30")
      if (calendar) await expect(dialog.locator('input[type="number"]')).toHaveValue(/\d+/)
      await picture("03-dialog")
      const entry = calendar ? tomorrow : "08:45"
      await input.fill(entry)
      await expect(input).toHaveValue(entry)
      await picture("04-input")

      if (reject) {
        await page.evaluate((target) => {
          const { fileManager } = window.app as unknown as { fileManager: FileManager }
          const write = fileManager.processFrontMatter.bind(fileManager)
          fileManager.processFrontMatter = async (file, ...args) => {
            if (file.path === target) throw new Error("TC311 rejected write")
            await write(file, ...args)
          }
        }, task)
      }

      const button = dialog.locator(action === "clear" ? ".mod-warning" : ".create")
      await button.hover()
      await page.mouse.down()
      await page.screenshot({
        path: info.outputPath(`${name}-05-press.png`),
        style: ".taskchute-modal button:active { outline: 3px solid #da5120 !important; outline-offset: 2px; }",
      })
      await page.mouse.up()
      const expectedNotice = calendar
        ? (reject ? "タスクの移動に失敗しました" : `タスクを${tomorrow}に移動しました`)
        : reject ? "リマインダーの更新に失敗しました"
          : action === "clear" ? "リマインダーを解除しました" : "08:45 にリマインダーを設定しました"
      const notice = page.locator(".notice", { hasText: expectedNotice })
      await expect(notice).toBeVisible()
      const noticeText = await notice.innerText()
      const expectedErrors: string[] = []
      if (reject) {
        const prefix = calendar ? "[TaskScheduleController] Failed to move task" : "[TaskChute] Failed to update reminder:"
        expect(errors).toEqual([expect.stringContaining(`[error] ${prefix} Error: TC311 rejected write`)])
        expectedErrors.push(...errors.splice(0, 1))
      }

      const staysOpen = !calendar && reject && !base
      const alert = dialog.getByRole("alert")
      if (staysOpen) {
        await expect(alert).toBeVisible()
        await expect(alert).toHaveText(warning)
        await expect(input).toHaveValue(entry)
        await expect(input).not.toBeEditable()
      } else {
        await expect(dialog).toHaveCount(0)
      }
      const moved = calendar && !reject
      const jumped = calendar && (base || moved)
      await expect.poll(listDate).toBe(jumped ? tomorrow : today)
      if (jumped) await expect(nextDayRow).toBeVisible()
      else {
        await expect(nextDayRow).toHaveCount(0)
        await expect(label).toContainText(dateLabel(today))
      }
      if (jumped && !moved) await expect(row).toHaveCount(0)
      else await expect(row).toBeVisible()
      const after = readNote(vaultDir)
      expect(after).toEqual({
        date: moved ? tomorrow : today,
        reminder: reject || calendar ? "08:30" : action === "clear" ? null : "08:45",
      })
      if (!calendar) {
        if (after.reminder) await expect(bell).toHaveAttribute("title", new RegExp(after.reminder))
        else await expect(bell).toHaveCount(0)
      }
      const opened = await page.evaluate(() => (window as RecordingWindow).tc311Opened ?? [])
      expect(opened).toHaveLength(calendar ? 1 : 0)
      const url = calendar ? new URL(opened[0]) : null
      if (url) {
        expect(url.origin).toBe("https://calendar.google.com")
        const start = new Date(`${tomorrow}T09:00:00`).toISOString().replace(/[-:]/g, "").replace(".000", "")
        expect(url.searchParams.get("dates")?.split("/")[0]).toBe(start)
      }
      // The notice slides in from the right after it becomes visible.
      await expect(notice).toBeInViewport({ ratio: 0.99 })
      await picture("06-result")
      const list = await listDate()
      const header = await label.innerText()
      const result = {
        name, before, entry, after, list, header, headerMatchesList: header.includes(dateLabel(list)),
        rowVisible: await row.isVisible(), nextDayRowVisible: await nextDayRow.isVisible(),
        input: await input.isVisible() ? await input.inputValue() : null,
        alert: await alert.isVisible() ? await alert.innerText() : null,
        notice: noticeText, windowOpenMockCalls: opened.length, dates: url?.searchParams.get("dates"),
        expectedErrors,
      }
      const followsSavedDateOrKeepsInput = calendar
        ? list === after.date && result.rowVisible && result.nextDayRowVisible === moved
        : reject ? result.input === entry && result.alert === warning : result.input === null
      fs.writeFileSync(`evidence/${name}.json`, JSON.stringify({ ...result, followsSavedDateOrKeepsInput }, null, 2))
      console.log(JSON.stringify(result))
      expect(followsSavedDateOrKeepsInput).toBe(!(reject && base))
    })
  }
}
