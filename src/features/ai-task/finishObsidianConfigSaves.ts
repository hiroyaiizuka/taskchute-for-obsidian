import type { App, Debouncer } from 'obsidian'
import { sleepWithStableTimer } from '@/utils/stableTimer'

/** Well within the 10 s after which the old runtime ends its AI runs (AI_TASK_RUNTIME_HANDOFF_GRACE_MS). */
export const CONFIG_SAVE_WAIT_LIMIT_MS = 3_000

/** Not in Obsidian's public API. */
type ConfigStore = { requestSaveConfig?: Debouncer<[], Promise<void>>; enabledPlugins: Set<string> }

/**
 * A window reload during a settings save leaves that file empty, and the next
 * window then saves a plugin list of `[]` (LEV-542). So run the saves Obsidian
 * has booked, and wait for those under way.
 */
export async function finishObsidianConfigSaves(app: App, pluginId: string): Promise<void> {
  const limit = sleepWithStableTimer(CONFIG_SAVE_WAIT_LIMIT_MS).then(() => Promise.reject(new Error('Timed out')))
  await Promise.race([runAndReadBack(app, pluginId), limit]).catch((error) => {
    console.warn('[TaskChute] The reload may cut an Obsidian settings save short', error)
  })
}

async function runAndReadBack(app: App, pluginId: string): Promise<void> {
  const { plugins, internalPlugins, vault } = app as unknown as Record<string, ConfigStore>
  const saves = [plugins, internalPlugins, vault].flatMap((store) => store.requestSaveConfig ?? [])
  if (saves.length < 3) throw new Error('No requestSaveConfig')
  // Obsidian lists a plugin being switched on only after its onload. Saved now, the list would keep it off.
  if (!plugins.enabledPlugins.has(pluginId)) saves[0].cancel()
  await Promise.all(saves.map(async (save) => save.run()))
  // Obsidian runs one file operation at a time, so these reads also wait for a save already under way.
  for (const name of ['app', 'appearance', 'core-plugins', 'community-plugins']) {
    const path = `${app.vault.configDir}/${name}.json`
    // Obsidian swallows a failed write. The file it left broken shows here.
    if (await app.vault.adapter.exists(path)) JSON.parse(await app.vault.adapter.read(path))
  }
}
