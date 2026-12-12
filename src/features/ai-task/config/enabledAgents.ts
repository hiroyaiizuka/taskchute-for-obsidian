/**
 * AI Task - enabled agents & default AI resolution
 *
 * Single source of truth for which AI agents are enabled in Pro settings and
 * which agent acts as the default AI.
 *
 * Invariants:
 * - Unset `aiTaskEnabledHosts` (existing users' data.json) means all hosts are
 *   enabled, preserving 100% backward compatibility.
 * - At least one host is always enabled: invalid/empty stored arrays safely
 *   fall back to all hosts in canonical `AI_TASK_HOSTS` order.
 * - `resolveDefaultAiHost` returns `aiTaskDefaultHost` if valid and enabled,
 *   otherwise the first enabled host.
 */

import type { TaskChuteSettings } from '@/types'
import { getAiAgent, type AiAgentDefinition } from '../agents'
import { AI_TASK_HOSTS, type AiTaskHost } from '../types'

export type EnabledAiSettingsLike = {
  aiTaskEnabledHosts?: unknown
  aiTaskDefaultHost?: unknown
}

function matchHost(value: unknown): AiTaskHost | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toLowerCase()
  return AI_TASK_HOSTS.find((host) => host === normalized)
}

/**
 * Enabled AI hosts in canonical `AI_TASK_HOSTS` order. Never empty.
 * When `aiTaskEnabledHosts` is omitted, every host is enabled.
 */
export function getEnabledAiHosts(
  settings?: Pick<EnabledAiSettingsLike, 'aiTaskEnabledHosts'> | null,
): AiTaskHost[] {
  const raw = settings?.aiTaskEnabledHosts
  if (!Array.isArray(raw)) {
    return [...AI_TASK_HOSTS]
  }
  const enabled = new Set<AiTaskHost>()
  for (const entry of raw) {
    const matched = matchHost(entry)
    if (matched) enabled.add(matched)
  }
  if (enabled.size === 0) {
    return [...AI_TASK_HOSTS]
  }
  return AI_TASK_HOSTS.filter((host) => enabled.has(host))
}

/** Enabled AI agent definitions in canonical `AI_TASK_HOSTS` order. */
export function listEnabledAiAgents(
  settings?: Pick<EnabledAiSettingsLike, 'aiTaskEnabledHosts'> | null,
): AiAgentDefinition[] {
  return getEnabledAiHosts(settings).map((host) => getAiAgent(host))
}

/**
 * Agents offered in the create/edit task modal: all enabled agents, plus
 * `preservedHost` when editing an existing AI task whose host is currently
 * disabled, so existing notes remain editable without silently rewriting host.
 */
export function listModalAiAgents(
  settings?: Pick<EnabledAiSettingsLike, 'aiTaskEnabledHosts'> | null,
  preservedHost?: AiTaskHost,
): AiAgentDefinition[] {
  const enabled = new Set<AiTaskHost>(getEnabledAiHosts(settings))
  if (preservedHost !== undefined) {
    enabled.add(preservedHost)
  }
  return AI_TASK_HOSTS.filter((host) => enabled.has(host)).map((host) => getAiAgent(host))
}

/**
 * The effective default AI host: `aiTaskDefaultHost` when it is a valid,
 * currently enabled host; otherwise the first enabled host.
 */
export function resolveDefaultAiHost(
  settings?: Pick<TaskChuteSettings, 'aiTaskDefaultHost' | 'aiTaskEnabledHosts'> | EnabledAiSettingsLike | null,
): AiTaskHost {
  const enabled = getEnabledAiHosts(settings)
  const preferred = matchHost(settings?.aiTaskDefaultHost)
  if (preferred && enabled.includes(preferred)) {
    return preferred
  }
  return enabled[0]
}

export type ToggleAiHostResult =
  | {
      ok: true
      enabledHosts: AiTaskHost[]
      defaultHost: AiTaskHost
      defaultChanged: boolean
    }
  | {
      ok: false
      reason: 'last-enabled'
    }

/**
 * Toggle one agent on or off while preserving both invariants:
 * - At least one agent stays enabled.
 * - If the current default AI is disabled, default AI falls back to the first
 *   remaining enabled agent.
 */
export function toggleEnabledAiHost(
  settings: EnabledAiSettingsLike | null | undefined,
  host: AiTaskHost,
): ToggleAiHostResult {
  const currentEnabled = getEnabledAiHosts(settings)
  const currentlyOn = currentEnabled.includes(host)
  if (currentlyOn && currentEnabled.length <= 1) {
    return { ok: false, reason: 'last-enabled' }
  }
  const nextSet = new Set<AiTaskHost>(currentEnabled)
  if (currentlyOn) nextSet.delete(host)
  else nextSet.add(host)

  const enabledHosts = AI_TASK_HOSTS.filter((candidate) => nextSet.has(candidate))
  const currentDefault = resolveDefaultAiHost(settings)
  const nextDefault = enabledHosts.includes(currentDefault)
    ? currentDefault
    : enabledHosts[0]

  return {
    ok: true,
    enabledHosts,
    defaultHost: nextDefault,
    defaultChanged: nextDefault !== currentDefault,
  }
}
