
// Item 265, throwaway: appended to the head of edit-goal.spec.ts (its helpers), run on 3.1.15, #549, #553 before and after.
// A section named both inside a code block and outside it: 35 notes with 8 edits each, then one recorded walk.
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
    : /npm ci/.test(shown) ? shown.replace("npm ci", "npm install")
    : shown.startsWith("- 手順") ? shown.replace("手順", "手順を確認")
      : shown.startsWith("x\n") ? shown.replace(/^x/, "Updated")
        : shown.startsWith("Build") ? shown.replace(/^Build/, "Updated")
          : shown ? `改稿。\n${shown}` : "改稿。"

const OPS: Record<string, [Field, (shown: string) => string]> = {
  all: ["purpose", () => "Preview"],
  part: ["purpose", part],
  clear: ["purpose", () => ""],
  success: ["successLine", () => "Two"],
  successPart: ["successLine", (shown) => (shown.includes("30人") ? shown.replace("30人", "40人") : part(shown))],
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
const BOTH = [
  "---", "status: todo", "---",
  "## 目的", "", "1. ```sh", "  npm run dev", "", "  npm run open", "  ```", "",
  "## 達成ライン", "", "10人が申し込む。", "", "1. ```sh", "  npm test", "  ```", "",
  "## メモ", "", "会場は丘の上の公園。", "",
  "## 達成ライン", "", "30人が申し込む。", "",
]
const NEW_TEXT = "申し込みを受け付ける。"

async function openTheNote(page: Page): Promise<void> {
  await page.locator(".goals-view__detail .goals-view__more").click()
  await page.waitForTimeout(500)
  await page.locator(".menu .menu-item", { hasText: "ノートを開く" }).click()
  await expect(page.locator(".workspace-leaf.mod-active .cm-content")).toContainText("目的")
}

test("scene both: a section in the code and another outside", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  await createNotes(page, { [GOAL]: BOTH, [SCOPE]: ["---", "status: todo", "---", ""] })
  await openGoalScreen(page)
  const stop = startRecording("both")
  await page.waitForTimeout(800)
  await open(page, GOAL)
  await page.waitForTimeout(1500)
  await shot(page, "both-1-opened")
  await openTheNote(page)
  await page.waitForTimeout(2000)
  await shot(page, "both-2-note-before")
  await page.locator('.workspace-tab-header[data-type="taskchute-goals"]').click()
  await page.waitForTimeout(800)
  await area(page, "purpose").click()
  await page.keyboard.press("Control+A")
  await page.waitForTimeout(700)
  await typeSlowly(page, NEW_TEXT)
  await page.waitForTimeout(600)
  // Straight to another goal and back.
  await open(page, SCOPE)
  await page.waitForTimeout(2500)
  await shot(page, "both-3-left")
  await open(page, GOAL)
  await page.waitForTimeout(2500)
  const back = { fields: await fields(page), buttons: await latest(page).allTextContents(), notices: await notices(page), note: await readNote(page, GOAL) }
  await shot(page, "both-4-back")
  await openTheNote(page)
  await page.waitForTimeout(2000)
  await shot(page, "both-5-note-after")
  await stop()
  dropSaveErrors(obsidian.errors)
  const record: Record<string, unknown> = { before: BOTH.join("\n"), back }
  if (!back.buttons.length) {
    save("both", record)
    return
  }

  // What the notice asks for: the purpose is changed in the note itself.
  const stopDirect = startRecording("direct")
  await page.waitForTimeout(1200)
  await page.evaluate((text) => {
    const app = window.app as unknown as {
      workspace: { activeEditor: { editor: { lineCount(): number; getLine(n: number): string; setCursor(p: { line: number; ch: number }): void; focus(): void; replaceRange(text: string, at: { line: number; ch: number }): void } } }
    }
    const { editor } = app.workspace.activeEditor
    for (let line = 0; line < editor.lineCount(); line++) {
      if (editor.getLine(line) !== "## 目的") continue
      editor.replaceRange(`\n${text}\n`, { line: line + 1, ch: 0 })
      editor.setCursor({ line: line + 2, ch: text.length })
      break
    }
    editor.focus()
  }, NEW_TEXT)
  const direct = BOTH.join("\n").replace("## 目的\n\n", `## 目的\n\n${NEW_TEXT}\n\n`)
  await expect.poll(async () => (await readNote(page, GOAL)).replace(/\n{3,}/g, "\n\n"), { timeout: 10_000 }).toBe(direct)
  await page.waitForTimeout(2000)
  await shot(page, "both-6-direct")
  await page.locator('.workspace-tab-header[data-type="taskchute-goals"]').click()
  await expect(latest(page)).toHaveCount(1)
  await page.waitForTimeout(1500)
  await latest(page).click()
  await expect(latest(page)).toHaveCount(0)
  await page.waitForTimeout(2000)
  record.direct = { fields: await fields(page), note: await readNote(page, GOAL) }
  await shot(page, "both-7-latest")
  // The section outside the code is still edited here as before.
  await clearNotices(page)
  await area(page, "successLine").click()
  await page.keyboard.press("Control+A")
  await page.waitForTimeout(500)
  await typeSlowly(page, "35人が申し込む。")
  await page.locator(".goals-view__name").click()
  await page.waitForTimeout(2000)
  record.outside = { fields: await fields(page), note: await readNote(page, GOAL), notices: await notices(page), buttons: await latest(page).allTextContents() }
  await shot(page, "both-8-outside")
  await stopDirect()
  dropSaveErrors(obsidian.errors)
  save("both", record)
})
