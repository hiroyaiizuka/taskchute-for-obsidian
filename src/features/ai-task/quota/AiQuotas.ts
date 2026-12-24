import type { App } from 'obsidian'
import type { QuotaStatusResponse } from '@agentclientprotocol/sdk/unstable'
import type { AiTaskHost } from '../types'
import { readQuota, type AiQuota } from './aiQuota'

/** What is left of each AI's plan, as its agent said last since Obsidian was opened. */
export class AiQuotas {
  private readonly quotas = new Map<AiTaskHost, AiQuota>()
  private readonly listeners = new Set<() => void>()

  get(host: AiTaskHost): AiQuota | undefined {
    return this.quotas.get(host)
  }

  set(host: AiTaskHost, status: QuotaStatusResponse): void {
    const quota = readQuota(host, status)
    if (JSON.stringify(quota) === JSON.stringify(this.quotas.get(host))) return
    this.quotas.set(host, quota)
    for (const listener of [...this.listeners]) listener()
  }

  /** Returns how to stop. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}

const ofApp = new WeakMap<App, AiQuotas>()

/** The one of this vault, for all who ask an AI and all who show what is left. */
export function getAiQuotas(app: App): AiQuotas {
  const known = ofApp.get(app)
  if (known) return known
  const quotas = new AiQuotas()
  ofApp.set(app, quotas)
  return quotas
}
