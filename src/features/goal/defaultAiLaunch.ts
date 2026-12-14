import { getAiAgent } from '@/features/ai-task/agents'
import { DEFAULT_AI_EXEC_MODE } from '@/features/ai-task/config/AiTaskArgsCodec'
import { resolveDefaultAiHost } from '@/features/ai-task/config/enabledAgents'
import type { AiTaskHost } from '@/features/ai-task/types'

/**
 * The AI the goal tree starts, the same way a new AI task does: the default
 * AI from the settings (honoring enabled agents), in the execution mode a new
 * AI task gets (auto; for Claude Code `--permission-mode auto`), so it does
 * not stop on every step. Used by goal and project sessions and when a human
 * task becomes an AI task.
 */
export function defaultAiLaunch(settings: {
  aiTaskDefaultHost?: unknown
  aiTaskEnabledHosts?: unknown
}): {
  host: AiTaskHost
  args: string[]
} {
  const host = resolveDefaultAiHost(settings)
  return { host, args: [...getAiAgent(host).execModes[DEFAULT_AI_EXEC_MODE]] }
}
