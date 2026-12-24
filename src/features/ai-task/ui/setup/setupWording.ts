import { t } from '@/i18n'
import { getAiAgent } from '@/features/ai-task/agents'
import { MIN_NODE_VERSION, getAcpAgent } from '@/features/ai-task/acp/acpAgents'
import type { AcpSetupItem, AcpSetupItemId } from '@/features/ai-task/acp/acpSetup'
import type { AiTaskHost } from '@/features/ai-task/types'
import { chatAgentName } from '@/features/ai-task/chat/chatWording'

export function setupItemName(host: AiTaskHost, id: AcpSetupItemId): string {
  switch (id) {
    case 'node':
      return t('aiSetup.item.node', 'Node.js {version} or newer', { version: MIN_NODE_VERSION.split('.')[0] })
    case 'cli': {
      const { label } = getAiAgent(host)
      return t(`taskChuteView.${label.key}`, label.fallback)
    }
    case 'adapter':
      return t('aiSetup.item.adapter', 'ACP adapter')
    case 'start':
      return t('aiSetup.item.start', 'Start')
    case 'signIn':
      return t('aiSetup.item.signIn', 'Sign-in')
  }
}

/** The name in a list of what is needed: the adapter with its program, to be told apart. */
export function setupItemLabel(host: AiTaskHost, id: AcpSetupItemId): string {
  const name = setupItemName(host, id)
  const { adapter } = getAcpAgent(host)
  return id === 'adapter' && adapter
    ? t('aiSetup.item.adapterProgram', '{name} ({program})', { name, program: adapter })
    : name
}

/** The first thing in the way, in one line; what the setup window explains. */
export function setupProblem(host: AiTaskHost, items: readonly AcpSetupItem[]): string {
  const item = items.find(({ state }) => ['missing', 'outdated', 'failed', 'signedOut'].includes(state.kind))
  if (!item) return ''
  const name = item.id === 'start' ? chatAgentName(host) : setupItemName(host, item.id)
  switch (item.state.kind) {
    case 'missing':
      return t('aiChat.notReady.missing', '{name} was not found on this computer.', { name })
    case 'outdated':
      return t('aiChat.notReady.outdated', '{name} is too old.', { name })
    case 'signedOut':
      return t('aiChat.notReady.signedOut', 'You are not signed in.')
    default:
      return t('aiChat.notReady.failed', '{name} does not work.', { name })
  }
}
