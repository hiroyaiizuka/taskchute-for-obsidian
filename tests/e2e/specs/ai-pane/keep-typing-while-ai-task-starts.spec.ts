import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { writeCountedClaude } from "../../helpers/countedClaude"
import { createNotes } from "../../helpers/vault"

// LEV-689: an AI task that started at its time brought another tab to the
// front for a moment. What was typed after that was gone or went to the top of
// the note.

const NOTE = "Notes/Draft.md"
/** The note, with the typing on an empty line among others. */
const noteWith = (typed: string) => `---\nkind: draft\n---\nFirst line.\n\n${typed}\n\nLast line.\n`
const TYPING_LINE = 5
const DUE = `${TASK_FOLDER}/Morning summary.md`
const DUE_BEFORE = `${TASK_FOLDER}/Inbox review.md`

/** An AI task whose time has come: the next check starts it. */
async function addDue(page: Page, file: string): Promise<void> {
  const today = await todayKey(page)
  await createNotes(page, {
    [file]: [
      "---", "tags:", "  - task", `target_date: "${today}"`, 'scheduled_time: "00:00"', "ai_task: true", "ai_task_host: claude", "---",
      "", "## Prompt", "", "Summarize the notes.", "",
    ].join("\n"),
  })
}

/** The scheduler also checks when the window gets focus. */
const check = (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event("focus")))

/** Opens the note with the caret in it, and the AI task whose time has come: the next check starts it. */
async function writeInNote(page: Page, cli: string, taskChuteBeside = false): Promise<void> {
  await enableAiTasks(page, cli, "terminal")
  await createNotes(page, { [NOTE]: noteWith("") })
  if (taskChuteBeside) await openTaskChute(page)
  await page.evaluate(async ([file, line, split]) => {
    interface Editor { getValue(): string; setCursor(at: { line: number; ch: number }): void; focus(): void }
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      workspace: { getLeaf(newLeaf: false | "split"): { openFile(file: unknown): Promise<void>; view: { editor: Editor } } }
    }
    const leaf = app.workspace.getLeaf(split && "split")
    await leaf.openFile(app.vault.getAbstractFileByPath(file))
    leaf.view.editor.setCursor({ line, ch: 0 })
    leaf.view.editor.focus()
  }, [NOTE, TYPING_LINE, taskChuteBeside] as const)
  await addDue(page, DUE)
  await page.evaluate(() => {
    const seen = new Set<string>()
    ;(window as unknown as { seenTabs: Set<string> }).seenTabs = seen
    const look = () => {
      const tabs = document.querySelectorAll(".mod-root .workspace-tab-header")
      seen.add(Array.from(tabs, (tab) => tab.getAttribute("data-type")).join())
    }
    look()
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true })
  })
}

const started = async (page: Page) => (await aiRuns(page)).map((run) => run.taskPath)

/** The note has what was typed where it was typed and is otherwise as before, the caret is after it, and no other tab or pane came up. */
async function expectUndisturbed(page: Page, typed: string, tabs = "markdown"): Promise<void> {
  const now = () =>
    page.evaluate(() => {
      const { activeEditor, rightSplit } = window.app.workspace as unknown as {
        activeEditor: { editor: { getValue(): string; getCursor(): { line: number; ch: number }; hasFocus(): boolean } } | null
        rightSplit: { collapsed: boolean }
      }
      const editor = activeEditor?.editor
      return {
        text: editor?.getValue(),
        caret: [editor?.getCursor().line, editor?.getCursor().ch],
        focused: editor?.hasFocus(),
        tabs: [...(window as unknown as { seenTabs: Set<string> }).seenTabs],
        rightClosed: rightSplit.collapsed,
      }
    })
  await expect.poll(now).toEqual({ text: noteWith(typed), caret: [TYPING_LINE, typed.length], focused: true, tabs: [tabs], rightClosed: true })
}

