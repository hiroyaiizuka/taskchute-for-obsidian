import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import {
  TASK_FOLDER,
  aiRuns,
  enableAiTasks,
  openTaskChute,
  showBoard,
  stateOn,
  rowState,
  taskRow,
  todayKey,
  writeFakeClaude,
} from "../../helpers/aiTask"

// LEV-338: a task's ⚡ actions run when the user starts it. The AI task they
// start is only started — stopping the human task leaves it running.

const AI_TASK_ID = "tc-task-e2e-action-ai"
const HUMAN_PATH = `${TASK_FOLDER}/Stand-up.md`
const AI_PATH = `${TASK_FOLDER}/Summarise notes.md`
const MEETING_URL = "https://example.com/meet/standup"

function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split("-").map(Number)
  const date = new Date(y, m - 1, d + days)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

async function createNotes(page: Page, files: Array<[string, string]>): Promise<void> {
  await page.evaluate(
    async ([folder, entries]) => {
      const vault = window.app.vault as unknown as {
        getAbstractFileByPath(path: string): unknown
        createFolder(path: string): Promise<unknown>
        create(path: string, data: string): Promise<unknown>
      }
      if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder).catch(() => undefined)
      for (const [path, content] of entries) await vault.create(path, content)
    },
    [TASK_FOLDER, files] as const,
  )
  await page.waitForFunction(
    (paths) =>
      paths.every((p) => {
        const app = window.app as unknown as {
          metadataCache: { getCache(path: string): { frontmatter?: unknown } | null }
        }
        return !!app.metadataCache.getCache(p)?.frontmatter
      }),
    files.map(([path]) => path),
  )
}

/** Replaces window.open with a recorder, so no browser opens during the test. */
async function recordOpenedUrls(page: Page): Promise<void> {
  await page.evaluate(() => {
    const opened: string[] = []
    ;(window as unknown as { __openedUrls: string[] }).__openedUrls = opened
    window.open = (url?: string | URL) => {
      opened.push(String(url))
      return null
    }
  })
}

async function openedUrls(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __openedUrls: string[] }).__openedUrls)
}

async function frontmatterOf(page: Page, path: string): Promise<Record<string, unknown> | undefined> {
  return page.evaluate((p) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null }
    }
    return app.metadataCache.getCache(p)?.frontmatter
  }, path)
}

test("starting a human task opens its URL and starts its AI task, which keeps running after the human task stops", async ({
  obsidian,
}, testInfo) => {
  const { page } = obsidian
  await enableAiTasks(page, writeFakeClaude(testInfo.outputPath("bin"), "runs-until-killed"))
  const today = await todayKey(page)
  // The AI task belongs to tomorrow, so the action has to bring it to today.
  await createNotes(page, [
    [
      HUMAN_PATH,
      [
        "---",
        "tags:",
        "  - task",
        `target_date: "${today}"`,
        "task_actions:",
        "  - type: open_url",
        `    url: ${MEETING_URL}`,
        "  - type: run_ai_task",
        `    taskId: ${AI_TASK_ID}`,
        "---",
        "",
      ].join("\n"),
    ],
    [
      AI_PATH,
      [
        "---",
        "tags:",
        "  - task",
        `taskId: ${AI_TASK_ID}`,
        `target_date: "${addDays(today, 1)}"`,
        "ai_task: true",
        "ai_task_host: claude",
        "---",
        "",
        "## Prompt",
        "",
        "Summarise the meeting notes.",
        "",
      ].join("\n"),
    ],
  ])
  await openTaskChute(page, "human")
  await recordOpenedUrls(page)

  const human = taskRow(page, HUMAN_PATH)
  const ai = taskRow(page, AI_PATH)
  await expect(human).toBeVisible()
  await expect(human.locator(".task-actions-badge")).toBeVisible()
  await showBoard(page, "ai")
  await expect(ai).toHaveCount(0)
  await showBoard(page, "human")

  await human.locator(".play-stop-button").click()

  await expect.poll(() => rowState(human)).toBe("running")
  await expect.poll(() => stateOn(page, "ai", ai)).toBe("running")
  await expect.poll(() => aiRuns(page)).toEqual([{ taskPath: AI_PATH, status: "running" }])
  expect(await openedUrls(page)).toEqual([MEETING_URL])
  await expect.poll(async () => (await frontmatterOf(page, AI_PATH))?.["target_date"]).toBe(today)

  await showBoard(page, "human")
  await human.locator(".play-stop-button").click()

  await expect.poll(() => rowState(human)).toBe("done")
  // Only started, never coupled: the AI task is still running.
  await page.waitForTimeout(1_000)
  expect(await stateOn(page, "ai", ai)).toBe("running")
  expect(await aiRuns(page)).toEqual([{ taskPath: AI_PATH, status: "running" }])
  expect(await openedUrls(page)).toEqual([MEETING_URL])
})

