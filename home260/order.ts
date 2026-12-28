
// Item 260, throwaway: appended to the head of edit-goal.spec.ts (its helpers), run on 3.1.15, #549, #553 before and after: saves and reads let go one by one.
// Made-up notes only. It records what happens; the JSON is judged outside. It asserts only that the scene was set up.
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

test.use({ language: "ja" })
test.setTimeout(900_000)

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

type Gate = { target: string; holdSaves: boolean; holdNext: boolean; failNext: boolean; jobs: (() => void)[]; held: { kind: string; go: () => void }[]; log: string[] }

/** Holds this note's saves and reads until the test lets each go. The save and the read themselves are Obsidian's own. */
async function install(page: Page, target: string): Promise<void> {
  await page.evaluate((path) => {
    const gate: Gate = { target: path, holdSaves: false, holdNext: false, failNext: false, jobs: [], held: [], log: [] }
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
const setGate = (page: Page, change: Partial<Pick<Gate, "holdSaves" | "holdNext" | "failNext">>) =>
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

async function scene(page: Page, name: string) {
  let file = `${GOALS}/${name}.md`
  await setGoals(page)
  await createNotes(page, { [OTHER]: OTHER_LINES, [file]: NOTE.split("\n") })
  await openGoalScreen(page)
  await open(page, file)
  await install(page, file)
  const trace: unknown[] = []
  // Every notice from here on, also the ones that are gone by the time we look.
  await page.evaluate(() => {
    const said: string[] = []
    const counted = new WeakSet<Element>()
    ;(window as unknown as { said: string[] }).said = said
    new MutationObserver((changes) => {
      for (const change of changes) {
        for (const node of change.addedNodes) {
          if (!(node instanceof HTMLElement)) continue
          const notice = node.matches(".notice") ? node : node.querySelector(".notice")
          // The first notice arrives twice: with its container, and by itself.
          if (!notice || counted.has(notice)) continue
          counted.add(notice)
          said.push(notice.textContent ?? "")
        }
      }
    }).observe(document.body, { childList: true, subtree: true })
  })
  const look = async (at: string) => {
    await page.waitForTimeout(500)
    trace.push({
      at,
      fields: await fields(page),
      buttons: await latest(page).count(),
      note: await readNote(page, file),
      said: await page.evaluate(() => (window as unknown as { said: string[] }).said),
    })
  }
  return {
    file,
    moved: (path: string) => { file = path },
    trace,
    look,
    edit: async (key: Field, text: string) => {
      await area(page, key).fill(text)
      await area(page, key).blur()
      await look(`typed ${text}`)
    },
    revisit: async () => {
      await open(page, OTHER)
      expect((await fields(page)).purpose).toBe("ほかのゴール。")
      await open(page, file)
    },
    done: async (more: object = {}) => {
      save(name, { name, trace, log: await gateLog(page), other: await readNote(page, OTHER), ...more })
      expect(await readNote(page, OTHER)).toBe(OTHER_LINES.join("\n"))
    },
  }
}

const A = "一回目の文"
const B = "二回目の文"
const C = "三回目の文"

for (const order of ["acb", "abc"] as const) {
  test(`three edits across the screen while saves are slow: ${order}`, async ({ obsidian }) => {
    const { page } = obsidian
    const s = await scene(page, `three-${order}`)
    await setGate(page, { holdSaves: true })
    await s.edit("purpose", A)
    expect(await jobs(page)).toBe(1)
    await s.edit("purpose", B)
    await s.revisit()
    await s.look("back")
    await s.edit("purpose", C)
    const waiting = await jobs(page)
    const gone = new Set<number>()
    for (let turn = 0; turn < 6; turn++) {
      const left = [...Array(await jobs(page)).keys()].filter((i) => !gone.has(i))
      if (!left.length) break
      // acb: in the order they were asked. abc: after the first, the one asked last (the old screen's) goes before the new screen's.
      const next = order === "acb" || turn === 0 ? left[0] : left[left.length - 1]
      gone.add(next)
      await letGo(page, next)
      await s.look(`save ${next} done`)
    }
    await s.revisit()
    await s.look("final")
    await s.done({ waiting, saves: gone.size, logged: dropSaveErrors(obsidian.errors) })
  })
}

test("text given up while an older save waits does not come back", async ({ obsidian }) => {
  const { page } = obsidian
  const s = await scene(page, "discard")
  await setGate(page, { holdSaves: true })
  await s.edit("purpose", A)
  await s.edit("purpose", B)
  await s.revisit()
  await s.look("back")
  const pressed = (await latest(page).count()) > 0
  if (pressed) {
    await latest(page).first().click()
    await s.look("given up")
  }
  for (let i = 0; i < (await jobs(page)) && i < 6; i++) {
    await letGo(page, i)
    await s.look(`save ${i} done`)
  }
  await s.revisit()
  await s.look("final")
  await setGate(page, { holdSaves: false })
  await s.edit("purpose", C)
  await s.revisit()
  await s.look("typed again")
  await s.done({ pressed, logged: dropSaveErrors(obsidian.errors) })
})

for (const order of ["reversed", "ordered"] as const) {
  test(`a synced change not yet seen is not replaced: ${order}`, async ({ obsidian }) => {
    const { page } = obsidian
    const s = await scene(page, `restore-${order}`)
    // The sync lands while the field is being typed in, so the screen does not show it.
    await area(page, "successLine").fill("50人")
    await modify(page, s.file, NOTE.replace("30人", "40人"))
    await page.waitForTimeout(600)
    await area(page, "successLine").blur()
    await s.look("typed 50人")
    if (order === "reversed") await setGate(page, { holdNext: true })
    await s.edit("successLine", "30人")
    const parked = await held(page)
    if (order === "reversed") await s.revisit()
    await s.look("back at 30人")
    await letHeldGo(page)
    await s.look("before 35人")
    await s.edit("successLine", "35人")
    await s.look("after 35人")
    await s.revisit()
    await s.look("final")
    if (await latest(page).count()) {
      await latest(page).first().click()
      await s.look("given up")
      await s.edit("successLine", "45人")
      await s.revisit()
      await s.look("typed again")
    }
    await s.done({ parked, logged: dropSaveErrors(obsidian.errors) })
  })
}

for (const speed of ["quick", "slow"] as const) {
  test(`only a line break is added while a sync waits: ${speed}`, async ({ obsidian }) => {
    const { page } = obsidian
    const s = await scene(page, `blank-${speed}`)
    await area(page, "successLine").click()
    await modify(page, s.file, NOTE.replace("30人", "40人"))
    await page.waitForTimeout(600)
    await setGate(page, { holdSaves: speed === "slow", holdNext: false })
    await s.edit("successLine", "30人\n")
    const waiting = await jobs(page)
    for (let i = 0; i < (await jobs(page)); i++) await letGo(page, i)
    await setGate(page, { holdSaves: false })
    await s.look("before 35人")
    await s.edit("successLine", "35人")
    await s.revisit()
    await s.look("final")
    await s.done({ waiting, logged: dropSaveErrors(obsidian.errors) })
  })
}

for (const later of ["same", "changed"] as const) {
  test(`given up while two saves wait and a sync came: ${later}`, async ({ obsidian }) => {
    const { page } = obsidian
    const s = await scene(page, `giveup-${later}`)
    await setGate(page, { holdSaves: true })
    await area(page, "successLine").click()
    await modify(page, s.file, NOTE.replace("30人", "40人"))
    await page.waitForTimeout(600)
    await s.edit("successLine", "50人")
    await s.edit("successLine", "60人")
    await s.revisit()
    await s.look("back")
    const pressed = (await latest(page).count()) > 0
    if (pressed) await latest(page).first().click()
    await s.look("given up")
    for (let i = 0; i < (await jobs(page)) && i < 6; i++) await letGo(page, i)
    await setGate(page, { holdSaves: false })
    await s.look("saves done")
    if (later === "changed") {
      // Another sync, while the field is in use, so the screen does not show it.
      await area(page, "successLine").click()
      await modify(page, s.file, NOTE.replace("30人", "45人"))
      await page.waitForTimeout(600)
    }
    await s.edit("successLine", "35人")
    await s.revisit()
    await s.look("final")
    await s.done({ pressed, logged: dropSaveErrors(obsidian.errors) })
  })
}

test("renamed elsewhere, then the latest is shown and edited", async ({ obsidian }) => {
  const { page } = obsidian
  const s = await scene(page, "renamed")
  const to = `${GOALS}/renamed-after.md`
  await area(page, "successLine").click()
  await page.evaluate(
    async ([from, path]) => {
      const app = window.app as unknown as { vault: { getAbstractFileByPath(path: string): unknown }; fileManager: { renameFile(file: unknown, path: string): Promise<void> } }
      await app.fileManager.renameFile(app.vault.getAbstractFileByPath(from), path)
    },
    [s.file, to] as const,
  )
  s.moved(to)
  await modify(page, to, NOTE.replace("30人", "40人"))
  await page.waitForTimeout(600)
  await area(page, "successLine").fill("50人")
  // Focus stays on the right side, so the redraw keeps waiting.
  await area(page, "purpose").click()
  await s.look("typed 50人")
  await area(page, "successLine").fill("30人")
  await area(page, "purpose").click()
  await s.look("back at 30人")
  await area(page, "successLine").fill("35人")
  await area(page, "purpose").click()
  await s.look("typed 35人")
  await area(page, "purpose").blur()
  await s.revisit()
  await s.look("final")
  await s.done({ logged: dropSaveErrors(obsidian.errors) })
})

test("ordinary edits, quick edits and a failed save", async ({ obsidian }) => {
  const { page } = obsidian
  const s = await scene(page, "ordinary")
  for (const text of [A, B, C]) {
    await area(page, "purpose").fill(text)
    await area(page, "purpose").blur()
  }
  await s.look("three quick edits")
  await s.edit("successLine", "12人")
  await s.edit("notes", "雨の時は屋内。")
  await area(page, "purpose").fill("離れる直前の文")
  await s.revisit()
  await s.edit("purpose", "戻ってすぐの文")
  await s.revisit()
  await s.look("back")
  await setGate(page, { failNext: true })
  await s.edit("purpose", "失敗する文")
  await s.edit("purpose", "失敗の後の文")
  await s.revisit()
  await s.look("final")
  await s.done({ logged: dropSaveErrors(obsidian.errors) })
})

// ---- Recorded for the PR ----

const GOAL = "星空観察会の案内ページ"

async function typeOver(page: Page, key: Field, text: string): Promise<void> {
  await area(page, key).click()
  await page.keyboard.press("Control+A")
  await page.waitForTimeout(400)
  await typeSlowly(page, text)
  await page.waitForTimeout(400)
}

test("scene three: the last text is the one that stays", async ({ obsidian }) => {
  const { page } = obsidian
  const s = await scene(page, GOAL)
  await setGate(page, { holdSaves: true })
  const stop = startRecording("three")
  await label(page, "検査用に、保存だけを遅らせています")
  await page.waitForTimeout(1200)
  for (const text of [A, B]) {
    await typeOver(page, "purpose", text)
    await area(page, "purpose").blur()
    await page.waitForTimeout(500)
  }
  await open(page, OTHER)
  await page.waitForTimeout(1000)
  await open(page, s.file)
  await page.waitForTimeout(1000)
  await typeOver(page, "purpose", C)
  await area(page, "purpose").blur()
  await page.waitForTimeout(800)
  await shot(page, "three-1-typed")
  await label(page, "遅れていた保存が、順に終わります")
  for (let i = 0; i < (await jobs(page)) && i < 6; i++) {
    await letGo(page, i)
    await page.waitForTimeout(700)
  }
  await label(page, "保存が全部終わりました")
  await page.waitForTimeout(1500)
  await open(page, OTHER)
  await page.waitForTimeout(700)
  await open(page, s.file)
  await page.waitForTimeout(2500)
  await s.look("final")
  await shot(page, "three-2-final")
  await stop()
  save("scene-three", { trace: s.trace, logged: dropSaveErrors(obsidian.errors) })
})

test("scene restore: the change from elsewhere stays, and so does the text", async ({ obsidian }) => {
  const { page } = obsidian
  const s = await scene(page, GOAL)
  const stop = startRecording("restore")
  await label(page, "ノートの達成ラインは30人")
  await page.waitForTimeout(1200)
  await typeOver(page, "successLine", "50人")
  await modify(page, s.file, NOTE.replace("30人", "40人"))
  await label(page, "ほかの端末から、40人が同期で届きました")
  await page.waitForTimeout(1200)
  await area(page, "successLine").blur()
  await page.waitForTimeout(1800)
  await clearNotices(page)
  await setGate(page, { holdNext: true })
  await label(page, "30人に戻します（検査用に、この読み込みだけを遅らせています）")
  await typeOver(page, "successLine", "30人")
  await area(page, "successLine").blur()
  await page.waitForTimeout(600)
  const parked = await held(page)
  await open(page, OTHER)
  await page.waitForTimeout(800)
  await open(page, s.file)
  await page.waitForTimeout(800)
  await letHeldGo(page)
  await label(page, "ノートは40人。画面に出ている数を見て、35人に直します")
  await page.waitForTimeout(1500)
  await s.look("before 35人")
  await shot(page, "restore-1-before")
  await typeOver(page, "successLine", "35人")
  await area(page, "successLine").blur()
  await page.waitForTimeout(2200)
  await s.look("final")
  const text = await readNote(page, s.file)
  await label(page, `今のノートの達成ライン：${text.includes("40人") ? "40人（残っています）" : text.includes("35人") ? "35人（40人は消えました）" : "ほかの文"}`)
  await page.waitForTimeout(3000)
  await shot(page, "restore-2-final")
  await stop()
  save("scene-restore", { parked, trace: s.trace, logged: dropSaveErrors(obsidian.errors) })
})
