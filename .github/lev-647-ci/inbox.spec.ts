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
    expect(notices[0].duration).toBeGreaterThan(500)
    expect(notices[0].inside).toBe(true)
  }
})
