import { getEnabledAiHosts, resolveDefaultAiHost, type EnabledAiSettingsLike } from '../config/enabledAgents'
import type { AiTaskHost } from '../types'
import { getAcpAgent } from './acpAgents'

/** The AIs that are on and can be kept from changing anything. */
export function replyOnlyHosts(settings: EnabledAiSettingsLike): AiTaskHost[] {
  return getEnabledAiHosts(settings).filter((host) => getAcpAgent(host).replyOnly !== undefined)
}

/** The AI for what may change nothing: the default one if it can be held to that, else another that is on, else null. */
export function replyOnlyHost(settings: EnabledAiSettingsLike): AiTaskHost | null {
  const hosts = replyOnlyHosts(settings)
  const wanted = resolveDefaultAiHost(settings)
  return hosts.includes(wanted) ? wanted : (hosts[0] ?? null)
}
