
// Item 260, throwaway: appended to the head of edit-goal.spec.ts (its helpers).
// One goal open in two goal screens at once: text not shown in the screen being typed in must not be replaced silently.
// Saves are held by this check; the saves and reads themselves are Obsidian's own. Made-up notes only.
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

test.use({ language: "ja" })
test.setTimeout(150_000)

const MEDIA = process.env.HOME260_MEDIA ?? ""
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


const NOTE = HEAD + "## 目的\n\n星空の案内を作る。\n\n## 達成ライン\n\n30人\n\n## メモ\n\n会場は丘の上の公園。\n"

type Gate = { target: string; holdSaves: boolean; holdAfter: boolean; holdNext: boolean; failNext: boolean; jobs: (() => void)[]; held: { kind: string; go: () => void }[]; log: string[] }

/** Holds this note's saves and reads until the test lets each go. The save and the read themselves are Obsidian's own. */
async function install(page: Page, target: string): Promise<void> {
  await page.evaluate((path) => {
    const gate: Gate = { target: path, holdSaves: false, holdAfter: false, holdNext: false, failNext: false, jobs: [], held: [], log: [] }
    ;(window as unknown as { gate?: Gate }).gate = gate
    type File = { path: string }
    const vault = window.app.vault as unknown as {
      process(file: File, fn: (text: string) => string, options?: unknown): Promise<string>
      cachedRead(file: File): Promise<string>
    }
    const process = vault.process.bind(vault)
    const cachedRead = vault.cachedRead.bind(vault)
    const park = (kind: string) => new Promise<void>((go) => gate.held.push({ kind, go }))
    vault.process = async (file, fn, options) => {
      if (file.path !== gate.target) return process(file, fn, options)
      const turn = gate.log.push("save asked")
      if (gate.failNext) {
        gate.failNext = false
        throw new Error("made-up disk error")
      }
      if (gate.holdNext) {
        gate.holdNext = false
        await park("save")
      } else if (gate.holdSaves) await new Promise<void>((go) => gate.jobs.push(go))
      const text = await process(file, fn, options)
      if (gate.holdAfter) {
        gate.holdAfter = false
        await park("answer")
      }
      gate.log.push(`save ${turn} done: ${text.split("\n").filter((line) => line && !/^(#|-|status)/.test(line)).join(" / ")}`)
      return text
    }
    vault.cachedRead = async (file) => {
      const text = await cachedRead(file)
      if (file.path === gate.target && gate.holdNext) {
        gate.holdNext = false
        await park("read")
      }
      return text
    }
  }, target)
}
const setGate = (page: Page, change: Partial<Pick<Gate, "holdSaves" | "holdAfter" | "holdNext" | "failNext">>) =>
  page.evaluate((next) => { Object.assign((window as unknown as { gate: Gate }).gate, next) }, change)
const jobs = (page: Page) => page.evaluate(() => (window as unknown as { gate: Gate }).gate.jobs.length)
const held = (page: Page) => page.evaluate(() => (window as unknown as { gate: Gate }).gate.held.map((one) => one.kind))
const letGo = (page: Page, index: number) => page.evaluate((i) => { (window as unknown as { gate: Gate }).gate.jobs[i]() }, index)
const letHeldGo = (page: Page) => page.evaluate(() => { (window as unknown as { gate: Gate }).gate.held.forEach((one) => one.go()) })
const gateLog = (page: Page) => page.evaluate(() => (window as unknown as { gate: Gate }).gate.log)

/** The delay is made by this check, so the recording says so. */
const label = (page: Page, text: string) =>
  page.evaluate((words) => {
    const id = "home260-label"
    const box = document.getElementById(id) ?? document.body.appendChild(Object.assign(document.createElement("div"), { id }))
    box.textContent = words
    box.setAttribute("style", "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:9999;padding:8px 16px;border-radius:8px;background:#222;color:#fff;font-size:15px;pointer-events:none")
  }, text)

type Pane = "one" | "two"
const pane = (page: Page, name: Pane) => page.locator(`[data-home260-pane="${name}"]`)

