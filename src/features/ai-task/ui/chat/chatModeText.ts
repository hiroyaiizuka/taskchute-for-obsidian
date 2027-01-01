import { t, type ScopedKey, type Variables } from '@/i18n'
import { defaultChatSessionArgs, getAcpAgent } from '@/features/ai-task/acp/acpAgents'
import { chatLaunchSettings, type ChatChoice } from '@/features/ai-task/chat/chatLaunchSettings'
import { agentText } from '@/features/ai-task/chat/chatWording'
import type { AiTaskHost } from '@/features/ai-task/types'

export function modeText(key: ScopedKey<'aiChat.permissions'>, fallback: string, vars?: Variables): string {
  return t(`aiChat.permissions.${key}`, fallback, vars)
}

/** What the agents call the modes a new chat starts in. */
const STARTING_MODES: Readonly<Record<string, string>> = { auto: 'Auto', agent: 'Auto review' }

/** The permission a new chat will ask its agent for; undefined for an agent that tells its own only once connected. */
export function startingMode(host: AiTaskHost): ChatChoice | undefined {
  const { mode } = chatLaunchSettings(host, defaultChatSessionArgs(host))
  const name = mode && STARTING_MODES[mode]
  return mode && name ? { value: mode, name: agentText(name) } : undefined
}

function fallbackDescription(host: AiTaskHost, value: string): string {
  if (host === 'claude') {
    switch (value) {
      case 'auto': return modeText('auto', 'Claude decides when to allow actions.')
      case 'default': return modeText('manual', 'Ask before making changes.')
      case 'acceptEdits': return modeText('edits', 'Allow file edits automatically.')
      case 'plan': return modeText('plan', 'Plan before making changes.')
    }
  }
  if (host === 'codex') {
    switch (value) {
      case 'read-only': return modeText('readOnly', 'Ask before editing files or accessing the internet.')
      case 'workspace-write': return modeText('workspace', 'Edit workspace files. Ask before writing elsewhere or going online.')
      case 'agent': return modeText('review', 'Ask only about actions that may be unsafe.')
    }
  }
  return modeText('noDescription', 'The AI provided no description.')
}

export function modeChoice(host: AiTaskHost, choice: ChatChoice) {
  const full = choice.value === getAcpAgent(host).modes?.['skip-permissions']
  const description = choice.description?.trim()
  const warning = full ? modeText('full', 'Allow all actions without asking.') : ''
  return {
    value: choice.value,
    name: agentText(choice.name),
    full,
    description: description ? agentText(description) : warning || fallbackDescription(host, choice.value),
    warning: description && full ? modeText('noPrompt', 'Proceeds without asking.') : '',
  }
}
