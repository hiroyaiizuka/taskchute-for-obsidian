import fs from "node:fs"
import path from "node:path"
import type { Page, TestInfo } from "@playwright/test"
import { expect, test } from "../../fixtures"
import { TASK_FOLDER, openTaskChute, rowState, taskRow, todayKey } from "../../helpers/aiTask"
import {
  STARTUP_ID_SENTINEL_SEED,
  assetsDir,
  extractNoteTaskIds,
  readRunningTimers,
  recordObservation,
  waitForStartupTaskIdsToFinish,
  waitForTaskListSettled,
} from "../../helpers/tc554"
import { createNotes } from "../../helpers/vault"

// PR #554 operation 1: starting a timer on a task note that has no taskId yet
// while the note is open in the editor with unsaved typing (within Obsidian's
// ~2s autosave window). Every typed character must survive in the editor and on
// disk, exactly one taskId must be added, and subsequent keys must land at the caret.

const TYPING_LINE_MARKER = "__TC554_TYPING_LINE__"
const bodyWith = (typed: string): string => `First line.\n\n${typed}\n\nLast line.\n`
const noteTemplate = (today: string, typed = ""): string =>
  `---\ntags:\n  - task\ntarget_date: "${today}"\n---\n${bodyWith(typed)}`

export function deriveTypingLine(today: string): number {
  const line = noteTemplate(today, TYPING_LINE_MARKER).split("\n").indexOf(TYPING_LINE_MARKER)
  if (line < 0) throw new Error("Could not derive typing line from note template")
  return line
}

function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
}

function caretMatchesTypedLine(text: string, caret: [number, number], expectedTyped: string): boolean {
  const lines = text.split(/\r?\n/)
  const lineIndex = lines.indexOf(expectedTyped)
  if (lineIndex < 2 || lineIndex + 2 >= lines.length) return false
  return (
    lines[lineIndex - 2] === "First line." &&
    lines[lineIndex - 1] === "" &&
    lines[lineIndex + 1] === "" &&
    lines[lineIndex + 2] === "Last line." &&
    caret[0] === lineIndex &&
    caret[1] === expectedTyped.length
  )
}

async function openEditorBesideTaskChute(page: Page, taskPath: string, typingLine: number): Promise<void> {
  // Background-spawned Electron windows on macOS do not always gain OS key-window
  // focus (`document.hasFocus()`), which CodeMirror 6's `hasFocus()` requires.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true })

  await openTaskChute(page)
  await waitForTaskListSettled(page)
  await page.evaluate(
    async ([file, line]) => {
      interface Editor {
        getValue(): string
        setCursor(at: { line: number; ch: number }): void
        focus(): void
      }
      const app = window.app as unknown as {
        vault: { getAbstractFileByPath(p: string): unknown }
        workspace: {
          leftSplit?: { collapse?: () => void }
          getLeaf(kind: "split"): {
            openFile(target: unknown): Promise<void>
            view: { editor: Editor }
          }
          setActiveLeaf(leaf: unknown, options?: { focus?: boolean }): void
        }
      }
      app.workspace.leftSplit?.collapse?.()
      const leaf = app.workspace.getLeaf("split")
      await leaf.openFile(app.vault.getAbstractFileByPath(file))
      app.workspace.setActiveLeaf(leaf, { focus: true })
      leaf.view.editor.setCursor({ line, ch: 0 })
      leaf.view.editor.focus()
    },
    [taskPath, typingLine] as const,
  )
  await expect(page.locator(".taskchute-view-root")).toBeVisible()
  await expect(page.locator(".markdown-source-view.mod-cm6 .cm-content")).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(
        ([target, line]) => {
          interface MarkdownLeaf {
            view?: {
              file?: { path?: string }
              editor?: {
                setCursor(at: { line: number; ch: number }): void
                getCursor(): { line: number; ch: number }
                focus(): void
                hasFocus(): boolean
              }
            }
          }
          const app = window.app as unknown as {
            workspace: {
              getLeavesOfType(type: string): MarkdownLeaf[]
              setActiveLeaf(leaf: unknown, options?: { focus?: boolean }): void
            }
          }
          const leaf = app.workspace.getLeavesOfType("markdown").find((l) => l.view?.file?.path === target)
          const editor = leaf?.view?.editor
          if (!leaf || !editor) return false
          if (!editor.hasFocus()) {
            app.workspace.setActiveLeaf(leaf, { focus: true })
            editor.focus()
          }
          const cur = editor.getCursor()
          if (cur.line !== line || cur.ch !== 0) {
            editor.setCursor({ line, ch: 0 })
          }
          const settled = editor.getCursor()
          return editor.hasFocus() && settled.line === line && settled.ch === 0
        },
        [taskPath, typingLine] as const,
      ),
    )
    .toBe(true)
}