/** Both screens' fields, asked of the app so that a tab behind another one counts too. */
const both = (page: Page) =>
  page.evaluate(() => {
    const app = window.app as unknown as { workspace: { getLeavesOfType(type: string): { view: { containerEl: HTMLElement } }[] } }
    const out: Record<string, unknown> = {}
    for (const { view } of app.workspace.getLeavesOfType("taskchute-goals")) {
      const root = view.containerEl
      out[root.dataset.home260Pane ?? "unnamed"] = {
        goal: root.querySelector<HTMLElement>(".goals-view__detail-body")?.dataset.goalPath,
        fields: Object.fromEntries([...root.querySelectorAll<HTMLTextAreaElement>("textarea[data-section]")].map((el) => [el.dataset.section, el.value])),
        buttons: root.querySelectorAll(".goals-view__detail-body .taskchute-show-latest").length,
        visible: root.isConnected && root.offsetParent !== null,
      }
    }
    return out
  })

/** Marks the first goal screen, opens a second one beside it or as a tab behind it, and shows the goal in both. */
async function twoScreens(page: Page, file: string, where: "split" | "tab"): Promise<void> {
  await page.evaluate(async (kind) => {
    type Leaf = { view: { containerEl: HTMLElement }; setViewState(state: unknown): Promise<void> }
    const { workspace } = window.app as unknown as { workspace: { getLeavesOfType(type: string): Leaf[]; getLeaf(kind: string): Leaf } }
    const [first] = workspace.getLeavesOfType("taskchute-goals")
    first.view.containerEl.dataset.home260Pane = "one"
    const second = workspace.getLeaf(kind)
    await second.setViewState({ type: "taskchute-goals", active: true })
    second.view.containerEl.dataset.home260Pane = "two"
    ;(window as unknown as { panes: Leaf[] }).panes = [first, second]
  }, where)
  await pane(page, "two").locator(`.goals-view__item[data-goal-path="${file}"]`).click()
  await expect(pane(page, "two").locator(`.goals-view__detail-body[data-goal-path="${file}"]`)).toBeVisible()
  await page.evaluate(() => {
    const { workspace } = window.app as unknown as { workspace: { setActiveLeaf(leaf: unknown, options: unknown): void } }
    workspace.setActiveLeaf((window as unknown as { panes: unknown[] }).panes[0], { focus: true })
  })
  await expect(pane(page, "one").locator(`.goals-view__detail-body[data-goal-path="${file}"]`)).toBeVisible()
}

for (const where of ["split", "tab"] as const) {
  for (const sync of ["sync", "quiet"] as const) {
    test(`two screens, ${where}, ${sync}`, async ({ obsidian }) => {
      const { page } = obsidian
      const name = `two-${where}-${sync}`
      const file = `${GOALS}/${name}.md`
      await setGoals(page)
      await createNotes(page, { [OTHER]: OTHER_LINES, [file]: NOTE.split("\n") })
      await openGoalScreen(page)
      await item(page, file).click()
      await twoScreens(page, file, where)
      await install(page, file)
      const one = pane(page, "one")
      const line = one.locator(".goals-view__text--successLine")
      const button = one.locator(".goals-view__detail-body .taskchute-show-latest")
      const go = async (target: string) => {
        // Side by side the screen is narrow: the list is behind the back button.
        const back = one.locator(".goals-view__back")
        if (await back.isVisible()) await back.click()
        await one.locator(`.goals-view__item[data-goal-path="${target}"]`).click()
        await expect(one.locator(`.goals-view__detail-body[data-goal-path="${target}"]`)).toBeVisible()
      }
      const trace: unknown[] = []
      const look = async (at: string) => {
        await page.waitForTimeout(700)
        trace.push({ at, panes: await both(page), note: await readNote(page, file), notices: await notices(page) })
      }
      const record = where === "split" && sync === "sync"
      const stop = record ? startRecording("two") : undefined
      if (record) await label(page, "同じゴールを2つの画面で開く（検査用に、保存だけを遅らせています）")
      await look("opened")
      await setGate(page, { holdSaves: true })
      await line.fill("50人")
      await line.blur()
      await look("typed 50人")
      await go(OTHER)
      await go(file)
      await look("back")
      const pressed = (await button.count()) > 0
      if (pressed) await button.first().click()
      await look("given up")
      await line.click()
      await page.keyboard.press("Control+A")
      await page.keyboard.insertText("3")
      if (sync === "sync") {
        if (record) await label(page, "片方で打っている間に、ほかの端末から45人が届く")
        await modify(page, file, NOTE.replace("30人", "45人"))
      }
      await look("while typing")
      await page.keyboard.insertText("5人")
      await line.blur()
      await look("typed 35人")
      if (record) await label(page, "遅れていた保存が終わります")
      for (let i = 0; i < (await jobs(page)) && i < 8; i++) {
        await letGo(page, i)
        await look(`save ${i} done`)
      }
      await setGate(page, { holdSaves: false })
      await look("final")
      if (record) {
        const kept = (await readNote(page, file)).includes("45人")
        await label(page, kept ? "今のノートの達成ライン：45人（残っています）" : "今のノートの達成ライン：35人（45人は消えました）")
        await page.waitForTimeout(2500)
        await shot(page, "two-final")
      }
      await stop?.()
      save(name, { name, pressed, trace, log: await gateLog(page), other: await readNote(page, OTHER), logged: dropSaveErrors(obsidian.errors) })
      expect(await readNote(page, OTHER)).toBe(OTHER_LINES.join("\n"))
    })
  }
}

