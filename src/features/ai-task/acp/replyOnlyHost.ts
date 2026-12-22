import { getEnabledAiHosts, resolveDefaultAiHost, type EnabledAiSettingsLike } from '../config/enabledAgents'
import type { AiTaskHost } from '../types'
import { getAcpAgent } from './acpAgents'

/** The AI for what may change nothing: the default one if it can be held to that, else another that is on, else null. */
export function replyOnlyHost(settings: EnabledAiSettingsLike): AiTaskHost | null {
  return [resolveDefaultAiHost(settings), ...getEnabledAiHosts(settings)].find((host) => getAcpAgent(host).replyOnly !== undefined) ?? null
}