interface EditorSnapshot {
  text: string
  body: string
  caret: [number, number]
  focused: boolean
  dirty: boolean
}

async function readEditor(page: Page, taskPath: string): Promise<EditorSnapshot> {
  const raw = await page.evaluate((target) => {
    interface MarkdownLeaf {
      view?: {
        file?: { path?: string }
        data?: string
        requestSave?: unknown
        clear?: () => void
        editor?: {
          getValue(): string
          getCursor(): { line: number; ch: number }
          hasFocus(): boolean
        }
      }
    }
    const leaves = window.app.workspace.getLeavesOfType("markdown") as MarkdownLeaf[]
    const match = leaves.find((leaf) => leaf.view?.file?.path === target)
    const editor = match?.view?.editor
    const text = editor?.getValue() ?? ""
    const cursor = editor?.getCursor() ?? { line: -1, ch: -1 }
    // MarkdownView keeps `view.data` at what it last read/saved on disk.
    const dirty = typeof match?.view?.data === "string" ? match.view.data !== text : false
    return {
      text,
      caret: [cursor.line, cursor.ch] as [number, number],
      focused: editor?.hasFocus() ?? false,
      dirty,
    }
  }, taskPath)
  return { ...raw, body: stripFrontmatter(raw.text) }
}

/** Restores keyboard focus to the open markdown editor without calling setCursor. */
async function focusEditorPreservingCaret(page: Page, taskPath: string): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((target) => {
        interface MarkdownLeaf {
          view?: {
            file?: { path?: string }
            editor?: { focus(): void; hasFocus(): boolean }
          }
        }
        const app = window.app as unknown as {
          workspace: {
            getLeavesOfType(type: string): MarkdownLeaf[]
            setActiveLeaf(leaf: unknown, options?: { focus?: boolean }): void
          }
        }
        const leaf = app.workspace.getLeavesOfType("markdown").find((l) => l.view?.file?.path === target)
        if (!leaf) throw new Error(`No markdown leaf for ${target}`)
        if (!leaf.view?.editor?.hasFocus()) {
          app.workspace.setActiveLeaf(leaf, { focus: true })
          leaf.view?.editor?.focus()
        }
        return leaf.view?.editor?.hasFocus() ?? false
      }, taskPath),
    )
    .toBe(true)
}

async function flushEditorIfDirty(page: Page, taskPath: string): Promise<void> {
  await page.evaluate(async (target) => {
    interface MarkdownLeaf {
      view?: {
        file?: { path?: string }
        save?: () => Promise<void>
      }
    }
    const leaves = window.app.workspace.getLeavesOfType("markdown") as MarkdownLeaf[]
    const leaf = leaves.find((l) => l.view?.file?.path === target)
    await leaf?.view?.save?.()
  }, taskPath)
}

async function saveShot(page: Page, testInfo: TestInfo, relPath: string, label: string): Promise<void> {
  const png = await page.screenshot()
  await testInfo.attach(label, { body: png, contentType: "image/png" })
  const outRoot = assetsDir()
  if (outRoot) {
    const dest = path.join(outRoot, relPath)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, png)
  }
}

