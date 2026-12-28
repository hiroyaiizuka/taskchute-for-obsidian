
// Item 260, throwaway: appended to the head of edit-goal.spec.ts (its helpers), run on 3.1.15 and on the #553 head.
// Can a note that loses a section be mended by hand, and what tells it from a deliberate example?
// Made-up notes only. It records what happens; the JSON is judged outside. It asserts only that the scene was set up.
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
  successPart: ["successLine", (shown) => `改稿。\n${shown}`],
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
    await shot(page, `reading-${id}`)
  }
  save("headings", seen)
})

async function openTheNote(page: Page): Promise<void> {
  await page.locator(".goals-view__detail .goals-view__more").click()
  await page.waitForTimeout(500)
  await page.locator(".menu .menu-item", { hasText: "ノートを開く" }).click()
  await expect(page.locator(".workspace-leaf.mod-active .cm-content")).toContainText("目的")
}


type Mend = { from: string; edits: [string, string[]][] }
const F = "```"
// Whole lines, as a person would retype them in the open note: each old line is replaced in every place it appears.
const MENDS: Record<string, Mend> = {
  "7-indent": { from: "7", edits: [["  npm ci", ["   npm ci"]], ["  npm run build", ["   npm run build"]], ["  npm test", ["   npm test"]], [`  ${F}`, [`   ${F}`]]] },
  "5-indent": { from: "5", edits: [["npm ci", ["  npm ci"]], ["npm run build", ["  npm run build"]], [F, [`  ${F}`]]] },
  "7-nextline": {
    from: "7",
    edits: [[`1. ${F}sh`, ["1. 手順", `   ${F}sh`]], ["  npm ci", ["   npm ci"]], ["  npm run build", ["   npm run build"]], ["  npm test", ["   npm test"]], [`  ${F}`, [`   ${F}`]]],
  },
  "5-nextline": { from: "5", edits: [[`- ${F}sh`, ["- 手順", `  ${F}sh`]], ["npm ci", ["  npm ci"]], ["npm run build", ["  npm run build"]], [F, [`  ${F}`]]] },
}
const BROKEN = JSON.parse(fs.readFileSync(process.env.HOME260_BROKEN ?? "", "utf8")) as Record<string, string>

for (const [name, { from, edits }] of Object.entries(MENDS)) {
  test(`mend by hand: ${name}`, async ({ obsidian }) => {
    const { page } = obsidian
    const file = `${GOALS}/${name}.md`
    const broken = HEAD + BROKEN[from]
    const mended = broken.split("\n").flatMap((line) => edits.find(([old]) => old === line)?.[1] ?? [line]).join("\n")
    expect(mended).not.toBe(broken)
    await setGoals(page)
    await createNotes(page, { [OTHER]: OTHER_LINES, [file]: broken.split("\n") })
    await openGoalScreen(page)
    await open(page, file)
    const state = async () => ({ fields: await fields(page), note: await readNote(page, file), notices: await notices(page), buttons: await latest(page).allTextContents() })
    const again = async () => {
      await open(page, OTHER)
      await open(page, file)
      await page.waitForTimeout(400)
      return state()
    }
    const record: Record<string, unknown> = { broken, mended, start: await state() }
    await openTheNote(page)
    await page.evaluate((pairs) => {
      const app = window.app as unknown as {
        workspace: { activeEditor: { editor: { lineCount(): number; getLine(n: number): string; replaceRange(text: string, from: { line: number; ch: number }, to: { line: number; ch: number }): void } } }
      }
      const { editor } = app.workspace.activeEditor
      for (let line = editor.lineCount() - 1; line >= 0; line--) {
        const text = editor.getLine(line)
        const pair = pairs.find(([old]) => old === text)
        if (pair) editor.replaceRange(pair[1].join("\n"), { line, ch: 0 }, { line, ch: text.length })
      }
    }, edits)
    await expect.poll(() => readNote(page, file), { timeout: 10_000 }).toBe(mended)
    await page.waitForTimeout(800)
    await shot(page, `mend-${name}-note`)
    await page.locator('.workspace-tab-header[data-type="taskchute-goals"]').click()
    record.seen = await again()
    await shot(page, `mend-${name}-fields`)
    await clearNotices(page)
    let before = await readNote(page, file)
    await area(page, "purpose").fill("新しい目的。")
    await area(page, "purpose").blur()
    await settled(page, file, before)
    record.purpose = { saved: await state(), again: await again() }
    await clearNotices(page)
    before = await readNote(page, file)
    await area(page, "successLine").fill("40人が申し込む。")
    await area(page, "successLine").blur()
    await settled(page, file, before)
    record.success = { saved: await state(), again: await again() }
    // The whole screen closed and opened again.
    await page.evaluate(() => (window.app as unknown as { workspace: { detachLeavesOfType(type: string): void } }).workspace.detachLeavesOfType("taskchute-goals"))
    await expect(page.locator(".goals-view__item")).toHaveCount(0)
    await openGoalScreen(page)
    await open(page, file)
    await page.waitForTimeout(400)
    record.reopened = await state()
    await shot(page, `mend-${name}-reopened`)
    record.logged = dropSaveErrors(obsidian.errors)
    save(`mend-${name}`, record)
  })
}

test("facts: Obsidian's own heading list just after a note is made or changed", async ({ obsidian }) => {
  const { page } = obsidian
  await setGoals(page)
  await createNotes(page, { [OTHER]: OTHER_LINES })
  const seen = await page.evaluate(
    async ([file, broken, mended]) => {
      type Cache = { headings?: { heading: string; position: { start: { line: number } } }[] } | null
      const app = window.app as unknown as {
        vault: { create(path: string, data: string): Promise<unknown>; modify(file: unknown, data: string): Promise<void>; process(file: unknown, fn: (data: string) => string): Promise<string> }
        metadataCache: { getFileCache(file: unknown): Cache }
      }
      const list = (of: unknown) => {
        const cache = app.metadataCache.getFileCache(of)
        return cache ? (cache.headings ?? []).map((h) => `${h.position.start.line}:${h.heading}`) : null
      }
      const settle = async (of: unknown, was: string) => {
        const from = performance.now()
        while (JSON.stringify(list(of)) === was && performance.now() - from < 8000) await new Promise((done) => setTimeout(done, 5))
        return { list: list(of), ms: Math.round(performance.now() - from) }
      }
      const made = await app.vault.create(file, broken)
      const atCreate = list(made)
      const created = await settle(made, JSON.stringify(atCreate))
      await new Promise((done) => setTimeout(done, 1500))
      await app.vault.modify(made, mended)
      const atModify = list(made)
      const modified = await settle(made, JSON.stringify(atModify))
      await new Promise((done) => setTimeout(done, 1500))
      // What a save would see: the text it is given, beside the list at that moment, two saves in a row.
      let inside: { list: string[] | null; lines: string[] } = { list: null, lines: [] }
      await app.vault.process(made, (data) => data.replace("## 目的", "前置き\n\n## 目的"))
      await app.vault.process(made, (data) => {
        inside = { list: list(made), lines: data.split("\n").flatMap((line, index) => (line.startsWith("## ") ? [`${index}:${line.slice(3)}`] : [])) }
        return data
      })
      const after = await settle(made, JSON.stringify(inside.list))
      return { atCreate, created, atModify, modified, inside, after }
    },
    [`${GOALS}/cache.md`, HEAD + BROKEN["7"], HEAD + CASES.R7] as const,
  )
  save("cache", seen)
})
