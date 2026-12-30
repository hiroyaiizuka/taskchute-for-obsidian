import type { Page } from "@playwright/test"
import { PLUGIN_ID } from "../../helpers/aiTask"

type Tick = {
  event: string
  unixMs: number
  ms: number
  tab?: number
  text?: string
  location?: string
}
declare global {
  interface Window {
    twoTabTicks: Tick[]
    twoTabDone: boolean
  }
}

// Time the two DOM clicks in the renderer. Crossing the Playwright connection
// between clicks would impose an arbitrary minimum interval, even at zero.
export async function arm(page: Page, trigger: "chooser" | "settings" | "ready", first: number, gap: number, file: string) {
  await page.evaluate(({ id, trigger, first, gap, file }) => {
    const plugin = window.app.plugins.plugins[id] as {
      settings: { locationMode?: string }
      saveSettings(): Promise<void>
      pathManager: { onFolderChosen(cb: (kind: string, path: string) => void): () => void }
    }
    const vault = window.app.vault as unknown as {
      on(name: string, cb: (file: { path: string }) => void): void
    }
    const start = performance.now()
    const ticks = window.twoTabTicks = [] as Tick[]
    window.twoTabDone = false
    const tick = (event: string, fields: Partial<Tick> = {}) => {
      const now = performance.now()
      ticks.push({ event, unixMs: Date.now(), ms: Math.round((now - start) * 10) / 10, ...fields })
      return now
    }
    for (const event of ["create", "modify"]) {
      vault.on(event, f => {
        if (f.path === file) tick(event, { location: "Log" })
        if (f.path === "Before/" + file) tick(event, { location: "Before" })
        if (f.path === file.replace("/Log/", "/Logs/")) tick(event, { location: "Logs" })
      })
    }
    const press = (tab: number) => {
      // Re-query: choosing a folder can replace both composers.
      const panel = document.querySelector('[data-probe-tab="' + tab + '"] .taskchute-day-comments-window')
      const button = panel?.querySelector<HTMLButtonElement>(".taskchute-comment-composer__add")
      const text = panel?.querySelector("textarea")?.value
      if (!button || button.disabled || !button.getClientRects().length) return tick("unavailable", { tab, text })
      const time = tick("add", { tab, text })
      button.click()
      return time
    }
    let armed = true
    const begin = () => {
      if (!armed) return
      armed = false
      tick(trigger)
      window.setTimeout(() => {
        const at = press(first)
        const second = () => {
          press(3 - first)
          window.twoTabDone = true
        }
        if (gap === 0) second()
        else window.setTimeout(second, Math.max(0, gap - (performance.now() - at)))
      }, 10)
    }
    if (trigger === "chooser") {
      plugin.pathManager.onFolderChosen((kind, path) => {
        if (kind === "log" && path === "TaskChute/Log") begin()
      })
    } else if (trigger === "settings") {
      // The development build has no conflict chooser. Observe completion
      // of the real settings save without replacing or delaying its promise.
      const save = plugin.saveSettings.bind(plugin)
      plugin.saveSettings = () => {
        const result = save()
        if (plugin.settings.locationMode === "vaultRoot") {
          void result.then(begin, () => tick("settings failed"))
        }
        return result
      }
    } else begin()
  }, { id: PLUGIN_ID, trigger, first, gap, file })
}