test("an action set to open in the default browser hands its URL to the OS, not to Obsidian", async ({
  obsidian,
}) => {
  const { page } = obsidian
  const today = await todayKey(page)
  await createNotes(page, [
    [
      HUMAN_PATH,
      [
        "---",
        "tags:",
        "  - task",
        `target_date: "${today}"`,
        "task_actions:",
        "  - type: open_url",
        `    url: ${MEETING_URL}`,
        "    open_in: browser",
        "---",
        "",
      ].join("\n"),
    ],
  ])
  await openTaskChute(page, "human")
  await recordOpenedUrls(page)
  // Stand in for the OS: the real call would launch a browser on the runner.
  await page.evaluate(() => {
    const external: string[] = []
    ;(window as unknown as { __externalUrls: string[] }).__externalUrls = external
    const electron = (window as unknown as { require: (id: string) => unknown }).require(
      "electron",
    ) as { shell: { openExternal: (url: string) => Promise<void> } }
    electron.shell.openExternal = (url: string) => {
      external.push(url)
      return Promise.resolve()
    }
  })

  const human = taskRow(page, HUMAN_PATH)
  await human.locator(".play-stop-button").click()
  await expect.poll(() => rowState(human)).toBe("running")

  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __externalUrls: string[] }).__externalUrls),
    )
    .toEqual([MEETING_URL])
  expect(await openedUrls(page)).toEqual([])
})

test("the task menu's ⚡ Actions dialog saves the actions to the note", async ({ obsidian }) => {
  const { page } = obsidian
  const today = await todayKey(page)
  await createNotes(page, [
    [HUMAN_PATH, ["---", "tags:", "  - task", `target_date: "${today}"`, "---", ""].join("\n")],
  ])
  await openTaskChute(page)
  const human = taskRow(page, HUMAN_PATH)
  await expect(human).toBeVisible()
  await expect(human.locator(".task-actions-badge")).toHaveCount(0)

  await human.locator(".settings-task-button").click()
  await page.locator(".task-settings-tooltip .tooltip-item", { hasText: "Actions" }).click()
  const modal = page.locator(".modal.task-actions-modal")
  await expect(modal).toBeVisible()
  // It opens on one empty row with the cursor in it.
  await expect(modal.locator(".task-actions-row")).toHaveCount(1)
  await expect(modal.locator(".task-actions-url")).toBeFocused()
  await modal.locator(".task-actions-url").fill("zoom.us/j/1")
  // An empty row is ignored on save.
  await modal.locator(".task-actions-add").click()
  await modal.getByRole("button", { name: "Save" }).click()
  // A URL that cannot be opened turns red and keeps the dialog open.
  await expect(modal.locator(".task-actions-url").first()).toHaveClass(/is-invalid/)
  await expect(modal).toBeVisible()
  await modal.locator(".task-actions-url").first().fill(MEETING_URL)
  // Meeting links go to the default browser, so Zoom's own app can take them.
  await modal.locator(".task-actions-open-in").first().selectOption("browser")
  await modal.getByRole("button", { name: "Save" }).click()
  await expect(modal).toHaveCount(0)

  await expect
    .poll(async () => (await frontmatterOf(page, HUMAN_PATH))?.["task_actions"])
    .toEqual([{ type: "open_url", url: MEETING_URL, open_in: "browser" }])
  await expect(taskRow(page, HUMAN_PATH).locator(".task-actions-badge")).toBeVisible()
})

test("pressing the ⚡ on a row opens the same Actions dialog as the ⚙ menu, without starting the task", async ({ obsidian }) => {
  const { page } = obsidian
  const today = await todayKey(page)
  await createNotes(page, [
    [
      HUMAN_PATH,
      [
        "---",
        "tags:",
        "  - task",
        `target_date: "${today}"`,
        "task_actions:",
        "  - type: open_url",
        `    url: ${MEETING_URL}`,
        "---",
        "",
      ].join("\n"),
    ],
  ])
  await openTaskChute(page, "human")
  await recordOpenedUrls(page)
  const human = taskRow(page, HUMAN_PATH)

  await human.locator(".task-actions-badge").click()
  const modal = page.locator(".modal.task-actions-modal")
  await expect(modal).toBeVisible()
  await expect(modal.locator(".task-actions-url")).toHaveValue(MEETING_URL)
  await modal.locator(".task-actions-open-in").selectOption("browser")
  await modal.getByRole("button", { name: "Save" }).click()
  await expect(modal).toHaveCount(0)
  await expect
    .poll(async () => (await frontmatterOf(page, HUMAN_PATH))?.["task_actions"])
    .toEqual([{ type: "open_url", url: MEETING_URL, open_in: "browser" }])
  // Opening the dialog neither started the task nor opened the URL.
  expect(await rowState(taskRow(page, HUMAN_PATH))).toBe("idle")
  expect(await openedUrls(page)).toEqual([])
})
