import fs from "node:fs"
import path from "node:path"
import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  TASK_FOLDER,
  aiRunLogStatuses,
  aiRuns,
  completedTaskPaths,
  enableAiTasks,
  openTaskChute,
  showBoard,
  taskRow,
  todayKey,
} from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { readJsonFile } from "../../helpers/readJsonFile"
import { createNotes } from "../../helpers/vault"

// LEV-673. Deleting the AI row of a linked pair used to delete the human row
// with it, and to trash the note of a human task that is not a routine.

const HUMAN = `${TASK_FOLDER}/Write report.md`
const AI = `${TASK_FOLDER}/AI review.md`
const WORDS = "The words a person wrote in this note."

/** An AI that was told to stop leaves the pane; its log note says how it ended. */
const STOPPED_AI = { aiRuns: [], endedAiRuns: { [AI]: "stopped" } }

type State = "idle" | "running" | "done"

async function createPair(page: Page, humanIsRoutine: boolean): Promise<void> {
  const today = await todayKey(page)
  const daily = ["isRoutine: true", "routine_type: daily", "routine_interval: 1", "routine_enabled: true", `routine_start: "${today}"`]
  const note = (fields: string[], body: string) => ["---", "tags:", "  - task", ...fields, "---", "", body, ""].join("\n")
  await createNotes(page, {
    [HUMAN]: note(humanIsRoutine ? daily : [`target_date: "${today}"`], WORDS),
    [AI]: note(
      [
        ...daily, "ai_task: true", "ai_task_host: claude",
        "obsidian_sync:", "  enabled: true", '  taskTitle: "Write report"', "  matchType: exact",
      ],
      "## Prompt\n\nReview the report.",
    ),
  })
}

/** What a person has of the pair: the rows on screen, and what is on disk. */
async function readPair(page: Page, vaultDir: string) {
  const rows = await page.locator(".taskchute-view-root .task-item[data-task-path]").evaluateAll((items) =>
    items.map((item) => {
      const running = item.querySelector(".play-stop-button")?.classList.contains("stop")
      const state = item.classList.contains("completed") ? "done" : running ? "running" : "idle"
      return `${item.getAttribute("data-task-path") ?? ""} ${state}`
    }),
  )
  const timerFile = path.join(vaultDir, "TaskChute", "Logs", "running-task.json")
  const timers = fs.existsSync(timerFile) ? await readJsonFile<Array<{ taskPath: string; startTime: string }>>(timerFile) : []
  const humanNote = path.join(vaultDir, HUMAN)
  return {
    rows: rows.sort(),
    records: (await completedTaskPaths(vaultDir)).sort(),
    timers: timers.map(({ taskPath, startTime }) => `${taskPath} ${startTime}`).sort(),
    aiRuns: (await aiRuns(page)).map((run) => run.status),
    endedAiRuns: aiRunLogStatuses(vaultDir),
    humanNoteKept: fs.existsSync(humanNote) && fs.readFileSync(humanNote, "utf8").includes(WORDS),
    aiNoteKept: fs.existsSync(path.join(vaultDir, AI)),
  }
}

/** The pair once it has stayed the same for two seconds. */
async function settledPair(page: Page, vaultDir: string) {
  let last = await readPair(page, vaultDir)
  let since = Date.now()
  await expect
    .poll(async () => {
      const now = await readPair(page, vaultDir)
      if (JSON.stringify(now) !== JSON.stringify(last)) since = Date.now()
      last = now
      return Date.now() - since
    }, { timeout: 30_000 })
    .toBeGreaterThan(2_000)
  return last
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) })
}

async function openPairIn(state: State, humanIsRoutine: boolean, page: Page, vaultDir: string, home: string) {
  await enableAiTasks(page, writeFakeAgent(home).cli)
  await showBoard(page, "mixed")
  await createPair(page, humanIsRoutine)
  await openTaskChute(page)
  const both = [`${AI} ${state}`, `${HUMAN} ${state}`]
  const click = () => taskRow(page, HUMAN).locator(".play-stop-button").click()
  if (state !== "idle") await click()
  if (state === "done") {
    // The chat stays open after the answer, so a person finishes the pair.
    await expect.poll(async () => (await readPair(page, vaultDir)).aiRuns, { timeout: 30_000 }).toEqual(["running"])
    await settledPair(page, vaultDir)
    await click()
  }
  await expect.poll(async () => (await readPair(page, vaultDir)).rows, { timeout: 30_000 }).toEqual(both)
  const pair = await settledPair(page, vaultDir)
  expect(pair).toMatchObject({
    rows: both,
    records: state === "done" ? [AI, HUMAN] : [],
    ...{ idle: { aiRuns: [] }, running: { aiRuns: ["running"] }, done: STOPPED_AI }[state],
    humanNoteKept: true,
    aiNoteKept: true,
  })
  expect(pair.timers).toHaveLength(state === "running" ? 2 : 0)
  return pair
}

async function deleteAiFromSettings(page: Page, testInfo: TestInfo, alsoHuman?: boolean): Promise<void> {
  await taskRow(page, AI).locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Delete task" }).click()
  await answerQuestion(page, testInfo, alsoHuman)
}

/** The checkbox starts as the pair is handled without an answer: a human routine goes, another human task stays. */
async function answerQuestion(page: Page, testInfo: TestInfo, alsoHuman?: boolean): Promise<void> {
  const confirm = page.locator(".modal-container .mod-warning")
  await expect(confirm).toBeVisible()
  await picture(page, testInfo, "1-question")
  if (alsoHuman !== undefined) {
    const checkbox = page.locator(".modal-container").getByRole("checkbox", { name: /Also delete the linked "Write report"/ })
    await expect(checkbox).toBeChecked({ checked: !alsoHuman })
    await checkbox.click()
    await picture(page, testInfo, "1-question-answered")
  }
  await confirm.click()
}

