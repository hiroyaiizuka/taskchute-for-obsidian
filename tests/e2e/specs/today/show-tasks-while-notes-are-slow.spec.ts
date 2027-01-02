import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, readRunningTaskPaths, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { createNotes, useFinger } from "../../helpers/taskRows"
import { reindexVault } from "../../helpers/vault"

// LEV-863: one note still on its way from a cloud drive used to keep the whole
// list empty. The notes are made slow here, by the vault's `read`; the plugin has
// no switch for it. All names are made up. Each picture is taken light and dark.

const SIZES = { wide: undefined, phone: { width: 390, height: 844 } } as const

const WORDS = {
  en: {
    tasks: ["Answer the morning mail", "Draft the weekly report", "Put the estimate together", "Fix the slides for the meeting", "Send the invoice", "Read the new leaflet"],
    more: "Reading 2 more",
    slow: "2 not read yet",
    again: "Read again",
    wait: "Still reading. Wait a moment before reordering (2 left)",
    nothing: "Reading today's list",
  },
  ja: {
    tasks: ["朝のメールを返す", "週報の下書き", "見積書をまとめる", "打ち合わせの資料を直す", "請求書を送る", "新しい案内文を読む"],
    more: "あと2件を読んでいます",
    slow: "2件をまだ読めていません",
    again: "読み直す",
    wait: "読み込み中です。少し待ってから並べ替えてください（あと2件）",
    nothing: "今日の一覧を読んでいます",
  },
} as const

type Slow = Window & { slowFiles?: Map<string, (() => void)[]> }

/** From now on these files take until `letIn`, as a file does that a cloud drive has yet to fetch. */
async function makeSlow(page: Page, paths: string[]): Promise<void> {
  await page.evaluate((slow) => {
    const vault = window.app.vault as unknown as { read(file: { path: string }): Promise<string> }
    const read = vault.read.bind(vault)
    const files = new Map(slow.map((path) => [path, [] as (() => void)[]]))
    ;(window as Slow).slowFiles = files
    vault.read = async (file) => {
      const waiting = files.get(file.path)
      if (waiting) await new Promise<void>((resolve) => waiting.push(resolve))
      return read(file)
    }
  }, paths)
}

async function letIn(page: Page, path: string): Promise<void> {
  await page.evaluate((wanted) => {
    const files = (window as Slow).slowFiles
    const waiting = files?.get(wanted) ?? []
    files?.delete(wanted)
    waiting.forEach((go) => go())
  }, path)
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  for (const color of ["dark", "light"] as const) {
    await page.evaluate((wanted) => {
      ;(window.app as unknown as { changeTheme(theme: string): void }).changeTheme(wanted === "dark" ? "obsidian" : "moonstone")
    }, color)
    await expect(page.locator("body")).toHaveClass(new RegExp(`theme-${color}`))
    await page.screenshot({ path: testInfo.outputPath(`${name}-${color}.png`), animations: "disabled" })
  }
}

/** How far down the page each task is, read or not. */
const tops = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      Array.from(document.querySelectorAll<HTMLElement>(".taskchute-view-root .task-item")).map((row) => [
        row.dataset.taskPath ?? row.dataset.unreadPath ?? "",
        Math.round(row.getBoundingClientRect().top),
      ]),
    ),
  )

