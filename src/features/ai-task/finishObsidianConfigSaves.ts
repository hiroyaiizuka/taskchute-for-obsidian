import { Notice, type App, type Debouncer } from 'obsidian'
import { initializeLocaleManager, t } from '@/i18n'
import { stableTimeoutSource } from '@/utils/stableTimer'
import { AI_TASK_RUNTIME_HANDOFF_GRACE_MS, restartLegacyReleaseTimer } from './services/AiTaskRuntimeLease'

const CONFIG_SAVE_WAIT_LIMIT_MS = 60_000
const SLOW_SAVE_MS = 8_000
/** From here on no save begins. One still booked is dropped: its change is lost, but its file stays whole. */
const CONFIG_SAVE_START_LIMIT_MS = 3_000
/** Less than the 500 ms Obsidian holds back a save of core plugins, the shortest of its three delays. */
const QUICK_ROUND_MS = 400

const PROCESS_WAIT_LIMIT_MS = 3_000
const PROCESS_LOOK_MS = 50

/** Not in Obsidian's public API. */
type ConfigStore = { requestSaveConfig?: Debouncer<[], Promise<void>>; enabledPlugins: Set<string> }

/**
 * Told to reload while a plugin is starting, the window crashes now and then
 * (LEV-864). Call this from onload without awaiting it: it ends once that
 * onload is over and the layout is there, or the wait is called off.
 */
export async function waitUntilStarted(app: App, signal: AbortSignal): Promise<void> {
  let renew: number | undefined
  const extendGrace = () => {
    restartLegacyReleaseTimer(app)
    renew = stableTimeoutSource.setTimeout(extendGrace, AI_TASK_RUNTIME_HANDOFF_GRACE_MS / 2)
  }
  extendGrace()
  await new Promise<void>(resolve => {
    signal.addEventListener('abort', () => resolve(), { once: true })
    // With the layout there already, this calls back at once, inside the onload.
    app.workspace.onLayoutReady(() => stableTimeoutSource.setTimeout(resolve, 0))
  })
  if (renew !== undefined) stableTimeoutSource.clearTimeout(renew)
}

/**
 * Reloaded while the processes of an AI close, the window crashes too (LEV-864).
 * So wait until no child process is left and the pipes stay as they are. Whose
 * they are cannot be told: with one of another plugin this takes the full limit.
 */
export async function waitUntilProcessesClosed(signal: AbortSignal): Promise<void> {
  const node = (window as { process?: { getActiveResourcesInfo?(): string[] } }).process
  const deadline = window.performance.now() + PROCESS_WAIT_LIMIT_MS
  let pipesBefore: number | undefined
  while (!signal.aborted && window.performance.now() < deadline) {
    const open = node?.getActiveResourcesInfo?.()
    const pipes = open?.filter((kind) => kind === 'PipeWrap').length
    if (open && !open.includes('ProcessWrap') && pipes === pipesBefore) return
    pipesBefore = pipes
    await new Promise<void>((resolve) => stableTimeoutSource.setTimeout(resolve, PROCESS_LOOK_MS))
  }
}

/**
 * A window reload during a settings save leaves that file empty, and the next
 * window then saves a plugin list of `[]` (LEV-542). So run the saves Obsidian
 * has booked, and wait for those under way. Reload right after this, without
 * another wait: a save booked from now on takes at least 500 ms to begin.
 */
export async function finishObsidianConfigSaves(app: App, pluginId: string, wait: AbortController): Promise<boolean> {
  const { signal } = wait
  const deadline = window.performance.now() + CONFIG_SAVE_WAIT_LIMIT_MS
  const waiting = () => !signal.aborted && window.performance.now() < deadline
  // Little of it may be left, and it would end the running AI.
  restartLegacyReleaseTimer(app)
  let notice: Notice | undefined
  const extendGrace = () => {
    if (!waiting()) return
    restartLegacyReleaseTimer(app)
    renew = stableTimeoutSource.setTimeout(extendGrace, AI_TASK_RUNTIME_HANDOFF_GRACE_MS / 2)
    if (notice) return
    initializeLocaleManager()
    notice = new Notice(t('notices.waitingForConfigSave', 'Updating TaskChute. Waiting for Obsidian to save settings…'), 0)
  }
  let renew = stableTimeoutSource.setTimeout(extendGrace, SLOW_SAVE_MS + 1)
  const timer = stableTimeoutSource.setTimeout(() => wait.abort(), CONFIG_SAVE_WAIT_LIMIT_MS)
  const cancelled = new Promise<void>(resolve => {
    signal.addEventListener('abort', () => resolve(), { once: true })
  })
  try {
    await Promise.race([runAndReadBack(app, pluginId, waiting, signal), cancelled])
    return waiting()
  } catch (error) {
    console.warn('[TaskChute] The reload may cut an Obsidian settings save short', error)
    return waiting()
  } finally {
    wait.abort()
    stableTimeoutSource.clearTimeout(timer)
    stableTimeoutSource.clearTimeout(renew)
    notice?.hide()
  }
}

async function runAndReadBack(app: App, pluginId: string, waiting: () => boolean, signal: AbortSignal): Promise<void> {
  const { plugins, internalPlugins, vault } = app as unknown as Record<string, ConfigStore>
  const saves = [plugins, internalPlugins, vault].flatMap((store) => store.requestSaveConfig ?? [])
    .filter((save) => typeof save.run === 'function' && typeof save.cancel === 'function')
  if (saves.length < 3) throw new Error('No requestSaveConfig')
  let failure: Error | undefined
  const keep = (error: Error): void => { failure ??= error }
  let broken = false
  const stop = window.performance.now() + CONFIG_SAVE_START_LIMIT_MS
  // Obsidian's own timer would start a booked save during a longer round.
  const cancelBooked = () => {
    if (!waiting()) return
    try {
      saves.forEach(save => save.cancel())
      timer = stableTimeoutSource.setTimeout(cancelBooked, QUICK_ROUND_MS)
    } catch (error) {
      keep(error as Error)
    }
  }
  let timer = stableTimeoutSource.setTimeout(cancelBooked, CONFIG_SAVE_START_LIMIT_MS)
  signal.addEventListener('abort', () => stableTimeoutSource.clearTimeout(timer), { once: true })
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
    if (!waiting()) return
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
