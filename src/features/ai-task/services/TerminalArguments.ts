import { getAiAgent } from '../agents'
import type { AiTaskHost } from '../types'

/**
 * Build the positional argv shared by the interactive terminal dispatcher
 * and the add-task modal's command preview.
 *
 * Most hosts take `['--', prompt]` so a dash-leading prompt can never be
 * interpreted as a CLI flag. Hosts whose CLI uses a flag for interactive
 * initial prompts (e.g. Antigravity's `-i <prompt>`) declare
 * `interactivePromptArgs` on their definition. Empty prompts intentionally
 * open the host's plain REPL without adding any prompt flag or separator.
 */
export function buildTerminalArgs(
  extraArgs: readonly string[] | undefined,
  prompt: string,
  host?: AiTaskHost,
): string[] {
  const args = [...(extraArgs ?? [])]
  if (prompt.length > 0) {
    const formatPrompt = host ? getAiAgent(host).interactivePromptArgs : undefined
    args.push(...(formatPrompt ? formatPrompt(prompt) : ['--', prompt]))
  }
  return args
}