for (const language of ["en", "ja"] as const) {
  const words = WORDS[language]
  const at = (i: number) => `${TASK_FOLDER}/${words.tasks[i]}.md`

  test.describe(`Use today's list while notes are still being read (${language})`, () => {
    test.use({ isolatedHome: true, language })

    for (const [name, size] of Object.entries(SIZES)) {
      const where = name === "phone" ? " on a phone" : ""

      test(`the tasks read so far can be used, and the others keep their places${where}`, async ({ obsidian }, testInfo) => {
        test.setTimeout(120_000)
        const { page, vaultDir } = obsidian
        const bar = page.locator(".taskchute-view-root .tc-reading")
        const unread = page.locator(".taskchute-view-root .task-item.is-unread")
        await reindexVault(page)
        const today = await todayKey(page)
        await createNotes(page, Object.fromEntries(words.tasks.map((_, i) => [at(i), [
          "---", "tags:", "  - task", `taskId: tc-e2e-slow-${i}`, `target_date: "${today}"`,
          // The last slot is never past, so no task moves to another one meanwhile.
          ...(i < 3 ? [] : [`scheduled_time: "${20 + i - 3}:00"`]), "---", "",
        ]])))
        const cdp = size && (await useFinger(page, size))
        await makeSlow(page, [at(2), at(4)])
        await openTaskChute(page)

        await expect(bar).toHaveText(words.more)
        await expect(unread).toHaveCount(2)
        await taskRow(page, at(1)).locator(".play-stop-button").click()
        await expect.poll(() => rowState(taskRow(page, at(1)))).toBe("running")
        await picture(page, testInfo, `${language}-${name}-1-part`)

        const grip = taskRow(page, at(3)).locator(".drag-handle")
        if (cdp) {
          const box = (await grip.boundingBox())!
          const touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints })
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
        } else {
          await grip.hover()
          await page.mouse.down()
          await page.mouse.up()
        }
        await expect(page.locator(".notice", { hasText: words.wait })).toHaveCount(1)
        await picture(page, testInfo, `${language}-${name}-2-asked-to-wait`)

        await expect(bar).toContainText(words.slow, { timeout: 15_000 })
        await expect(bar.getByRole("button", { name: words.again })).toBeVisible()
        await picture(page, testInfo, `${language}-${name}-3-after-ten-seconds`)

        const before = await tops(page)
        expect(Object.keys(before)).toHaveLength(6)
        await letIn(page, at(2))
        await expect(taskRow(page, at(2))).toBeVisible()
        expect(await tops(page), "nothing moves when a task comes in").toEqual(before)

        await letIn(page, at(4))
        await expect(unread).toHaveCount(0)
        await expect(bar).toHaveCount(0)
        const after = await tops(page)
        expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort())
        const moved = Object.keys(before).map((path) => after[path] - before[path])
        // For the report only: how far the list goes up when the line goes.
        testInfo.annotations.push({ type: "moved when the line went (px)", description: [...new Set(moved)].join(", ") })
        await picture(page, testInfo, `${language}-${name}-4-all-there`)
        expect(await rowState(taskRow(page, at(1)))).toBe("running")
        expect(await readRunningTaskPaths(vaultDir)).toEqual([at(1)])
      })

      test(`the list says that it is being read while no task is known${where}`, async ({ obsidian }, testInfo) => {
        const { page } = obsidian
        await reindexVault(page)
        const today = await todayKey(page)
        const log = `TaskChute/Logs/${today.slice(0, 7)}-tasks.json`
        await createNotes(page, {
          [at(0)]: ["---", "tags:", "  - task", "taskId: tc-e2e-slow-0", `target_date: "${today}"`, "---", ""],
        })
        await page.evaluate(async (file) => {
          const vault = window.app.vault as unknown as {
            getAbstractFileByPath(path: string): unknown
            createFolder(path: string): Promise<unknown>
            create(path: string, data: string): Promise<unknown>
          }
          const folder = file.slice(0, file.lastIndexOf("/"))
          if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder)
          if (!vault.getAbstractFileByPath(file)) await vault.create(file, JSON.stringify({ taskExecutions: {}, dailySummary: {} }))
        }, log)
        if (size) await useFinger(page, size)
        await makeSlow(page, [log])
        await openTaskChute(page)

        await expect(page.locator(".taskchute-view-root .tc-reading")).toHaveText(words.nothing)
        await expect(page.locator(".taskchute-view-root .tc-reading-empty")).toBeVisible()
        await picture(page, testInfo, `${language}-${name}-5-nothing-known`)

        await letIn(page, log)
        await expect(taskRow(page, at(0))).toBeVisible()
        await expect(page.locator(".taskchute-view-root .tc-reading")).toHaveCount(0)
      })
    }
  })
}
