
// Item 260, throwaway: appended to the head of edit-goal.spec.ts (its helpers), run on 3.1.15, #549, #553 before and after.
// Made-up notes only. It records what happens; the JSON is judged outside. It asserts only that the scene was set up.
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

test.use({ language: "ja" })
test.setTimeout(900_000)

const MEDIA = process.env.HOME260_MEDIA ?? ""
const CASES = JSON.parse(fs.readFileSync(process.env.HOME260_CASES ?? "", "utf8")) as Record<string, string>
const HEAD = "---\nstatus: todo\n---\n"
const OTHER = `${GOALS}/zz-other.md`
const OTHER_LINES = ["---", "status: todo", "---", "## 目的", "", "ほかのゴール。", ""]

type Field = "purpose" | "successLine" | "notes"
type Fields = Record<Field, string>

const save = (name: string, data: unknown) => fs.writeFileSync(path.join(MEDIA, `${name}.json`), JSON.stringify(data, null, 1))
const shot = async (page: Page, name: string) => fs.writeFileSync(path.join(MEDIA, `${name}.png`), await page.screenshot())
const area = (page: Page, key: Field) => page.locator(`.goals-view__text--${key}`)
const latest = (page: Page) => page.locator(".goals-view__detail-body .taskchute-show-latest")
const fields = (page: Page): Promise<Fields> =>
  page.evaluate(
    () =>
      Object.fromEntries(
        [...document.querySelectorAll<HTMLTextAreaElement>(".goals-view__detail-body textarea[data-section]")].map((el) => [el.dataset.section, el.value]),
      ) as never,
  )
const notices = (page: Page) => page.locator(".notice").allTextContents()
const clearNotices = (page: Page) => page.evaluate(() => document.querySelectorAll(".notice").forEach((el) => el.remove()))
const item = (page: Page, file: string) => page.locator(`.goals-view__item[data-goal-path="${file}"]`)

async function open(page: Page, file: string): Promise<void> {
  await item(page, file).click()
  await expect(page.locator(`.goals-view__detail-body[data-goal-path="${file}"]`)).toBeVisible()
}

/** A save that failed on the older products logs one error by design; anything else still fails the test. */
function dropSaveErrors(errors: string[]): number {
  const rest = errors.filter((line) => !/^\[error\] \[Goals\] Could not save the goal/.test(line))
  const dropped = errors.length - rest.length
  errors.splice(0, errors.length, ...rest)
  return dropped
}

async function settled(page: Page, file: string, before: string): Promise<void> {
  await expect
    .poll(async () => (await readNote(page, file)) !== before || (await page.locator(".notice").count()) > 0, { timeout: 4000 })
    .toBe(true)
    .catch(() => undefined)
  await page.waitForTimeout(150)
}

const modify = (page: Page, file: string, text: string) =>
  page.evaluate(
    async ([target, data]) => {
      const vault = window.app.vault as unknown as { getAbstractFileByPath(path: string): unknown; modify(file: unknown, data: string): Promise<void> }
      await vault.modify(vault.getAbstractFileByPath(target), data)
    },
    [file, text] as const,
  )

const part = (shown: string) =>
  shown.startsWith("初稿。") ? shown.replace("初稿。", "改稿。")
    : shown.startsWith("- 手順") ? shown.replace("手順", "手順を確認")
      : shown.startsWith("x\n") ? shown.replace(/^x/, "Updated")
        : shown.startsWith("Build") ? shown.replace(/^Build/, "Updated")
          : shown ? `改稿。\n${shown}` : "改稿。"

const OPS: Record<string, [Field, (shown: string) => string]> = {
  all: ["purpose", () => "Preview"],
  part: ["purpose", part],
  clear: ["purpose", () => ""],
  success: ["successLine", () => "Two"],
  successClear: ["successLine", () => ""],
  notes: ["notes", () => "Preview"],
  notesClear: ["notes", () => ""],
}