// One screen. The first save has reached the disk but not answered yet when the second edit is made.
// "late": one more change arrives while the shown 40人 is being replaced, and is never shown.
for (const [typed, late] of [["35人", ""], ["50人", ""], ["35人", "45人"], ["35人", "50人"]] as const) {
  for (const when of ["before", "after"] as const) {
    test(`seen after a discard, ${typed}, ${when} the older save ends${late && `, then an unseen ${late}`}`, async ({ obsidian }) => {
      const { page } = obsidian
      const name = `${late ? `late${parseInt(late)}` : "seen"}-${typed === "35人" ? "35" : "50"}-${when}`
      const file = `${GOALS}/${name}.md`
      await setGoals(page)
      await createNotes(page, { [OTHER]: OTHER_LINES, [file]: NOTE.split("\n") })
      await openGoalScreen(page)
      await open(page, file)
      await install(page, file)
      const line = area(page, "successLine")
      const trace: unknown[] = []
      const look = async (at: string) => {
        await page.waitForTimeout(700)
        trace.push({ at, fields: await fields(page), buttons: await latest(page).count(), note: await readNote(page, file), notices: await notices(page) })
      }
      const edit = async (text: string) => { await line.fill(text); await line.blur() }
      const record = typed === "35人" && !late && when === "after"
      const stop = record ? startRecording("seen") : undefined
      if (record) await label(page, "続けて2回直す（検査用に、保存だけを遅らせています）")
      await look("opened")
      await setGate(page, { holdAfter: true })
      await edit("50人")
      await look("typed 50人")
      await setGate(page, { holdSaves: true })
      await edit("60人")
      await look("typed 60人")
      await letHeldGo(page)
      await expect.poll(() => jobs(page)).toBe(1)
      if (record) await label(page, "2回目の保存を待つ間に、ほかの端末から40人が届く")
      await modify(page, file, NOTE.replace("30人", "40人"))
      await open(page, OTHER)
      await open(page, file)
      await look("back")
      const pressed = (await latest(page).count()) > 0
      if (record) await label(page, "入力を捨てて、最新の40人を表示する")
      if (pressed) await latest(page).first().click()
      await look("given up")
      if (when === "after") {
        await letGo(page, 0)
        await look("older save done")
      }
      await setGate(page, { holdSaves: false })
      if (record) await label(page, `見えている40人を${typed}に直す`)
      if (late) {
        await line.click()
        await page.keyboard.press("Control+A")
        await page.keyboard.insertText("3")
        await modify(page, file, NOTE.replace("30人", late))
        await look("while typing")
        await page.keyboard.insertText("5人")
        await line.blur()
      } else await edit(typed)
      if (when === "before") await letGo(page, 0)
      await page.waitForTimeout(1500)
      await look("final")
      if (record) {
        await label(page, (await readNote(page, file)).includes(typed) ? `${typed}が保存されました` : `${typed}は保存されず、止まりました（ノートは40人のまま）`)
        await page.waitForTimeout(2500)
        await shot(page, "seen-final")
      }
      await stop?.()
      save(name, { name, pressed, trace, log: await gateLog(page), logged: dropSaveErrors(obsidian.errors) })
      expect(await readNote(page, OTHER)).toBe(OTHER_LINES.join("\n"))
    })
  }
}
