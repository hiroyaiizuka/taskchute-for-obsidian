// Item 260, throwaway: appended to the head of edit-goal.spec.ts (its helpers).
// How long is it, in Obsidian itself, from a save reaching the note to its answer? Can the note be read, or the screen drawn, in between?
// NOTHING IS HELD HERE: no save, read or answer is delayed. Only times are written down. Made-up notes only.
import fs from "node:fs"
import path from "node:path"

test.use({ language: "ja" })
test.setTimeout(240_000)

const MEDIA = process.env.HOME260_MEDIA ?? ""
const HEAD = "---\nstatus: todo\n---\n"
const OTHER = `${GOALS}/zz-other.md`
const NOTE = (line: string, more = "") => `${HEAD}## 目的\n\n星空の案内を作る。\n\n## 達成ライン\n\n${line}\n\n## メモ\n\n会場は丘の上の公園。\n${more}`
const item = (page: Page, file: string) => page.locator(`.goals-view__item[data-goal-path="${file}"]`)

type Row = {
  way: string
  decided?: number // the text to write was decided (the callback ran)
  disk?: number // the file on the disk has the new text
  stat?: number // Obsidian's own record of the note has a new time
  event?: number // Obsidian told of the change
  answer?: number // the save answered
  turns: number // times other code could run between disk and answer
  reads: { from: number; to: number; isNew: boolean; how: string }[] // reads that began between disk and answer
  drawn: { at: number; value: string }[] // the goal screen drew the field again
}

/** Watches the saves of one note. `looks`: also looks at the disk and reads the note at every turn while a save is on its way. */
async function watch(page: Page, target: string, looks: boolean): Promise<void> {
  await page.evaluate(
    ({ target, looks }) => {
      type File = { path: string; stat: { mtime: number } }
      const app = window.app as unknown as {
        vault: {
          process(file: File, fn: (text: string) => string, options?: unknown): Promise<string>
          cachedRead(file: File): Promise<string>
          read(file: File): Promise<string>
          on(name: string, fn: (file: File) => void): unknown
          getAbstractFileByPath(path: string): File
          adapter: { getBasePath(): string }
        }
      }
      const node = (window as unknown as { require(name: string): { readFileSync(path: string, code: string): string } }).require("fs")
      const { vault } = app
      const disk = `${vault.adapter.getBasePath()}/${target}`
      const state = { way: "", rows: [] as Row[], now: undefined as Row | undefined }
      ;(window as unknown as { natural: typeof state }).natural = state
      const process = vault.process.bind(vault)
      const channel = new MessageChannel()
      let next: (() => void) | undefined
      channel.port1.onmessage = () => next?.()
      const turn = () =>
        new Promise<void>((go) => {
          next = go
          channel.port2.postMessage(0)
        })
      vault.on("modify", (file) => {
        if (file.path === target && state.now) state.now.event ??= performance.now()
      })
      new MutationObserver((changes) => {
        const row = state.now ?? state.rows[state.rows.length - 1]
        for (const { addedNodes } of changes)
          for (const el of Array.from(addedNodes)) {
            const field = el instanceof HTMLElement ? el.querySelector<HTMLTextAreaElement>('textarea[data-section="successLine"]') : null
            if (row && field) row.drawn.push({ at: performance.now(), value: field.value })
          }
      }).observe(document.body, { childList: true, subtree: true })
      vault.process = async (file, fn, options) => {
        if (file.path !== target) return process(file, fn, options)
        const row: Row = { way: state.way, turns: 0, reads: [], drawn: [] }
        state.rows.push(row)
        state.now = row
        const before = file.stat.mtime
        let text = ""
        let isOver = false
        const saving = process(
          file,
          (old) => {
            text = fn(old)
            row.decided = performance.now()
            return text
          },
          options,
        )
        const over = saving.then(
          () => {
            row.answer = performance.now()
            isOver = true
          },
          () => {
            isOver = true
          },
        )
        const look = async () => {
          while (!isOver) {
            await turn()
            if (isOver) break
            if (row.stat === undefined && file.stat.mtime !== before) row.stat = performance.now()
            if (row.disk === undefined && text && node.readFileSync(disk, "utf8") === text) row.disk = performance.now()
            if (row.disk === undefined) continue
            row.turns += 1
            if (row.turns > 3) continue
            for (const how of ["cachedRead", "read"] as const) {
              const from = performance.now()
              void vault[how](file).then((got) => row.reads.push({ from, to: performance.now(), isNew: got === text, how }))
            }
          }
        }
        if (looks) void look()
        const out = await saving
        await over
        state.now = undefined
        return out
      }
    },
    { target, looks },
  )
}