test("facts: every case and edit", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  const notes: Record<string, string[]> = { [OTHER]: OTHER_LINES }
  const source = (id: string) => (CASES[id].startsWith("---\n") ? CASES[id] : HEAD + CASES[id])
  for (const id of Object.keys(CASES)) for (const op of Object.keys(OPS)) notes[`${GOALS}/${id}-${op}.md`] = source(id).split("\n")
  await createNotes(page, notes)
  await openGoalScreen(page)
  const rows: unknown[] = []
  for (const id of Object.keys(CASES)) {
    for (const [op, [key, value]] of Object.entries(OPS)) {
      const file = `${GOALS}/${id}-${op}.md`
      const before = source(id)
      await open(page, file)
      await clearNotices(page)
      const shown = await fields(page)
      const typed = value(shown[key])
      if (typed === shown[key]) continue
      await area(page, key).fill(typed)
      await area(page, key).blur()
      await settled(page, file, before)
      const said = await notices(page)
      const left = await fields(page)
      const after = await readNote(page, file)
      await open(page, OTHER)
      const other = await fields(page)
      await open(page, file)
      const back = await fields(page)
      const buttons = await latest(page).allTextContents()
      let discarded: Fields | null = null
      if (buttons.length) {
        await latest(page).first().click()
        await expect(latest(page)).toHaveCount(0)
        discarded = await fields(page)
      }
      const last = await readNote(page, file)
      rows.push({ id, op, key, before, shown, typed, notices: said, left, after, other, back, buttons, discarded, last, logged: dropSaveErrors(obsidian.errors) })
    }
  }
  save("facts", rows)
  expect(await readNote(page, OTHER)).toBe(OTHER_LINES.join("\n"))
})

test("facts: what Obsidian itself takes for a heading", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  const ids = Object.keys(CASES)
  await createNotes(page, Object.fromEntries(ids.map((id) => [`${GOALS}/${id}.md`, (CASES[id].startsWith("---\n") ? CASES[id] : HEAD + CASES[id]).split("\n")])))
  const seen: Record<string, unknown> = {}
  for (const id of ids) {
    const file = `${GOALS}/${id}.md`
    const headings = await page.evaluate((target) => {
      const app = window.app as unknown as { metadataCache: { getCache(path: string): { headings?: { heading: string; level: number; position: { start: { line: number } } }[] } | null } }
      return (app.metadataCache.getCache(target)?.headings ?? []).map((h) => ({ text: h.heading, level: h.level, line: h.position.start.line }))
    }, file)
    await page.evaluate(async (target) => {
      const app = window.app as unknown as {
        vault: { getAbstractFileByPath(path: string): unknown }
        workspace: { getLeaf(kind: boolean): { openFile(file: unknown, state: unknown): Promise<void> } }
      }
      await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(target), { state: { mode: "preview" } })
    }, file)
    const view = page.locator(".workspace-leaf.mod-active .markdown-preview-view")
    await expect(view).toBeVisible()
    await page.waitForTimeout(500)
    const rendered = await view.evaluate((root) => ({
      headings: [...root.querySelectorAll("h1,h2,h3,h4,h5,h6")].filter((el) => !el.classList.contains("inline-title")).map((el) => `${el.tagName} ${el.textContent}`),
      code: [...root.querySelectorAll("pre code")].map((el) => el.textContent),
    }))
    seen[id] = { headings, rendered }
    if (!id.startsWith("C")) await shot(page, `reading-${id}`)
  }
  save("headings", seen)
})

