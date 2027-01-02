/**
 * Whether an agent may be given what was written under a chosen permission:
 * only when it may do no more by itself than was chosen.
 */

import { getAcpAgent } from '../acp/acpAgents'
import type { AiExecModeId } from '../config/AiTaskArgsCodec'
import type { AiTaskHost } from '../types'
import { agentText } from './chatWording'

/** Cursor and Antigravity ask the person whatever mode they are in. Only what they work on differs. */
const ALWAYS_ASKS = [['plan', 'ask'], ['agent', 'default', 'manual'], ['auto']]

/** Narrowest first. Those side by side allow different things, so neither stands in for the other. */
const WIDTHS: Readonly<Record<AiTaskHost, readonly (readonly string[])[]>> = {
  claude: [['plan'], ['default'], ['acceptEdits', 'auto'], ['bypassPermissions']],
  codex: [['read-only'], ['workspace-write'], ['agent'], ['agent-full-access']],
  cursor: ALWAYS_ASKS,
  antigravity: ALWAYS_ASKS,
}

/** What an agent is in that says nothing: one that always asks still does, of another nobody knows. */
export function actualMode(host: AiTaskHost, actual: string | undefined): string {
  return actual ?? (getAcpAgent(host).modes ? '' : 'manual')
}

/** False as well when the two cannot be compared. */
export function isWithin(host: AiTaskHost, chosen: string, actual: string | undefined): boolean {
  const now = actualMode(host, actual)
  if (now === chosen) return true
  const width = (mode: string): number => WIDTHS[host].findIndex((modes) => modes.includes(mode))
  return width(now) >= 0 && width(now) < width(chosen)
}

const NAMES: Readonly<Record<AiExecModeId, string>> = { manual: 'Manual', auto: 'Auto', 'skip-permissions': 'Bypass permissions' }

/** What a permission is called that the agent does not list. */
export function unlistedModeName(host: AiTaskHost, mode: string | undefined): string {
  const now = actualMode(host, mode)
  const { modes } = getAcpAgent(host)
  const known = (Object.keys(NAMES) as AiExecModeId[]).find((id) => (modes ? modes[id] : id) === now)
  return agentText(known ? NAMES[known] : now)
}