async function deleteAiByRightClick(page: Page, testInfo: TestInfo, alsoHuman?: boolean): Promise<void> {
  await taskRow(page, AI).click({ button: "right" })
  const item = page.locator(".menu .menu-item", { hasText: "Delete task" })
  await expect(item).toBeVisible()
  await picture(page, testInfo, "1-right-click-menu")
  await item.click()
  await answerQuestion(page, testInfo, alsoHuman)
}

/** The pair after the deletion, and after the list is opened again. Judged by the caller, once both pictures are there. */
async function afterDeletion(page: Page, vaultDir: string, testInfo: TestInfo) {
  await expect(taskRow(page, AI)).toHaveCount(0)
  const deleted = await settledPair(page, vaultDir)
  await picture(page, testInfo, "2-deleted")
  await page.evaluate(() => window.app.workspace.detachLeavesOfType("taskchute-view"))
  await openTaskChute(page)
  const openedAgain = await settledPair(page, vaultDir)
  await picture(page, testInfo, "3-opened-again")
  return { deleted, openedAgain }
}

test.describe("Delete the AI task linked to a human task", () => {
  test.describe.configure({ timeout: 120_000 })

  for (const [how, deleteAi] of [
    ["from its settings", deleteAiFromSettings],
    ["by right click", deleteAiByRightClick],
  ] as const) {
    test(`deleting an AI task not started yet ${how} leaves the human task, which then starts alone`, async ({ obsidian, home }, testInfo) => {
      const { page, vaultDir } = obsidian
      const before = await openPairIn("idle", false, page, vaultDir, home!)

      await deleteAi(page, testInfo)

      const left = { ...before, rows: [`${HUMAN} idle`] }
      expect(await afterDeletion(page, vaultDir, testInfo)).toEqual({ deleted: left, openedAgain: left })

      await taskRow(page, HUMAN).locator(".play-stop-button").click()
      await expect.poll(async () => (await readPair(page, vaultDir)).rows).toEqual([`${HUMAN} running`])
      const started = await settledPair(page, vaultDir)
      await picture(page, testInfo, "4-human-started")
      expect(started).toEqual({ ...left, rows: [`${HUMAN} running`], timers: [expect.stringContaining(HUMAN)] })
    })
  }

  test("deleting the AI task at work stops the AI, and the human task goes on until it is finished", async ({ obsidian, home }, testInfo) => {
    const { page, vaultDir } = obsidian
    const before = await openPairIn("running", false, page, vaultDir, home!)

    await deleteAiFromSettings(page, testInfo)

    const left = {
      ...before,
      rows: [`${HUMAN} running`],
      timers: before.timers.filter((timer) => timer.startsWith(HUMAN)),
      ...STOPPED_AI,
    }
    expect(left.timers).toHaveLength(1)
    expect(await afterDeletion(page, vaultDir, testInfo)).toEqual({ deleted: left, openedAgain: left })

    await taskRow(page, HUMAN).locator(".play-stop-button").click()
    await expect.poll(async () => (await readPair(page, vaultDir)).rows).toEqual([`${HUMAN} done`])
    const finished = await settledPair(page, vaultDir)
    await picture(page, testInfo, "4-human-finished")
    expect(finished).toEqual({ ...left, rows: [`${HUMAN} done`], timers: [], records: [HUMAN] })
  })

  test("deleting the finished AI task leaves the finished human task, its record and its note", async ({ obsidian, home }, testInfo) => {
    const { page, vaultDir } = obsidian
    const before = await openPairIn("done", false, page, vaultDir, home!)

    await deleteAiFromSettings(page, testInfo)

    const left = { ...before, rows: [`${HUMAN} done`], records: [HUMAN] }
    expect(await afterDeletion(page, vaultDir, testInfo)).toEqual({ deleted: left, openedAgain: left })
  })

  for (const [how, deleteAi] of [
    ["from its settings", deleteAiFromSettings],
    ["by right click", deleteAiByRightClick],
  ] as const) {
    test(`checking the linked human task while deleting the AI task ${how} takes both, and the human note`, async ({ obsidian, home }, testInfo) => {
      const { page, vaultDir } = obsidian
      const before = await openPairIn("running", false, page, vaultDir, home!)

      await deleteAi(page, testInfo, true)

      const left = { ...before, rows: [], timers: [], humanNoteKept: false, ...STOPPED_AI }
      expect(await afterDeletion(page, vaultDir, testInfo)).toEqual({ deleted: left, openedAgain: left })
    })
  }

  test("unchecking a human routine while deleting the AI task leaves its row of today", async ({ obsidian, home }, testInfo) => {
    const { page, vaultDir } = obsidian
    const before = await openPairIn("idle", true, page, vaultDir, home!)

    await deleteAiFromSettings(page, testInfo, false)

    const left = { ...before, rows: [`${HUMAN} idle`] }
    expect(await afterDeletion(page, vaultDir, testInfo)).toEqual({ deleted: left, openedAgain: left })
  })

  for (const [name, state] of [["not started yet", "idle"], ["at work", "running"], ["finished", "done"]] as const) {
    test(`when both are routines, deleting the AI task ${name} takes the human row of today too and leaves both notes`, async ({ obsidian, home }, testInfo) => {
      const { page, vaultDir } = obsidian
      const before = await openPairIn(state, true, page, vaultDir, home!)

      await deleteAiFromSettings(page, testInfo)

      const left = { ...before, rows: [], records: [], timers: [], ...(state === "running" ? STOPPED_AI : {}) }
      expect(await afterDeletion(page, vaultDir, testInfo)).toEqual({ deleted: left, openedAgain: left })
    })
  }
})
