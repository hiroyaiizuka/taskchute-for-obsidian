import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"
import type { Page } from "@playwright/test"
import { test, expect } from "../../fixtures"
import { PLUGIN_ID, enableAiTasks, openTaskChute, writeNodeCli } from "../../helpers/aiTask"
import { createNotes } from "../../helpers/vault"

const out = process.env.OUT!
const version = process.env.VERSION!
const after = version === "after"
const goal = "星空観察会"
const note = "Goals/" + goal + ".md"
const inbox = ".taskchute/inbox/"
const file = inbox + "proposal-1797667200000-13abc.json"
const body = "---\nstatus: in-progress\n---\n\n## 目的\n\nみんなで冬の星座を探す。\n\n## 成功条件\n\n観察会を開き、星座の見つけ方を持ち帰ってもらう。\n"
const proposal = (name = goal) => JSON.stringify({
  version: 1, target: { kind: "goal", name }, tasks: [{ name: "星図を用意する" }],
})
function put(dir: string, p: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true })
  fs.writeFileSync(path.join(dir, p), text)
}
function hashes(dir: string) {
  const files = fs.readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter(p => p.endsWith(".md") || p.startsWith(inbox)).sort()
  return Object.fromEntries(files.map(p => [p, createHash("sha256").update(fs.readFileSync(path.join(dir,p))).digest("hex")]))
}
function save(name: string, value: unknown) {
  fs.writeFileSync(path.join(out, version + "-" + name + ".json"), JSON.stringify(value, null, 2))
  console.log(name, JSON.stringify(value))
}
async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(out, version + "-" + name + ".png") })
}
async function observe(page: Page) {
  await page.mouse.move(15, 550)
  await page.evaluate(() => {
    const events: any[] = (window as any).shown647 = []
    const seen = new Map<Element, any>()
    function check() {
      const visible = new Set<Element>()
      for (const el of document.querySelectorAll(".notice")) {
        const text = el.textContent || ""
        if (!text.includes(".taskchute/inbox/")) continue
        const r = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        if (!r.height || !r.width || Number(style.opacity) < 0.5 || style.visibility === "hidden") continue
        visible.add(el)
        if (!seen.has(el)) {
          const item = { text, start: performance.now(), duration: null, font: style.fontSize, inside: false }
          seen.set(el, item)
          events.push(item)
        }
        const range = document.createRange()
        range.selectNodeContents(el)
        const rects = Array.from(range.getClientRects())
        if (rects.length && rects.every(t => t.left >= 0 && t.right <= innerWidth && t.top >= 0 && t.bottom <= innerHeight && t.left >= r.left - 1 && t.right <= r.right + 1 && t.bottom <= r.bottom + 1)) seen.get(el).inside = true
      }
      for (const [el, item] of seen) if (!visible.has(el)) {
        item.duration = Math.round(performance.now() - item.start)
        seen.delete(el)
      }
      requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  })
}
const events = (page: Page) => page.evaluate(() => (window as any).shown647)
async function prepare(page: Page) {
  await page.setViewportSize({ width: 1050, height: 650 })
  await createNotes(page, { [note]: body })
  await page.evaluate(async ([id, p]) => {
    const app = window.app as any
    const plugin = app.plugins.plugins[id]
    Object.assign(plugin.settings, { goalFeatureEnabled: true, goalsFolder: "Goals" })
    await plugin.saveSettings()
    await app.workspace.getLeaf().openFile(app.vault.getAbstractFileByPath(p), { state: { mode: "preview" } })
  }, [PLUGIN_ID, note])
  await page.waitForTimeout(900)
  await observe(page)
}
const disable = (page: Page) => page.evaluate(id => window.app.plugins.disablePlugin(id), PLUGIN_ID)
const enable = (page: Page) => page.evaluate(id => (window.app.plugins as any).enablePlugin(id), PLUGIN_ID)
test.use({ language: "ja" })
test("proposal written while disabled survives reload", async ({ obsidian: { page, vaultDir } }) => {
  await prepare(page)
  await disable(page)
  put(vaultDir, file, proposal())
  const original = hashes(vaultDir)
  await enable(page)
  await page.waitForTimeout(1300)
  await shot(page, "reload")
  await page.waitForTimeout(17500)
  const notices = await events(page)
  save("reload", { notices, original, final: hashes(vaultDir) })
  expect(hashes(vaultDir)).toEqual(original)
  expect(notices).toHaveLength(after ? 1 : 0)
  if (after) {
    expect(notices[0].text).toContain(goal)
    expect(notices[0].text).toContain(file)
    expect(notices[0].text).toContain("未反映の可能性")
    expect(notices[0].duration).toBeGreaterThan(14000)
    expect(notices[0].duration).toBeLessThan(17000)
    expect(notices[0].inside).toBe(true)
  }
})

test("late arrival, processed record and two real polling ticks", async ({ obsidian: { page, vaultDir } }) => {
  test.setTimeout(100_000)
  await prepare(page)
  const recorded = inbox + "proposal-tc-task-sample-1797667200000-345ab.json"
  await disable(page)
  await shot(page, "disabled")
  put(vaultDir, recorded, proposal())
  put(vaultDir, recorded.replace(".json", ".written.json"), JSON.stringify(["task:星図を用意する"]))
  const start = Date.now()
  await enable(page)
  await page.waitForTimeout(1600)
  await shot(page, "enabled")
  expect(await events(page)).toEqual([])
  const original = hashes(vaultDir)
  const arrived = Date.now()
  put(vaultDir, file, proposal())
  const full = hashes(vaultDir)
  await shot(page, "arrived")
  expect(full).toEqual({ ...original, [file]: createHash("sha256").update(proposal()).digest("hex") })
  for (let i = 0; i < 10; i++) {
    const wait = 29700 + i * 100 - (Date.now() - start)
    if (wait > 0) await page.waitForTimeout(wait)
    await shot(page, "poll" + i)
  }
  await page.waitForTimeout(Math.max(0, 32000 - (Date.now() - start)))
  await shot(page, "late")
  const first = await events(page)
  await page.waitForTimeout(Math.max(0, 63500 - (Date.now() - start)))
  await shot(page, "second-tick")
  const notices = await events(page)
  save("late", { arrivalMs: arrived - start, first, notices, original: full, final: hashes(vaultDir) })
  expect(hashes(vaultDir)).toEqual(full)
  expect(first).toHaveLength(after ? 1 : 0)
  expect(notices).toHaveLength(after ? 1 : 0)
  if (after) {
    expect(notices[0].text).toContain(goal)
    expect(notices[0].text).toContain(file)
    expect(notices[0].text).toContain("未反映の可能性")
    expect(notices[0].inside).toBe(true)
    expect(notices[0].duration).toBeGreaterThan(11000)
  }
})

test("missing, recently edited and stale targets require a manual check", async ({ obsidian: { page, vaultDir } }) => {
  await prepare(page)
  const old = "冬の遠足"
  const stalePath = "Goals/" + old + ".md"
  await createNotes(page, { [stalePath]: body })
  const date = Date.now() / 1000 - 72 * 3600
  fs.utimesSync(path.join(vaultDir, stalePath), date, date)
  await page.waitForFunction(([p, time]) => (window.app.vault as any).getAbstractFileByPath(p).stat.mtime <= time, [stalePath, date * 1000 + 1000], { timeout: 8000 })
  await disable(page)
  const missingFile = file.replace("13abc", "12bbb")
  const oldFile = file.replace("13abc", "13bce")
  put(vaultDir, file, proposal())
  put(vaultDir, missingFile, proposal("夏の合宿"))
  put(vaultDir, oldFile, proposal(old))
  fs.utimesSync(path.join(vaultDir, oldFile), date + 3600, date + 3600)
  await page.waitForTimeout(500)
  await page.evaluate(async p => {
    const v = window.app.vault as any
    await v.append(v.getAbstractFileByPath(p), "\n下見は来週。\n")
  }, note)
  const original = hashes(vaultDir)
  await enable(page)
  await page.waitForTimeout(1300)
  await shot(page, "uncertain")
  await page.waitForTimeout(17500)
  const notices = await events(page)
  save("uncertain", { notices, original, final: hashes(vaultDir) })
  expect(hashes(vaultDir)).toEqual(original)
  expect(notices).toHaveLength(after ? 3 : 0)
  if (after) for (const [name, p] of [[goal, file], [old, oldFile], ["夏の合宿", missingFile]]) {
    const shown = notices.find((n: any) => n.text.includes(p))
    expect(shown.text).toContain(name)
    expect(shown.text).toContain("未反映かどうか確認できません")
    expect(shown.inside).toBe(true)
    expect(shown.duration).toBeGreaterThan(11000)
  }
})

test("live session exclusively consumes its path and applies once", async ({ obsidian: { page, vaultDir } }, testInfo) => {
  test.setTimeout(100_000)
  const argvFile = testInfo.outputPath("argv.json")
  const cli = writeNodeCli(testInfo.outputPath("bin"), "claude-args", [
    'require("node:fs").writeFileSync(' + JSON.stringify(argvFile) + ', JSON.stringify(process.argv.slice(2)))',
    'console.log("Synthetic local session")',
    'setInterval(() => {}, 1000)',
  ].join("\n"))
  await enableAiTasks(page, cli, "terminal")
  await page.evaluate(id => Object.assign((window.app.plugins.plugins[id] as any).settings, { goalFeatureEnabled: true, goalsFolder: "Goals" }) && true, PLUGIN_ID)
  await createNotes(page, { [note]: body })
  await observe(page)
  await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  await view.locator(".drawer-toggle").click()
  await view.locator('.navigation-nav-item[data-section="tree"]').click()
  const row = page.locator('.goal-tree__item[data-goal-path="' + note + '"] > .goal-tree__row')
  await row.hover()
  await row.locator(".goal-tree__ai").click()
  await page.locator('.ai-launch-picker [data-ai-start="claude"]').click()
  await expect.poll(() => fs.existsSync(argvFile), { timeout: 20000 }).toBe(true)
  const prompt = JSON.parse(fs.readFileSync(argvFile, "utf8")).at(-1)
  const requested = prompt.match(/\.taskchute\/inbox\/proposal-\d+-[0-9a-f]{5}\.json/)[0]
  // Pause only the real session's remove so the file spans the 30s scan.
  await page.evaluate(p => {
    const adapter = window.app.vault.adapter as any
    const trace = (window as any).active647 = { reads: 0, removes: 0, listed: 0 }
    const gate = new Promise<void>(resolve => { (window as any).release647 = resolve })
    const read = adapter.read.bind(adapter)
    const remove = adapter.remove.bind(adapter)
    const list = adapter.list.bind(adapter)
    adapter.read = (...args: any[]) => {
      if (args[0] === p) trace.reads++
      return read(...args)
    }
    adapter.remove = async (...args: any[]) => {
      if (args[0] === p) {
        trace.removes++
        await gate
      }
      return remove(...args)
    }
    adapter.list = async (...args: any[]) => {
      const result = await list(...args)
      if (args[0] === ".taskchute/inbox" && result.files.includes(p)) trace.listed++
      return result
    }
  }, requested)
  const payload = JSON.stringify({ version: 1, target: { kind: "goal", name: goal }, log: [{ date: "2026-12-19", text: "星図を準備した" }] })
  put(vaultDir, requested, payload)
  await page.waitForFunction(() => (window as any).active647.removes === 1, undefined, { timeout: 10000 })
  await page.waitForTimeout(32500)
  const trace = await page.evaluate(() => (window as any).active647)
  const notices = await events(page)
  save("active", { trace, notices })
  expect(trace).toEqual({ reads: 1, removes: 1, listed: after ? 1 : 0 })
  expect(notices).toEqual([])
  expect(fs.readFileSync(path.join(vaultDir, requested), "utf8")).toBe(payload)
  await page.evaluate(() => (window as any).release647())
  const contents = () => fs.readFileSync(path.join(vaultDir, note), "utf8")
  await expect.poll(contents).toContain("星図を準備した")
  await page.waitForTimeout(1800)
  expect(contents().split("星図を準備した").length).toBe(2)
  expect(fs.existsSync(path.join(vaultDir, requested))).toBe(false)
  expect(await events(page)).toEqual([])
})

test.describe("cold start", () => {
  const project = "Sky Atlas"
  const projectNote = "Projects/Sky Atlas.md"
  const data = JSON.stringify({ version: 1, target: { kind: "project", name: project }, tasks: [{ name: "Print maps" }] })
  test.use({ language: "en", seedVault: {
    [".obsidian/plugins/" + PLUGIN_ID + "/data.json"]: JSON.stringify({ projectsFolder: "Projects" }),
    [projectNote]: "---\nstatus: active\n---\n\nCheck the winter sky.\n",
    [file]: data,
  } })
  test("project proposal already present when the app starts", async ({ obsidian: { page, vaultDir } }) => {
    await observe(page)
    await page.waitForTimeout(1600)
    const notices = await events(page)
    save("startup", { notices, hashes: hashes(vaultDir) })
    expect(notices).toHaveLength(after ? 1 : 0)
    if (after) {
      expect(notices[0].text).toContain("Sky Atlas")
      expect(notices[0].text).toContain(file)
      expect(notices[0].text).toContain("may still be pending")
      expect(notices[0].inside).toBe(true)
    }
    expect(fs.readFileSync(path.join(vaultDir, file), "utf8")).toBe(data)
    expect(fs.readFileSync(path.join(vaultDir, projectNote), "utf8")).toBe("---\nstatus: active\n---\n\nCheck the winter sky.\n")
  })
})
