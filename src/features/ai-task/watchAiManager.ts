import type { AiRunRecord } from './types'

export interface WatchedManager {
  getRuns(): AiRunRecord[]
  onChange(listener: (...args: unknown[]) => void): () => void
}

interface WatchPlugin {
  aiTaskManager?: unknown
  registerInterval(id: number): number
  register(cb: () => void): void
}

/**
 * Calls `attach` with the AI task manager, and again whenever the plugin
 * makes a new one (AI tasks turned on or off, a license change). What
 * `attach` returns is called when that manager is let go.
 */
export function watchAiManager(plugin: WatchPlugin, attach: (manager: WatchedManager) => () => void): void {
  let current: unknown = undefined
  let detach: (() => void) | null = null
  const check = () => {
    const manager = plugin.aiTaskManager
    if (manager === current) return
    detach?.()
    detach = null
    current = manager
    const candidate = manager as Partial<WatchedManager> | undefined
    if (candidate && typeof candidate.onChange === 'function' && typeof candidate.getRuns === 'function') {
      detach = attach(candidate as WatchedManager)
    }
  }
  check()
  plugin.registerInterval(window.setInterval(check, 2000))
  plugin.register(() => {
    detach?.()
    detach = null
  })
}