async function observeUndo(
  page: Page,
  vaultDir: string,
  taskPath: string,
  testInfo: TestInfo,
  variant: string,
): Promise<void> {
  await focusEditorPreservingCaret(page, taskPath)
  const shortcut = process.platform === "darwin" ? "Meta+z" : "Control+z"
  await page.keyboard.press(shortcut)
  const afterPressEditor = await readEditor(page, taskPath)
  await flushEditorIfDirty(page, taskPath)
  const diskAfterSave = fs.readFileSync(path.join(vaultDir, taskPath), "utf8")
  const afterSaveEditor = await readEditor(page, taskPath)
  await recordObservation(testInfo, `op1-undo-${variant}`, {
    op: 1,
    variant,
    shortcut,
    editorImmediatelyAfterUndo: {
      body: afterPressEditor.body,
      taskIds: extractNoteTaskIds(afterPressEditor.text),
      caret: afterPressEditor.caret,
    },
    afterSave: {
      editorBody: afterSaveEditor.body,
      editorTaskIds: extractNoteTaskIds(afterSaveEditor.text),
      diskBody: stripFrontmatter(diskAfterSave),
      diskTaskIds: extractNoteTaskIds(diskAfterSave),
    },
  })
}

test.describe("Type in a task note without an ID while starting its timer", () => {
  test.use({ seedVault: STARTUP_ID_SENTINEL_SEED })

  test("keeps unsaved text in the editor and on disk, adds one taskId and keeps the caret after clicking start", async ({
    obsidian,
  }, testInfo) => {
    const { page, vaultDir } = obsidian
    await page.setViewportSize({ width: 1280, height: 800 })
    await waitForStartupTaskIdsToFinish(page, vaultDir)
    const today = await todayKey(page)
    const taskPath = `${TASK_FOLDER}/Draft outline.md`
    const fullPath = path.join(vaultDir, taskPath)
    const initial = noteTemplate(today)
    const typingLine = deriveTypingLine(today)
    expect(typingLine).toBe(7)

    await createNotes(page, { [taskPath]: initial })
    expect(extractNoteTaskIds(fs.readFileSync(fullPath, "utf8"))).toEqual([])

    await openEditorBesideTaskChute(page, taskPath, typingLine)
    const row = taskRow(page, taskPath)
    await expect(row).toBeVisible()

    const settledPrefix = "Draft intro "
    const unsavedChunk = "unsaved "
    const afterClick = "and typed right after."
    const expectedTyped = `${settledPrefix}${unsavedChunk}${afterClick}`

    // Type the opening words, capture the before-start screenshot, and wait for
    // Obsidian's 2s autosave of `settledPrefix` to finish so `unsavedChunk` gets
    // a fresh, full 2s autosave window with no pending timer behind it.
    await page.keyboard.type(settledPrefix, { delay: 8 })
    expect((await readEditor(page, taskPath)).body).toBe(bodyWith(settledPrefix))
    await saveShot(page, testInfo, "op1/before-play.png", "op1-before-play")
    await expect
      .poll(() => stripFrontmatter(fs.readFileSync(fullPath, "utf8")), { timeout: 10_000 })
      .toBe(bodyWith(settledPrefix))

    // Now type a short unsaved phrase and immediately verify on disk + press start
    // with zero heavy operations in between.
    await page.keyboard.type(unsavedChunk, { delay: 5 })
    const editorBeforePlay = await readEditor(page, taskPath)
    expect(editorBeforePlay.body).toBe(bodyWith(`${settledPrefix}${unsavedChunk}`))

    const diskRightBeforePlay = fs.readFileSync(fullPath, "utf8")
    expect(extractNoteTaskIds(diskRightBeforePlay), "note must still lack taskId before start").toEqual([])
    expect(
      diskRightBeforePlay,
      "latest typed text must still be unsaved on disk when pressing start",
    ).not.toContain(unsavedChunk)

    try {
      await row.locator(".play-stop-button").click()
      await focusEditorPreservingCaret(page, taskPath)
      await page.keyboard.type(afterClick, { delay: 12 })

      await expect.poll(() => rowState(row)).toBe("running")
      // Wait for both the taskId assignment and Obsidian's own autosave to settle on disk.
      await expect
        .poll(
          () => {
            const disk = fs.readFileSync(fullPath, "utf8")
            return {
              ids: extractNoteTaskIds(disk).length,
              body: stripFrontmatter(disk),
            }
          },
          { timeout: 15_000 },
        )
        .toEqual({
          ids: 1,
          body: bodyWith(expectedTyped),
        })

      await expect
        .poll(async () => {
          const snap = await readEditor(page, taskPath)
          return {
            body: snap.body,
            caretAtEndOfTypedLine: caretMatchesTypedLine(snap.text, snap.caret, expectedTyped),
            ids: extractNoteTaskIds(snap.text).length,
          }
        })
        .toEqual({
          body: bodyWith(expectedTyped),
          caretAtEndOfTypedLine: true,
          ids: 1,
        })

      const finalDisk = fs.readFileSync(fullPath, "utf8")
      const [assignedId] = extractNoteTaskIds(finalDisk)
      expect(assignedId).toMatch(/^tc-task-/)

      await expect
        .poll(async () => {
          const timers = await readRunningTimers(vaultDir)
          return timers.map((t) => t.noteId ?? t.taskId)
        })
        .toEqual([assignedId])

      // Outwait another full 2s autosave cycle and re-verify both editor and disk
      // so any delayed overwrite or editor reload after passing is caught.
      await page.waitForTimeout(2_500)
      const settledDisk = fs.readFileSync(fullPath, "utf8")
      expect(extractNoteTaskIds(settledDisk)).toEqual([assignedId])
      expect(stripFrontmatter(settledDisk)).toBe(bodyWith(expectedTyped))
      const settledEditor = await readEditor(page, taskPath)
      expect({
        body: settledEditor.body,
        caretAtEndOfTypedLine: caretMatchesTypedLine(settledEditor.text, settledEditor.caret, expectedTyped),
        ids: extractNoteTaskIds(settledEditor.text),
      }).toEqual({
        body: bodyWith(expectedTyped),
        caretAtEndOfTypedLine: true,
        ids: [assignedId],
      })

      await saveShot(page, testInfo, "op1/after-play.png", "op1-after-play")
      await observeUndo(page, vaultDir, taskPath, testInfo, "click-then-type")
    } finally {
      const editorEnd = await readEditor(page, taskPath).catch(() => null)
      const diskEnd = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : ""
      await recordObservation(testInfo, "op1-final-state-click-then-type", {
        op: 1,
        variant: "click-then-type",
        editor: editorEnd,
        disk: diskEnd,
      })
    }
  })

  test("keeps every keystroke when start triggers while typing continues without pause", async ({
    obsidian,
  }, testInfo) => {
    const { page, vaultDir } = obsidian
    await page.setViewportSize({ width: 1280, height: 800 })
    await waitForStartupTaskIdsToFinish(page, vaultDir)
    const today = await todayKey(page)
    const taskPath = `${TASK_FOLDER}/Continuous note.md`
    const fullPath = path.join(vaultDir, taskPath)
    const initial = noteTemplate(today)
    const typingLine = deriveTypingLine(today)
    expect(typingLine).toBe(7)

    await createNotes(page, { [taskPath]: initial })
    expect(extractNoteTaskIds(fs.readFileSync(fullPath, "utf8"))).toEqual([])

    await openEditorBesideTaskChute(page, taskPath, typingLine)
    const row = taskRow(page, taskPath)
    await expect(row).toBeVisible()

    // Settle `prefix` onto disk first so the continuous typing burst (`m0 ` ..)
    // starts with a fresh 2s autosave window and no earlier save timer behind it.
    const prefix = "p0 "
    await page.keyboard.type(prefix, { delay: 8 })
    await expect
      .poll(() => stripFrontmatter(fs.readFileSync(fullPath, "utf8")), { timeout: 10_000 })
      .toBe(bodyWith(prefix))

    const diskBefore = fs.readFileSync(fullPath, "utf8")
    expect(extractNoteTaskIds(diskBefore)).toEqual([])

    const duringWords = ["m0 ", "m1 ", "m2 ", "m3 ", "m4 "]
    const postWords = ["end0 ", "end1 "]
    const expectedTyped = `${prefix}${duringWords.join("")}${postWords.join("")}`

    let unsavedAtTrigger = false
    let idlessAtTrigger = false

    const triggerWhileTyping = async (): Promise<void> => {
      await page.waitForFunction(
        ([target, marker]) => {
          interface MarkdownLeaf {
            view?: { file?: { path?: string }; editor?: { getValue(): string } }
          }
          const leaves = window.app.workspace.getLeavesOfType("markdown") as MarkdownLeaf[]
          const leaf = leaves.find((l) => l.view?.file?.path === target)
          return (leaf?.view?.editor?.getValue() ?? "").includes(marker)
        },
        [taskPath, "m0 "] as const,
      )
      const diskAtTrigger = fs.readFileSync(fullPath, "utf8")
      unsavedAtTrigger = !diskAtTrigger.includes("m0 ")
      idlessAtTrigger = extractNoteTaskIds(diskAtTrigger).length === 0
      // Dispatch click without moving keyboard focus away from CodeMirror.
      await row.locator(".play-stop-button").dispatchEvent("click")
    }

    try {
      await Promise.all([
        (async () => {
          for (const word of duringWords) {
            await page.keyboard.type(word, { delay: 15 })
          }
          await expect.poll(() => rowState(row)).toBe("running")
          for (const word of postWords) {
            await page.keyboard.type(word, { delay: 15 })
          }
        })(),
        triggerWhileTyping(),
      ])

      expect(idlessAtTrigger, "note must still lack taskId at the moment start triggered").toBe(true)
      expect(unsavedAtTrigger, "mid-typing text must still be unsaved on disk when start triggered").toBe(true)

      await expect
        .poll(
          () => {
            const disk = fs.readFileSync(fullPath, "utf8")
            return {
              ids: extractNoteTaskIds(disk).length,
              body: stripFrontmatter(disk),
            }
          },
          { timeout: 15_000 },
        )
        .toEqual({
          ids: 1,
          body: bodyWith(expectedTyped),
        })

      await expect
        .poll(async () => {
          const snap = await readEditor(page, taskPath)
          return {
            body: snap.body,
            caretAtEndOfTypedLine: caretMatchesTypedLine(snap.text, snap.caret, expectedTyped),
            focused: snap.focused,
            ids: extractNoteTaskIds(snap.text).length,
          }
        })
        .toEqual({
          body: bodyWith(expectedTyped),
          caretAtEndOfTypedLine: true,
          focused: true,
          ids: 1,
        })

      // Outwait another full 2s autosave cycle and re-verify both editor and disk.
      await page.waitForTimeout(2_500)
      const settledDisk = fs.readFileSync(fullPath, "utf8")
      const [assignedId] = extractNoteTaskIds(settledDisk)
      expect(assignedId).toMatch(/^tc-task-/)
      expect(extractNoteTaskIds(settledDisk)).toEqual([assignedId])
      expect(stripFrontmatter(settledDisk)).toBe(bodyWith(expectedTyped))
      const settledEditor = await readEditor(page, taskPath)
      expect({
        body: settledEditor.body,
        caretAtEndOfTypedLine: caretMatchesTypedLine(settledEditor.text, settledEditor.caret, expectedTyped),
        focused: settledEditor.focused,
        ids: extractNoteTaskIds(settledEditor.text),
      }).toEqual({
        body: bodyWith(expectedTyped),
        caretAtEndOfTypedLine: true,
        focused: true,
        ids: [assignedId],
      })

      await observeUndo(page, vaultDir, taskPath, testInfo, "continuous-typing")
    } finally {
      const editorEnd = await readEditor(page, taskPath).catch(() => null)
      const diskEnd = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, "utf8") : ""
      await recordObservation(testInfo, "op1-final-state-continuous-typing", {
        op: 1,
        variant: "continuous-typing",
        editor: editorEnd,
        disk: diskEnd,
      })
    }
  })
})