test.describe("Go on writing in a note while an AI task starts at its time", () => {
  test("every key typed before, during and after the start is in the note", async ({ obsidian, home }) => {
    // The check that starts the task comes once a minute.
    test.setTimeout(150_000)
    const { page } = obsidian
    await writeInNote(page, writeCountedClaude(home!).cli)

    let typed = ""
    const type = async (word: string) => {
      await page.keyboard.type(word, { delay: 40 })
      typed += word
    }
    const end = Date.now() + 75_000
    for (let i = 0; Date.now() < end && (await started(page)).length === 0; i++) await type(`${i} `)
    for (let i = 0; i < 10; i++) await type(`after${i} `)

    expect(await started(page)).toEqual([DUE])
    await expectUndisturbed(page, typed)
    await openTaskChute(page)
    await expect.poll(() => rowState(taskRow(page, DUE))).toBe("running")
  })

  test("with TaskChute beside the note, its AI terminal comes up and every key stays in the note", async ({ obsidian, home }) => {
    const { page } = obsidian
    await writeInNote(page, writeCountedClaude(home!).cli, true)

    let typed = ""
    const type = async (word: string) => {
      await page.keyboard.type(word, { delay: 40 })
      typed += word
    }
    await type("before ")
    await check(page)
    for (let i = 0; i < 100 && (await started(page)).length === 0; i++) await type(`${i} `)
    await expect(page.locator(".ai-run-pane .xterm")).toBeVisible()
    for (let i = 0; i < 10; i++) await type(`after${i} `)

    expect(await started(page)).toEqual([DUE])
    await expectUndisturbed(page, typed, "taskchute-view,markdown")
  })

  test("a Japanese conversion under way goes on to its end", async ({ obsidian, home }) => {
    const { page } = obsidian
    await writeInNote(page, writeCountedClaude(home!).cli)
    const cdp = await page.context().newCDPSession(page)
    const convert = async (text: string) => {
      await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })
      await page.waitForTimeout(100)
    }

    await convert("きょう")
    await check(page)
    for (let i = 0; i < 100 && (await started(page)).length === 0; i++) await convert(i % 2 ? "今日は" : "きょうは")
    for (const text of ["今日はいい", "今日はいいてんき", "今日はいい天気"]) await convert(text)
    await cdp.send("Input.insertText", { text: "今日はいい天気" })

    expect(await started(page)).toEqual([DUE])
    await expectUndisturbed(page, "今日はいい天気")
  })

  test("typing to an AI goes on to that AI, and the one that started is a row away", async ({ obsidian, home }) => {
    const { page } = obsidian
    const claude = writeCountedClaude(home!)
    await enableAiTasks(page, claude.cli, "terminal")
    await openTaskChute(page)
    await addDue(page, DUE_BEFORE)
    await check(page)
    await expect.poll(() => claude.starts()).toBe(1)
    await page.locator(".ai-run-pane__body.is-active .xterm").click()

    let typed = ""
    const type = async (word: string) => {
      await page.keyboard.type(word, { delay: 40 })
      typed += word
    }
    await type("before ")
    await addDue(page, DUE)
    await check(page)
    for (let i = 0; i < 100 && (await started(page)).length === 1; i++) await type(`${i} `)
    const row = page.locator(".ai-run-pane__run", { hasText: "Morning summary" })
    await expect(row).toBeVisible()
    for (let i = 0; i < 10; i++) await type(`after${i} `)

    await expect.poll(() => claude.typedTo(1)).toBe(typed)
    await row.click()
    await page.keyboard.type("hello")
    await expect.poll(() => claude.typedTo(2)).toBe("hello")
    expect(claude.typedTo(1)).toBe(typed)
    expect(claude.starts()).toBe(2)
    expect(await started(page)).toEqual([DUE_BEFORE, DUE])
  })

  test("every key typed in a file open beside the AI terminals is in the file", async ({ obsidian, home }) => {
    const { page } = obsidian
    const claude = writeCountedClaude(home!)
    await enableAiTasks(page, claude.cli, "terminal")
    // The editor shows what is below the frontmatter: nothing yet.
    await createNotes(page, { "Notes/List.md": "---\nkind: draft\n---\n" })
    await openTaskChute(page)
    await addDue(page, DUE_BEFORE)
    await check(page)
    await expect.poll(() => claude.starts()).toBe(1)
    await page.locator(".ai-run-pane__sidebar-files").click()
    await page.locator(".ai-run-pane__file", { hasText: "Notes" }).click()
    await page.locator(".ai-run-pane__file", { hasText: "List.md" }).click()
    await page.locator(".ai-run-pane__file-edit").click()
    const file = page.locator(".ai-run-pane__file-editor .cm-content")
    await file.click()

    let typed = ""
    const type = async (word: string) => {
      await page.keyboard.type(word, { delay: 40 })
      typed += word
    }
    await type("before ")
    await addDue(page, DUE)
    await check(page)
    for (let i = 0; i < 100 && (await started(page)).length === 1; i++) await type(`${i} `)
    await expect(page.locator(".ai-run-pane__tab", { hasText: "Morning summary" })).toBeVisible()
    for (let i = 0; i < 10; i++) await type(`after${i} `)

    expect(await started(page)).toEqual([DUE_BEFORE, DUE])
    await expect.poll(() => file.textContent()).toBe(typed)
    await expect(file).toBeFocused()
    await expect.poll(() => claude.starts()).toBe(2)
    expect([claude.typedTo(1), claude.typedTo(2)]).toEqual(["", ""])
  })
})
