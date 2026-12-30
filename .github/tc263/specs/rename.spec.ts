import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../../fixtures"; import { step } from "./trace"
import { PLUGIN_ID, openTaskChute } from "../../helpers/aiTask"

const old = "TaskChute/Projects/Course site.md"
const moved = "TaskChute/Projects/Course archive.md"
const source = "---\nstatus: todo\n---\nOriginal sample\n\n## Log\n"
const replacement = "---\nstatus: todo\n---\nReplacement sample\n\n## Log\n"
const message = "Course sample 263"
test.use({ seedVault: {
  [old]: source,
  [".obsidian/plugins/" + PLUGIN_ID + "/data.json"]: JSON.stringify({
    projectCommentsEnabled: true, dayCommentsEnabled: false, folderNames: { project: "Projects" },
  }),
} })

test("a renamed project retains its draft and receives the only post", async ({ obsidian, home }) => {
  const out = process.env.TC_EVIDENCE
  if (!out || !home) throw Error("isolation_required")
  const { page, vaultDir } = obsidian
  const emit = (step: string, data: object) =>
    fs.appendFileSync(path.join(out, "rename.jsonl"), JSON.stringify({ step, ...data }) + "\n")
  const raw = (name: string) => fs.readFileSync(path.join(vaultDir, name), "utf8")
  const count = (text: string) => text.split(message).length - 1
  step("test:open-taskchute"); await openTaskChute(page)
  const view = page.locator(".taskchute-view-root")
  step("test:open-drawer"); await view.locator(".drawer-toggle").click()
  step("test:open-projects"); await view.locator('.navigation-nav-item[data-section="projects"]').click()
  step("test:open-project"); await page.locator(".project-board-card", { hasText: "Course site" }).click()
  const title = page.locator(".project-screen__title")
  await expect(title).toHaveText("📁 Course site")
  const button = page.locator(".project-screen-frame > .taskchute-day-comments-button")
  const panel = page.locator(".project-screen-frame > .taskchute-day-comments-window")
  const input = panel.locator("textarea")
  step("test:open-comments"); await button.click()
  step("test:type-draft"); await input.fill(message)
  await expect(input).toHaveValue(message)
  expect(raw(old) === source).toBe(true)
  step("test:rename"); const ref = await page.evaluateHandle(async ({ old, moved, replacement }) => {
    const { workspace, vault, fileManager } = window.app as unknown as import("obsidian").App
    const leaf = workspace.activeLeaf
    const original = vault.getFileByPath(old)
    if (!original || !leaf || leaf.getViewState().type !== "taskchute-project" ||
        leaf.getViewState().state?.path !== old || vault.getAbstractFileByPath(moved)) throw Error("invalid_seed")
    const view = leaf.view
    const doc = document
    await fileManager.renameFile(original, moved)
    const sameAfterRename = vault.getFileByPath(moved) === original
    const other = await vault.create(old, replacement)
    return { doc, leaf, view, original, other, sameAfterRename, old, moved }
  }, { old, moved, replacement })
  const observe = async (step: string) => {
    const state = await ref.evaluate(async r => {
      const { workspace, vault } = window.app as unknown as import("obsidian").App
      const file = vault.getFileByPath(r.moved)
      const other = vault.getFileByPath(r.old)
      if (!file || !other) throw Error("missing_note")
      return {
        sameTab: document === r.doc && workspace.activeLeaf === r.leaf && r.leaf.view === r.view,
        pointsToMoved: r.leaf.getViewState().state?.path === r.moved,
        sameFile: r.sameAfterRename && file === r.original,
        distinct: file !== other && other === r.other && other !== r.original,
        first: await vault.read(file), second: await vault.read(other),
      }
    })
    const first = raw(moved), second = raw(old)
    const { sameTab, pointsToMoved, sameFile, distinct } = state
    const text = await input.count() === 1 ? await input.inputValue() : null
    const draft = text === message ? "original" : text === "" ? "empty" : text === null ? "missing" : "other"
    const result = { sameTab, pointsToMoved, sameFile, distinct, draft,
      reread: state.first === first && state.second === second,
      originalIntact: first === source, otherIntact: second === replacement,
      originalCount: count(first), otherCount: count(second),
      onlyExpectedAppend: first.startsWith(source) &&
        /^- \[\[\d{4}-\d{2}-\d{2}\]\]\n {4}- 💬 \d{2}:\d{2} Course sample 263\n$/.test(first.slice(source.length)),
    }
    emit(step, result)
    return result
  }
  const unchanged = { sameTab: true, pointsToMoved: true, sameFile: true, distinct: true,
    reread: true, originalIntact: true, otherIntact: true, originalCount: 0, otherCount: 0 }
  step("test:check-after-rename"); expect(await observe("reused")).toMatchObject(unchanged)
  await expect(title).toHaveText("📁 Course archive")
  step("test:close-comments"); await button.click()
  await expect(panel).toHaveCount(0)
  step("test:reopen-comments"); await button.click()
  await expect(panel).toBeVisible()
  // Do not retype a missing draft or submit an empty replacement.
  step("test:check-after-reopen"); expect(await observe("reopened")).toMatchObject({ ...unchanged, draft: "original" })
  const send = panel.locator(".taskchute-comment-composer__add")
  const receipt = await send.evaluateHandle(el => {
    const r = { clicks: 0, trusted: false }
    el.addEventListener("click", e => { r.clicks++; r.trusted = e.isTrusted }, { capture: true, passive: true })
    return r
  })
  try {
    step("test:send"); await send.click()
    await expect(panel.locator("li").filter({ hasText: message })).toHaveCount(1)
  } finally {
    step("test:check-after-send"); const click = await receipt.jsonValue()
    emit("submit", click)
    const end = await observe("readback")
    expect(click).toEqual({ clicks: 1, trusted: true })
    expect(end).toMatchObject({ ...unchanged, draft: "empty", originalIntact: false,
      originalCount: 1, onlyExpectedAppend: true })
  }
})
