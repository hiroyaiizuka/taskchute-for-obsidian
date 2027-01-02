import fs from "node:fs"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, TASK_FOLDER, todayKey } from "../../helpers/aiTask"

// LEV-863: reading the notes a few at a time, and showing them as they come in,
// must not slow down a list whose notes are all at hand, nor change its look.
//
// To compare with an older build, copy this file there: it needs nothing newer.
// Times and the list's picture and markup go to e2e-results/output/. They are for
// the report; the test itself does not fail for a slow computer.

/** What counts as at once. The list says nothing of reading until then. */
const AT_ONCE_MS = 300
const ROUNDS = 5
const OPENS_A_ROUND = 5
const TODAY_TASKS = 40
const NOTES = 1000
const VIEW = "taskchute-view"

const pathOf = (i: number) => `${TASK_FOLDER}/Made-up task ${String(i).padStart(4, "0")}.md`
const TODAY_PATHS = Array.from({ length: TODAY_TASKS }, (_, i) => pathOf(i))

const pad = (n: number) => String(n).padStart(2, "0")
function dayFromNow(days: number): string {
  const day = new Date()
  day.setDate(day.getDate() + days)
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
}

/** Forty tasks of today, half of them routines. Of the others half are routines of other weekdays, half of other dates. */
function thousandNotes(): Record<string, string> {
  const notes: Record<string, string> = {}
  for (let i = 0; i < NOTES; i++) {
    const isToday = i < TODAY_TASKS
    const lines = ["---", "tags:", "  - task", `taskId: tc-e2e-large-${i}`]
    if (i % 2 === 0) {
      lines.push("isRoutine: true", "routine_interval: 1", "routine_enabled: true", `routine_start: "${dayFromNow(-60)}"`)
      if (isToday) lines.push("routine_type: daily")
      else lines.push("routine_type: weekly", `routine_weekday: ${(new Date().getDay() + 2 + (i % 4)) % 7}`)
    } else {
      lines.push(`target_date: "${isToday ? dayFromNow(0) : dayFromNow((i % 3 === 0 ? 1 : -1) * (2 + (i % 28)))}"`)
    }
    // The last slot is never past, so no task moves to another one.
    if (i % 4 < 2) lines.push(`scheduled_time: "${20 + (i % 4)}:${pad((i * 7) % 60)}"`)
    lines.push("---", "", "A made-up note.", "")
    notes[pathOf(i)] = lines.join("\n")
  }
  return notes
}

async function closeList(page: Page): Promise<void> {
  await page.evaluate((view) => window.app.workspace.detachLeavesOfType(view), VIEW)
  await page.waitForTimeout(200)
}

/** Opens the list. How long until every task of today is there, and whether it ever said that it reads. */
async function timeOpening(page: Page): Promise<{ ms: number; said: boolean }> {
  return page.evaluate(
    ({ paths, command }) =>
      new Promise<{ ms: number; said: boolean }>((resolve) => {
        const started = performance.now()
        let ms: number | undefined
        let said = false
        const look = () => {
          said ||= document.querySelector(".tc-reading, .task-item.is-unread") !== null
          if (ms !== undefined) return
          const shown = new Set(
            Array.from(document.querySelectorAll<HTMLElement>(".task-item"), (row) => row.dataset.taskPath),
          )
          if (!paths.every((path) => shown.has(path))) return
          const took = performance.now() - started
          ms = took
          // A line that comes late would still be wrong.
          window.setTimeout(() => {
            watch.disconnect()
            resolve({ ms: took, said })
          }, 500)
        }
        const watch = new MutationObserver(look)
        watch.observe(document.body, { childList: true, subtree: true })
        window.app.commands.executeCommandById(command)
      }),
    { paths: TODAY_PATHS, command: `${PLUGIN_ID}:open-taskchute-view` },
  )
}

async function waitUntilRead(page: Page): Promise<void> {
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
  await page.waitForFunction(
    ({ folder, count }) => {
      const app = window.app as unknown as {
        vault: { getMarkdownFiles(): { path: string }[] }
        metadataCache: { getCache(path: string): { frontmatter?: unknown } | null }
      }
      const notes = app.vault.getMarkdownFiles().filter(({ path }) => path.startsWith(`${folder}/`))
      return notes.length === count && notes.every(({ path }) => !!app.metadataCache.getCache(path)?.frontmatter)
    },
    { folder: TASK_FOLDER, count: NOTES },
    { timeout: 60_000 },
  )
  // The plugin's own work at startup is over by then.
  await page.waitForTimeout(1_000)
}

interface Times {
  median: number
  least: number
  most: number
  all: number[]
}

function summary(times: number[]): Times {
  const all = times.map((ms) => Math.round(ms))
  const sorted = [...all].sort((a, b) => a - b)
  return { median: sorted[Math.floor(sorted.length / 2)], least: sorted[0], most: sorted[sorted.length - 1], all }
}

const inWords = (name: string, { median, least, most }: Times) => `${name}: median ${median} ms (${least} to ${most})`

test.describe("Open a day in a vault with a thousand task notes", () => {
  test.use({ isolatedHome: true, seedVault: thousandNotes() })

  test("every task of today is there, with no word of reading when it takes no time", async ({ obsidian }, testInfo) => {
    test.setTimeout(240_000)
    const { page } = obsidian
    expect(await todayKey(page), "the day turned over while the test ran").toBe(dayFromNow(0))

    const first: number[] = []
    const later: number[] = []
    const talkative: number[] = []
    for (let round = 0; round < ROUNDS; round++) {
      await closeList(page)
      // Everything the plugin remembers goes, as when Obsidian starts.
      await page.reload()
      await waitUntilRead(page)
      for (let open = 0; open < OPENS_A_ROUND; open++) {
        await closeList(page)
        const { ms, said } = await timeOpening(page)
        ;(open === 0 ? first : later).push(ms)
        if (said && ms < AT_ONCE_MS) talkative.push(Math.round(ms))
      }
    }

    const result = { notes: NOTES, today: TODAY_TASKS, first: summary(first), later: summary(later) }
    fs.writeFileSync(testInfo.outputPath("times.json"), JSON.stringify(result, null, 2))
    console.log(`Open a day, ${NOTES} notes. ${inWords("First", result.first)}. ${inWords("Later", result.later)}.`)

    const list = page.locator(".taskchute-view-root .task-list")
    await expect(list.locator(".task-item")).toHaveCount(TODAY_TASKS)
    await page.screenshot({ path: testInfo.outputPath("list.png"), animations: "disabled" })
    fs.writeFileSync(testInfo.outputPath("list.html"), (await list.evaluate((el) => el.outerHTML)).replace(/></g, ">\n<"))

    expect(talkative, "opened at once, and still said that it reads (ms)").toEqual([])
  })
})
