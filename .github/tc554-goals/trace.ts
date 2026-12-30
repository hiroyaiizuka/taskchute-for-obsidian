import fs from "node:fs"
import path from "node:path"
import { expect, type Page } from "@playwright/test"
import type { ObsidianSession } from "./obsidian/launch"

let popupErrors = 0
export function listen(page: Page) {
  popupErrors = 0
  page.context().on("page", other => {
    other.on("pageerror", () => popupErrors++)
    other.on("console", msg => { if (msg.type() === "error") popupErrors++ })
  })
}

declare global {
  interface Window { tc554Finish(): object[] }
}
export async function begin(page: Page) {
  await page.evaluate(() => {
    const app = window.app
    const plugin = app.plugins.plugins["taskchute-plus"] as {
      settings: { goalsFolder?: string; goalFeatureEnabled?: boolean }
      pathManager: object
    }
    const vault = app.vault as unknown as {
      getAllFolders(): Array<{path: string}>
      on(kind: string, fn: (file: {path: string}) => void): void
    }
    const tab = app.setting.activeTab!
    const events: object[] = []
    const start = performance.now()
    let saves = 0, last = ""
    const snapshot = (event: string) => {
      const rows = Array.from(tab.containerEl.querySelectorAll<HTMLElement>(".setting-item"))
        .filter(el => el.querySelector(".setting-item-name")?.textContent?.trim() === "Goal files location")
        .map(el => ({
          visible: el.getClientRects().length > 0 && el.ownerDocument.defaultView!.getComputedStyle(el).visibility !== "hidden",
          input: el.querySelector("input")?.value ?? null,
          dropdown: el.querySelector("select")?.value ?? null,
        }))
      const state = { saves, enabled: !!plugin.settings.goalFeatureEnabled,
        folder: plugin.settings.goalsFolder ?? null,
        listed: vault.getAllFolders().some(f => f.path === "TaskChute/Goals"), rows }
      const next = JSON.stringify(state)
      if (event !== "DOM" || next !== last) events.push({ ms: +(performance.now() - start).toFixed(2), event, ...state })
      last = next
    }
    const watch = (obj: object, name: string) => {
      const target = obj as Record<string, (...args: unknown[]) => unknown>
      const original = target[name]
      if (typeof original !== "function") return
      target[name] = function (...args) {
        if (name === "saveSettings") saves++
        snapshot(name)
        const result = original.apply(this, args)
        if (result instanceof Promise) {
          void result.then(() => snapshot(name + ".end"), () => snapshot(name + ".error"))
        } else snapshot(name + ".return")
        return result
      }
    }
    watch(tab, "update")
    watch(tab, "refreshDomState")
    watch(plugin, "saveSettings")
    for (const method of ["resolveGroupFolderPath", "ensureFolderExists", "flushRememberedFolderNames"]) {
      watch(plugin.pathManager, method)
    }
    vault.on("create", file => { if (file.path === "TaskChute/Goals") snapshot("create") })
    const observer = new MutationObserver(() => snapshot("DOM"))
    observer.observe(tab.containerEl, { subtree: true, childList: true, attributes: true })
    snapshot("before")
    window.tc554Finish = () => {
      observer.disconnect()
      snapshot("after")
      return events
    }
  })
}
export async function finish(session: ObsidianSession, iteration: number) {
  const events = await session.page.evaluate(() => window.tc554Finish?.() ?? [])
  const errors = popupErrors + session.errors.length
  fs.writeFileSync(path.join(process.env.HOME!, "events-" + iteration + ".json"), JSON.stringify({iteration, errors, events}))
  expect(errors).toBe(0)
}