const way = (page: Page, name: string) =>
  page.evaluate((words) => {
    ;(window as unknown as { natural: { way: string } }).natural.way = words
  }, name)
const rows = (page: Page) => page.evaluate(() => (window as unknown as { natural: { rows: Row[] } }).natural.rows)
const keep = (name: string, data: unknown) => fs.writeFileSync(path.join(MEDIA, `${name}.json`), JSON.stringify(data, null, 1))

/** Obsidian's own save, without the goal screen. */
const saves = (page: Page, target: string, count: number) =>
  page.evaluate(
    async ({ target, count }) => {
      const vault = window.app.vault as unknown as {
        process(file: unknown, fn: (text: string) => string): Promise<string>
        getAbstractFileByPath(path: string): unknown
      }
      for (let i = 0; i < count; i++) {
        await vault.process(vault.getAbstractFileByPath(target), (text) => text.replace(/\d+人/, `${100 + i}人`))
        await new Promise((go) => setTimeout(go, 60))
      }
    },
    { target, count },
  )

for (const [name, looks, letters, count] of [
  ["plain-look", true, 0, 100],
  ["plain-nolook", false, 0, 100],
  ["large-look", true, 130_000, 30],
  ["large-nolook", false, 130_000, 30],
] as const) {
  test(`times of Obsidian's own save: ${name}`, async ({ obsidian }) => {
    const { page } = obsidian
    const file = `${GOALS}/${name}.md`
    await createNotes(page, { [file]: NOTE("30人", "あ".repeat(letters)).split("\n") })
    await watch(page, file, looks)
    await way(page, name)
    await saves(page, file, count)
    await page.waitForTimeout(300)
    const all = await rows(page)
    keep(name, all)
    expect(all).toHaveLength(count)
    expect(all.filter(({ answer }) => answer === undefined)).toHaveLength(0)
  })
}

for (const looks of [true, false]) {
  for (const leaves of [false, true]) {
    const name = `screen-${leaves ? "leave" : "stay"}-${looks ? "look" : "nolook"}`
    test(`times of an edit in the goal screen: ${name}`, async ({ obsidian }) => {
      const { page } = obsidian
      const file = `${GOALS}/${name}.md`
      await setGoals(page)
      await createNotes(page, { [OTHER]: NOTE("ほかの線").split("\n"), [file]: NOTE("30人").split("\n") })
      await openGoalScreen(page)
      await item(page, file).click()
      const field = page.locator(".goals-view__text--successLine")
      await expect(field).toHaveValue("30人")
      await watch(page, file, looks)
      await way(page, name)
      for (let i = 0; i < 20; i++) {
        await field.fill(`${100 + i}人`)
        if (leaves) {
          // Leaves the field by going to another goal and back, as fast as clicks can be.
          await page.evaluate(
            ([other, own]) => {
              const press = (target: string) => document.querySelector<HTMLElement>(`.goals-view__item[data-goal-path="${target}"]`)?.click()
              ;(document.activeElement as HTMLElement | null)?.blur()
              press(other)
              press(own)
            },
            [OTHER, file] as const,
          )
        } else await field.blur()
        await expect.poll(() => readNote(page, file)).toContain(`${100 + i}人`)
        await page.waitForTimeout(600)
        await expect(field).toHaveValue(`${100 + i}人`)
      }
      const all = await rows(page)
      keep(name, all)
      expect(all.length).toBeGreaterThanOrEqual(20)
      expect(await page.locator(".notice").count()).toBe(0)
    })
  }
}
