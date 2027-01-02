import fs from "node:fs"
import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { PLUGIN_ID, todayKey } from "../../helpers/aiTask"
import { LARGE_FOLDER, NOTES, TODAY_TASKS, dayFromNow, thousandNotes } from "../../helpers/largeVault"
import { watchIndex } from "../../helpers/noteIndex"

// LEV-863: reading the notes a few at a time, and showing them as they come in,
// must not slow down a list whose notes are all at hand, nor change its look.
//
// To compare with an older build, copy this file there, with helpers/largeVault.ts and
// helpers/noteIndex.ts: they need nothing newer.
// Times and the list's picture and markup go to e2e-results/output/. They are for
// the report; the test itself does not fail for a slow computer.

/** What counts as at once. The list says nothing of reading until then. */
const AT_ONCE_MS = 300
const ROUNDS = 5
const OPENS_A_ROUND = 5
/** With no note more in the index for this long, it has stopped. */
const STILL_MS = 15_000
const VIEW = "taskchute-view"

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
    { paths: LARGE_FOLDER.today, command: `${PLUGIN_ID}:open-taskchute-view` },
  )
}

async function waitUntilRead(page: Page): Promise<void> {
  await page.waitForFunction(() => window.app?.workspace?.layoutReady === true, undefined, { timeout: 60_000 })
  await page.waitForFunction((id) => !!window.app.plugins.plugins[id], PLUGIN_ID, { timeout: 60_000 })
  const { stopped } = await watchIndex(page, LARGE_FOLDER, STILL_MS)
  // Not the list's doing: none is open yet. reload-while-indexing.spec.ts looks into it.
  if (stopped !== null) throw new Error(`Obsidian's index stopped before it had every note.\n${stopped}`)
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
