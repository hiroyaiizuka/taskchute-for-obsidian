import type { App } from "obsidian"
import fs from "node:fs"
import path from "node:path"
import { test, expect } from "../../fixtures"
import { project, data, note, openProject, panel, button } from "./common"
import { step, record } from "./trace"

const body = note + "## Log\n- [[2026-01-05]]\n    - 💬 18:10 Earlier\n"
test.use({ seedVault: { [project]: body, [data]: JSON.stringify({projectCommentsEnabled: true}) } })
test("a stale delete and held Enter cannot write to a recreated note", async ({obsidian}) => {
  const { page, vaultDir } = obsidian
  await openProject(page)
  await page.locator(button).click()
  const box = page.locator(panel)
  const input = box.locator("textarea")
  const add = box.locator(".taskchute-comment-composer__add")
  const raw = () => fs.readFileSync(path.join(vaultDir,project), "utf8")
  await expect(box.locator(".taskchute-comment-text")).toHaveText("Earlier")
  await input.fill("Draft")
  step("replace-and-delete")
  const probe = await page.evaluateHandle(async ({project,body,panel}) => {
    const vault = (window.app as unknown as App).vault
    const stale = document.querySelector<HTMLButtonElement>(panel + " .taskchute-comment-delete")
    const original = vault.getFileByPath(project)
    if (!original || !stale) throw Error("missing original")
    await vault.delete(original)
    const other = await vault.create(project, body)
    const state = { distinct: original !== other, stale: stale.isConnected, writes: 0, undo: false,
      keys: [] as { repeat: boolean, focused: boolean, trusted: boolean, prevented: boolean }[] }
    vault.on("modify", f => { if (f === other) state.writes++ })
    new MutationObserver(() => {
      if (document.querySelector(".taskchute-undo-notice")) state.undo = true
    }).observe(document.body, {subtree: true, childList: true})
    if (state.distinct && state.stale) {
      console.info("tc263:reject-delete")
      stale.click()
    }
    return state
  }, { project, body, panel })
  const info = async () => {
    const s = await probe.jsonValue()
    record("probe", { ...s, intact: raw() === body })
    return s
  }
  expect(await info(), "inconclusive without stale list and distinct TFile").toMatchObject({stale:true,distinct:true})
  await expect(page.locator(".notice").filter({hasText:"Could not save the comment"})).toBeVisible()
  step("done-reject-delete")
  await expect(input).toHaveValue("Draft")
  await expect(page.locator(".taskchute-undo-notice")).toHaveCount(0)
  expect(raw()).toBe(body)
  expect(await info()).toMatchObject({writes:0,undo:false})
  await add.focus()
  const first = await box.locator(".taskchute-comment-text").elementHandle()
  await probe.evaluate(s => {
    document.addEventListener("keydown", e => {
      if (e.key !== "Enter") return
      const key = {repeat: e.repeat, focused: !!document.activeElement?.matches(".taskchute-comment-composer__add"),
        trusted:e.isTrusted, prevented:false}
      s.keys.push(key)
      queueMicrotask(() => { key.prevented = e.defaultPrevented })
    }, true)
  })
  step("enter")
  await page.keyboard.down("Enter")
  await expect(page.locator(".notice").filter({hasText:"project note was recreated"})).toBeVisible()
  await page.waitForFunction(el => !el.isConnected, first)
  await expect(box.locator(".taskchute-comment-text")).toHaveText("Earlier")
  step("repeat")
  await expect(add).toBeFocused()
  await page.keyboard.down("Enter")
  await page.keyboard.up("Enter")
  await expect(add).toBeFocused()
  await expect(input).toHaveValue("Draft")
  expect(raw()).toBe(body)
  const state = await info()
  expect(state).toMatchObject({writes:0,undo:false})
  expect(state.keys.map(k => [k.repeat,k.focused,k.trusted])).toEqual([[false,true,true],[true,true,true]])
  step("fresh-press")
  await page.keyboard.press("Enter")
  await expect(box.locator(".taskchute-comment-text")).toHaveText(["Earlier", "Draft"])
  await expect(input).toHaveValue("")
  await expect.poll(() => raw().split("💬").length - 1).toBe(2)
  expect(raw().split(" Draft\n").length - 1).toBe(1)
  expect(raw()).toContain("Earlier")
  expect((await info()).writes).toBe(1)

  step("delete-original")
  const entry = box.locator("li").filter({hasText: "Earlier"})
  await entry.hover()
  await entry.locator(".taskchute-comment-delete").click()
  const undo = page.locator(".taskchute-undo-notice button")
  await expect(undo).toBeVisible()
  await expect(box.locator(".taskchute-comment-text")).toHaveText("Draft")
  const afterDelete = raw()
  expect(afterDelete).not.toContain("Earlier")
  expect(afterDelete).toContain(" Draft")
  step("replace-before-undo")
  const replacement = await page.evaluateHandle(async ({project,afterDelete}) => {
    const vault = (window.app as unknown as App).vault
    const original = vault.getFileByPath(project)
    if (!original) throw Error("missing original")
    await vault.delete(original)
    const other = await vault.create(project, afterDelete)
    const state = { distinct: original !== other, writes: 0 }
    vault.on("modify", f => { if (f === other) state.writes++ })
    return state
  }, {project,afterDelete})
  expect(await replacement.jsonValue()).toEqual({distinct:true,writes:0})
  step("reject-undo")
  await undo.click()
  const recover = box.locator(".taskchute-comment-tap.has-draft")
  await expect(recover).toContainText("Earlier")
  step("done-reject-undo")
  await recover.click()
  await expect(input).toHaveValue("Earlier")
  await expect(box.locator(".taskchute-comment-text")).toHaveText("Draft")
  const final = await replacement.jsonValue()
  record("undo", {...final, intact: raw() === afterDelete, recovered: await input.inputValue() === "Earlier"})
  expect(final).toEqual({distinct:true,writes:0})
  expect(raw()).toBe(afterDelete)
})
