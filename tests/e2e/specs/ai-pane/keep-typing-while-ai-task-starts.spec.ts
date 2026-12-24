import type { Page } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, aiRuns, enableAiTasks, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import { writeFakeAgent } from "../../helpers/fakeAgent"
import { createNotes } from "../../helpers/vault"

// LEV-689: an AI task that started at its time brought another tab to the
// front for a moment. What was typed after that was gone or went to the top of
// the note.

const NOTE = "Notes/Draft.md"
/** The note, with the typing on an empty line among others. */
const noteWith = (typed: string) => `---\nkind: draft\n---\nFirst line.\n\n${typed}\n\nLast line.\n`
const TYPING_LINE = 5
const DUE = `${TASK_FOLDER}/Morning summary.md`

/** Opens the note with the caret in it, and the AI task whose time has come: the next check starts it. */
async function writeInNote(page: Page, cli: string): Promise<void> {
  await enableAiTasks(page, cli)
  const today = await todayKey(page)
  await createNotes(page, { [NOTE]: noteWith("") })
  await page.evaluate(async ([file, line]) => {
    interface Editor { getValue(): string; setCursor(at: { line: number; ch: number }): void; focus(): void }
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown }
      workspace: { getLeaf(newLeaf: boolean): { openFile(file: unknown): Promise<void>; view: { editor: Editor } } }
    }
    const leaf = app.workspace.getLeaf(false)
    await leaf.openFile(app.vault.getAbstractFileByPath(file))
    leaf.view.editor.setCursor({ line, ch: 0 })
    leaf.view.editor.focus()
  }, [NOTE, TYPING_LINE] as const)
  await createNotes(page, {
    [DUE]: [
      "---", "tags:", "  - task", `target_date: "${today}"`, 'scheduled_time: "00:00"', "ai_task: true", "ai_task_host: claude", "---",
      "", "## Prompt", "", "Summarize the notes.", "",
    ].join("\n"),
  })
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
async function expectUndisturbed(page: Page, typed: string): Promise<void> {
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
  await expect.poll(now).toEqual({ text: noteWith(typed), caret: [TYPING_LINE, typed.length], focused: true, tabs: ["markdown"], rightClosed: true })
}

test.describe("Go on writing in a note while an AI task starts at its time", () => {
  test("every key typed before, during and after the start is in the note", async ({ obsidian, home }) => {
    // The check that starts the task comes once a minute.
    test.setTimeout(150_000)
    const { page } = obsidian
    await writeInNote(page, writeFakeAgent(home!).cli)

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

  test("a Japanese conversion under way goes on to its end", async ({ obsidian, home }) => {
    const { page } = obsidian
    await writeInNote(page, writeFakeAgent(home!).cli)
    const cdp = await page.context().newCDPSession(page)
    const convert = async (text: string) => {
      await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })
      await page.waitForTimeout(100)
    }

    await convert("きょう")
    // The scheduler also checks when the window gets focus.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    for (let i = 0; i < 100 && (await started(page)).length === 0; i++) await convert(i % 2 ? "今日は" : "きょうは")
    for (const text of ["今日はいい", "今日はいいてんき", "今日はいい天気"]) await convert(text)
    await cdp.send("Input.insertText", { text: "今日はいい天気" })

    expect(await started(page)).toEqual([DUE])
    await expectUndisturbed(page, "今日はいい天気")
  })
})
