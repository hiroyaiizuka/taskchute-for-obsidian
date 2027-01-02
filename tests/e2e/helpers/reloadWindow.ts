import type { Page } from "@playwright/test"
import { PLUGIN_ID } from "../obsidian/paths"

/** How long the saves may take. Nothing is tried again after it. */
const SAVE_LIMIT_MS = 10_000
const SETTINGS = ["app", "appearance", "core-plugins", "community-plugins"]

interface SettingsStore {
  requestSaveConfig: { run(): Promise<void> | undefined; cancel(): unknown }
}
/** What even a window that is still starting must have. */
export interface SettingsVault {
  configDir: string
  adapter: { exists(file: string): Promise<boolean>; read(file: string): Promise<string> }
}
type SettingsStores = Record<"internalPlugins" | "plugins", SettingsStore> & { vault: SettingsStore & SettingsVault }

/**
 * Obsidian saves its own settings by emptying a file and then writing it, half a second to a second after it starts
 * and after each change. A window that is left in between leaves the file empty, and the next one fails on it:
 * "Unexpected end of JSON input" (LEV-864).
 *
 * So what is planned is saved now, and a save under way is waited for: Obsidian takes one file operation at a time,
 * so a read ends after it. A window that is still starting knows only some of its plugins, and a list saved now would
 * leave the others off. There what is planned is called off instead, as a reload does anyway.
 */
async function endSettingsSaves(page: Page, { isStarting }: { isStarting: boolean }): Promise<void> {
  const ended = page.evaluate(
    async ([names, callOff]) => {
      const app = window.app as unknown as SettingsStores
      const { adapter, configDir } = app.vault
      let begun: number
      do {
        begun = performance.now()
        const stores = [app.internalPlugins, app.plugins, app.vault]
        if (callOff) stores.forEach((store: Partial<SettingsStore> | undefined) => store?.requestSaveConfig?.cancel())
        else await Promise.all(stores.map(async (store) => store.requestSaveConfig.run()))
        for (const name of names) {
          const file = `${configDir}/${name}.json`
          if (await adapter.exists(file)) await adapter.read(file)
        }
        // A save begins 500 ms after it was planned. One planned during a longer wait would begin about now, so look again.
      } while (performance.now() - begun > 250)
    },
    [SETTINGS, isStarting] as const,
  )

  let timer: NodeJS.Timeout | undefined
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Obsidian has not finished saving its settings after ${SAVE_LIMIT_MS} ms, so the window was not reloaded.`)),
      SAVE_LIMIT_MS,
    )
  })
  try {
    await Promise.race([ended, limit])
  } finally {
    clearTimeout(timer)
  }
}

/** Until the plugin is in Obsidian's own list, which is saved with the rest. */
async function waitForPluginInList(page: Page): Promise<void> {
  await page.waitForFunction((id) => (window.app.plugins as unknown as { enabledPlugins: Set<string> }).enabledPlugins.has(id), PLUGIN_ID)
}

/** Reloads the window, but never in the middle of a save of Obsidian's settings. The caller waits for the next one to be ready. */
export async function reloadWindow(page: Page): Promise<void> {
  await waitForPluginInList(page)
  await endSettingsSaves(page, { isStarting: false })
  await page.reload()
}

/** reloadWindow for a window that has its vault, but perhaps nothing more yet. */
export async function reloadStartingWindow(page: Page): Promise<void> {
  await endSettingsSaves(page, { isStarting: true })
  await page.reload()
}

/** Turns Obsidian's mobile layout on. That reloads the window, so it waits as reloadWindow does. */
export async function turnOnMobileLayout(page: Page): Promise<void> {
  await waitForPluginInList(page)
  await endSettingsSaves(page, { isStarting: false })
  await page.evaluate(() => (window.app as unknown as { emulateMobile(on: boolean): void }).emulateMobile(true))
}