test("facts: leaving at once, renaming and a sync keep the text with its own goal", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  const note = HEAD + CASES["1"]
  const names = ["quick", "rename", "sync", "two"]
  await createNotes(page, { [OTHER]: OTHER_LINES, [`${GOALS}/plain.md`]: CASES.C3.split("\n"), ...Object.fromEntries(names.map((n) => [`${GOALS}/${n}.md`, note.split("\n")])) })
  await openGoalScreen(page)
  const out: Record<string, unknown> = {}
  const state = async (file: string) => ({ fields: await fields(page), buttons: await latest(page).allTextContents(), note: await readNote(page, file), notices: await notices(page) })

  // Straight from the field to another goal, and straight back.
  const quick = `${GOALS}/quick.md`
  await open(page, quick)
  await area(page, "purpose").fill("急いで書いた文")
  await item(page, OTHER).click()
  const passing = await fields(page)
  await item(page, quick).click()
  await expect(page.locator(`.goals-view__detail-body[data-goal-path="${quick}"]`)).toBeVisible()
  await page.waitForTimeout(800)
  out.quick = { passing, back: await state(quick), other: await readNote(page, OTHER) }

  // An ordinary save, leaving and coming back at once: nothing may look unsaved afterwards.
  const plain = `${GOALS}/plain.md`
  await open(page, plain)
  await clearNotices(page)
  await area(page, "purpose").fill("普通に書いた文")
  await item(page, OTHER).click()
  await item(page, plain).click()
  await expect(page.locator(`.goals-view__detail-body[data-goal-path="${plain}"]`)).toBeVisible()
  await page.waitForTimeout(1500)
  out.plain = await state(plain)

  // Two fields at once.
  const two = `${GOALS}/two.md`
  await open(page, two)
  await clearNotices(page)
  await area(page, "purpose").fill("目的の入力")
  await area(page, "successLine").fill("達成ラインの入力")
  await area(page, "notes").fill("メモの入力")
  await item(page, OTHER).click()
  await page.waitForTimeout(800)
  await open(page, two)
  out.two = await state(two)

  // Renamed elsewhere while the text waits.
  const rename = `${GOALS}/rename.md`
  await open(page, rename)
  await clearNotices(page)
  await area(page, "purpose").fill("改名の前の入力")
  await area(page, "purpose").blur()
  await settled(page, rename, note)
  await open(page, OTHER)
  const renamed = `${GOALS}/renamed.md`
  await page.evaluate(
    async ([from, to]) => {
      const app = window.app as unknown as { vault: { getAbstractFileByPath(path: string): unknown }; fileManager: { renameFile(file: unknown, path: string): Promise<void> } }
      await app.fileManager.renameFile(app.vault.getAbstractFileByPath(from), to)
    },
    [rename, renamed] as const,
  )
  await expect(item(page, renamed)).toBeVisible()
  await open(page, renamed)
  out.rename = await state(renamed)

  // Mended elsewhere while the text waits; saving again must not replace that silently.
  const sync = `${GOALS}/sync.md`
  const mended = note.replace("  npm run dev\n", "  npm run dev\n  ```\n").replace("30人", "40人")
  await open(page, sync)
  await clearNotices(page)
  await area(page, "purpose").fill("同期の前の入力")
  await area(page, "purpose").blur()
  await settled(page, sync, note)
  await open(page, OTHER)
  await modify(page, sync, mended)
  await page.waitForTimeout(800)
  await open(page, sync)
  const held = await state(sync)
  await clearNotices(page)
  await area(page, "purpose").fill("同期の後にもう一度")
  await area(page, "purpose").blur()
  await page.waitForTimeout(800)
  const retried = await state(sync)
  let discarded: unknown = null
  let saved: unknown = null
  if (await latest(page).count()) {
    await latest(page).first().click()
    await expect(latest(page)).toHaveCount(0)
    discarded = await state(sync)
    await clearNotices(page)
    await area(page, "purpose").fill("入れ直した文")
    await area(page, "purpose").blur()
    await page.waitForTimeout(800)
    saved = await state(sync)
  }
  out.sync = { mended, held, retried, discarded, saved }
  out.other = await readNote(page, OTHER)
  out.logged = dropSaveErrors(obsidian.errors)
  save("switch", out)
})

// ---- Recorded for the PR ----

function startRecording(name: string): () => Promise<void> {
  const child = spawn(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-f", "x11grab", "-framerate", "12", "-video_size", "1280x800", "-i", `${process.env.DISPLAY}+0,0`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "24", "-movflags", "+faststart", path.join(MEDIA, `${name}.mp4`)],
    { stdio: ["pipe", "ignore", "inherit"] },
  )
  const ended = new Promise<void>((resolve) => child.on("exit", () => resolve()))
  return async () => {
    child.stdin.write("q")
    await ended
  }
}

async function typeSlowly(page: Page, text: string): Promise<void> {
  for (const letter of text) {
    await page.keyboard.insertText(letter)
    await page.waitForTimeout(70)
  }
}

const GOAL = `${GOALS}/星空観察会の案内ページ.md`
const SCOPE = `${GOALS}/望遠鏡の手入れ.md`
const UNCLOSED = [
  "---", "status: todo", "---",
  "## 目的", "", "- 案内ページを起動する", "  ```sh", "  npm run dev", "",
  "## 達成ライン", "", "10人が申し込む。", "",
  "## メモ", "", "会場は丘の上の公園。", "", "```sh", "npm test", "```", "",
]
const NEW_TEXT = "申し込みを受け付ける。"

