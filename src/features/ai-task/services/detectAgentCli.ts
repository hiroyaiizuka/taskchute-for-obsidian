/**
 * AI Task - lightweight CLI availability detector for Pro settings
 *
 * Uses BinaryLocator + NodeProcessGateway to check whether each agent's CLI
 * can be located (either via manual path override or cross-platform
 * auto-detection). Safe to call even while `aiTaskEnabled` is false.
 */

import { Platform } from 'obsidian'
import type { AiTaskHost } from '../types'
import { BinaryLocator, type AiBinaryPathOverrides } from './BinaryLocator'
import { NodeProcessGateway } from './NodeProcessGateway'

export interface AgentCliDetector {
  detect(host: AiTaskHost, options?: { forceRefresh?: boolean }): Promise<boolean>
  invalidate(host?: AiTaskHost): void
}

export function createAgentCliDetector(
  getOverrides: () => AiBinaryPathOverrides,
): AgentCliDetector {
  let locator: BinaryLocator | null = null

  const getLocator = (): BinaryLocator | null => {
    if (!Platform.isDesktop) return null
    if (!locator) {
      locator = new BinaryLocator(new NodeProcessGateway(), getOverrides)
    }
    return locator
  }

  return {
    async detect(host, options): Promise<boolean> {
      const instance = getLocator()
      if (!instance) return false
      try {
        await instance.resolve(host, options)
        return true
      } catch {
        return false
      }
    },
    invalidate(): void {
      // A fresh locator: invalidateCache() would leave a forced lookup that is
      // already running (with the old path) to answer the next detect().
      locator = null
    },
  }
}
