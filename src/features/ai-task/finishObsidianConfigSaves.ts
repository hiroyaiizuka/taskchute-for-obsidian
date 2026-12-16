import type { App, Debouncer } from 'obsidian'
import { sleepWithStableTimer } from '@/utils/stableTimer'
import { restartLegacyReleaseTimer } from './services/AiTaskRuntimeLease'

/** Within the 10 s after which the old runtime ends its AI runs (AI_TASK_RUNTIME_HANDOFF_GRACE_MS). */
const CONFIG_SAVE_WAIT_LIMIT_MS = 8_000
/** From here on no save begins. One still booked is dropped: its change is lost, but its file stays whole. */
const CONFIG_SAVE_START_LIMIT_MS = 3_000
/** Less than the 500 ms Obsidian holds back a save of core plugins, the shortest of its three delays. */
const QUICK_ROUND_MS = 400

/** Not in Obsidian's public API. */
type ConfigStore = { requestSaveConfig?: Debouncer<[], Promise<void>>; enabledPlugins: Set<string> }

/**
 * A window reload during a settings save leaves that file empty, and the next
 * window then saves a plugin list of `[]` (LEV-542). So run the saves Obsidian
 * has booked, and wait for those under way. Reload right after this, without
 * another wait: a save booked from now on takes at least 500 ms to begin.
 */
export async function finishObsidianConfigSaves(app: App, pluginId: string, isCurrent: () => boolean): Promise<void> {
  // Little of it may be left, and it would end the running AI.
  restartLegacyReleaseTimer(app)
  let waiting = true
  const limit = sleepWithStableTimer(CONFIG_SAVE_WAIT_LIMIT_MS).then(() => Promise.reject(new Error('Timed out')))
  await Promise.race([runAndReadBack(app, pluginId, () => waiting && isCurrent()), limit]).catch((error) => {
    console.warn('[TaskChute] The reload may cut an Obsidian settings save short', error)
  })
  waiting = false
}

async function runAndReadBack(app: App, pluginId: string, waiting: () => boolean): Promise<void> {
  const { plugins, internalPlugins, vault } = app as unknown as Record<string, ConfigStore>
  const saves = [plugins, internalPlugins, vault].flatMap((store) => store.requestSaveConfig ?? [])
    .filter((save) => typeof save.run === 'function' && typeof save.cancel === 'function')
  if (saves.length < 3) throw new Error('No requestSaveConfig')
  let failure: Error | undefined
  const keep = (error: Error): void => { failure ??= error }
  let broken = false
  const stop = window.performance.now() + CONFIG_SAVE_START_LIMIT_MS
  // Obsidian's own timer would start a booked save during a longer round.
  void sleepWithStableTimer(CONFIG_SAVE_START_LIMIT_MS).then(async () => {
    for (; waiting(); await sleepWithStableTimer(QUICK_ROUND_MS)) saves.forEach((save) => save.cancel())
  }).catch(keep)
  for (let quick = false; waiting();) {
    const begun = window.performance.now()
    const late = broken || begun >= stop
    if (late) saves.forEach((save) => save.cancel())
    // Obsidian lists a plugin being switched on only after its onload. Saved now, the list would keep it off.
    if (!plugins.enabledPlugins.has(pluginId)) saves[0].cancel()
    const started = late ? [] : saves.flatMap((save) => {
      try {
        return save.run()?.catch(keep) ?? []
      } catch (error) {
        keep(error as Error)
        // It may have begun all the same: read back once more, and start no other.
        broken = true
        return [Promise.resolve()]
      }
    })
    // A save booked during a longer round may have begun by itself, behind the last read.
    if (quick && started.length === 0) break
    await Promise.all(started)
    await readBack(app).catch(keep)
    quick = begun >= stop || window.performance.now() - begun < QUICK_ROUND_MS
  }
  if (failure) throw failure
}

/** Obsidian runs one file operation at a time, so these reads also wait for a save already under way. */
async function readBack(app: App): Promise<void> {
  for (const name of ['app', 'appearance', 'core-plugins', 'community-plugins']) {
    const path = `${app.vault.configDir}/${name}.json`
    // Obsidian swallows a failed write. The file it left broken shows here.
    if (await app.vault.adapter.exists(path)) JSON.parse(await app.vault.adapter.read(path))
  }
}