async function openTheNote(page: Page): Promise<void> {
  await page.locator(".goals-view__detail .goals-view__more").click()
  await page.waitForTimeout(500)
  await page.locator(".menu .menu-item", { hasText: "ノートを開く" }).click()
  await expect(page.locator(".workspace-leaf.mod-active .cm-content")).toContainText("目的")
}

test("scene hold: the text stays, the note stays, and it is saved once the note is mended", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  await createNotes(page, { [GOAL]: UNCLOSED, [SCOPE]: ["---", "status: todo", "---", ""] })
  await openGoalScreen(page)
  const stop = startRecording("hold")
  await page.waitForTimeout(800)
  await open(page, GOAL)
  await page.waitForTimeout(1500)
  await shot(page, "hold-1-opened")
  await area(page, "purpose").click()
  await page.keyboard.press("Control+A")
  await page.waitForTimeout(700)
  await typeSlowly(page, NEW_TEXT)
  await page.waitForTimeout(600)
  // Straight to another goal.
  await open(page, SCOPE)
  await page.waitForTimeout(2500)
  await shot(page, "hold-2-left")
  await open(page, GOAL)
  await page.waitForTimeout(2500)
  const back = { fields: await fields(page), buttons: await latest(page).allTextContents(), notices: await notices(page), note: await readNote(page, GOAL) }
  await shot(page, "hold-3-back")
  await stop()
  dropSaveErrors(obsidian.errors)
  const record: Record<string, unknown> = { before: UNCLOSED.join("\n"), back }

  if (!back.buttons.length) {
    await openTheNote(page)
    await page.waitForTimeout(1500)
    await shot(page, "hold-4-note")
    save("hold", record)
    return
  }

  await clearNotices(page)
  const stopMend = startRecording("mend")
  await page.waitForTimeout(1000)
  await openTheNote(page)
  await page.waitForTimeout(1800)
  await shot(page, "hold-4-note")
  // The missing end of the code, typed into the open note.
  await page.evaluate(() => {
    const app = window.app as unknown as {
      workspace: { activeEditor: { editor: { lineCount(): number; getLine(n: number): string; setCursor(p: { line: number; ch: number }): void; focus(): void } } }
    }
    const { editor } = app.workspace.activeEditor
    for (let line = 0; line < editor.lineCount(); line++) if (editor.getLine(line).includes("npm run dev")) editor.setCursor({ line, ch: editor.getLine(line).length })
    editor.focus()
  })
  await page.waitForTimeout(700)
  await page.evaluate(() => {
    const app = window.app as unknown as {
      workspace: { activeEditor: { editor: { getCursor(): { line: number; ch: number }; replaceRange(text: string, at: { line: number; ch: number }): void } } }
    }
    const { editor } = app.workspace.activeEditor
    editor.replaceRange("\n  ```", editor.getCursor())
  })
  const mended = UNCLOSED.join("\n").replace("  npm run dev\n", "  npm run dev\n  ```\n")
  await expect.poll(() => readNote(page, GOAL), { timeout: 10_000 }).toBe(mended)
  await page.waitForTimeout(1800)
  await shot(page, "hold-5-mended")
  await page.locator('.workspace-tab-header[data-type="taskchute-goals"]').click()
  await expect(latest(page)).toHaveCount(1)
  await page.waitForTimeout(1500)
  await shot(page, "hold-6-returned")
  await latest(page).click()
  await expect(latest(page)).toHaveCount(0)
  await page.waitForTimeout(1500)
  record.latest = await fields(page)
  await shot(page, "hold-7-latest")
  await area(page, "purpose").click()
  await page.keyboard.press("Control+A")
  await page.waitForTimeout(500)
  await typeSlowly(page, NEW_TEXT)
  await page.locator(".goals-view__name").click()
  await expect.poll(() => readNote(page, GOAL)).toContain(NEW_TEXT)
  await page.waitForTimeout(1800)
  record.saved = { fields: await fields(page), note: await readNote(page, GOAL), notices: await notices(page), mended }
  await shot(page, "hold-8-saved")
  await openTheNote(page)
  await page.waitForTimeout(2000)
  await shot(page, "hold-9-note")
  await stopMend()
  save("hold", record)
})
