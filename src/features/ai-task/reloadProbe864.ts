import { retireLegacyRetainedAiTaskManager } from './services/AiTaskRuntimeLease'

/**
 * For the comparison of LEV-864 only, never to be merged. What comes between
 * the end of the start and the wait for Obsidian's settings saves:
 *
 * - now: nothing, as in the fix
 * - wait: three seconds
 * - let-go: the old runtime is let go of, and its processes are gone
 * - let-go-wait: the same, and then three seconds
 *
 * The saves stay last, so the reload still follows them at once (LEV-542).
 */
const WAIT_MS = 3_000
const GONE_LIMIT_MS = 5_000
const LOOK_EVERY_MS = 50

type Process = { getActiveResourcesInfo?(): string[] }

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

/** What Node.js still has open in this window, by kind: ProcessWrap is a child process, PipeWrap a pipe to one. */
function resources(): Record<string, number> {
  const node = (window as unknown as { process?: Process }).process
  if (!node?.getActiveResourcesInfo) return { unavailable: 1 }
  const count: Record<string, number> = {}
  for (const kind of node.getActiveResourcesInfo()) count[kind] = (count[kind] ?? 0) + 1
  return count
}

/** Until no child process is left and the pipes stay as they are. False when that did not come in time. */
async function processesGone(): Promise<boolean> {
  let pipes: number | undefined
  for (const until = window.performance.now() + GONE_LIMIT_MS; window.performance.now() < until; await sleep(LOOK_EVERY_MS)) {
    const { unavailable, ProcessWrap = 0, PipeWrap = 0 } = resources()
    if (unavailable) return false
    if (ProcessWrap === 0 && PipeWrap === pipes) return true
    pipes = PipeWrap
  }
  return false
}

export interface ReloadProbe {
  letGo: boolean
  /** To be called when the reload has just been asked for. */
  report(): void
}

export async function probeBeforeSaves(app: object): Promise<ReloadProbe> {
  const way = (window as { __tcReloadWay?: string }).__tcReloadWay ?? 'now'
  const begun = window.performance.now()
  const atStart = resources()
  const letGo = way.startsWith('let-go')
  let gone: boolean | undefined
  if (letGo) {
    retireLegacyRetainedAiTaskManager(app)
    gone = await processesGone()
  }
  if (way.endsWith('wait')) await sleep(WAIT_MS)
  const waited = Math.round(window.performance.now() - begun)
  return {
    letGo,
    report: () => {
      const ms = Math.round(window.performance.now() - begun)
      console.debug(`[probe864] ${JSON.stringify({ way, gone, waited, ms, atStart, atReload: resources() })}`)
    },
  }
}
