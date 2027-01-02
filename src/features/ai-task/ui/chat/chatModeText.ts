import { t, type ScopedKey, type Variables } from '@/i18n'
import { defaultChatSessionArgs, getAcpAgent } from '@/features/ai-task/acp/acpAgents'
import { chatLaunchSettings, choicesOf, type ChatChoice } from '@/features/ai-task/chat/chatLaunchSettings'
import { agentText, modeWithoutRecord } from '@/features/ai-task/chat/chatWording'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import type { AiTaskHost } from '@/features/ai-task/types'

export function modeText(key: ScopedKey<'aiChat.permissions'>, fallback: string, vars?: Variables): string {
  return t(`aiChat.permissions.${key}`, fallback, vars)
}

/** What the agents call the modes a new chat starts in. */
const STARTING_MODES: Readonly<Record<string, string>> = { auto: 'Auto', agent: 'Auto review' }

/** What the last new chat of an AI and a model really started in, while Obsidian is open. */
const startedModes = new WeakMap<object, Map<string, ChatChoice>>()
const followers = new WeakMap<object, Set<() => void>>()

/** Calls `redraw` when another new chat starts in a permission that was not known. */
export function onStartedMode(app: object, redraw: () => void): () => void {
  const all = followers.get(app) ?? new Set()
  followers.set(app, all.add(redraw))
  return () => void all.delete(redraw)
}

/** The permission a new chat will start in. */
export function startingMode(app: object | undefined, { host, pendingSettings, promisedMode }: ChatConversation): ChatChoice | undefined {
  if (promisedMode?.isPicked) return promisedMode
  if (!getAcpAgent(host).modes) return modeWithoutRecord(host, false)
  const known = app && startedModes.get(app)?.get(`${host} ${pendingSettings?.model ?? ''}`)
  if (known) return known
  const { mode } = chatLaunchSettings(host, defaultChatSessionArgs(host))
  const name = mode && STARTING_MODES[mode]
  return mode && name ? { value: mode, name: agentText(name) } : undefined
}

/** A permission as the picker shows it once connected. */
function modeLabel(chat: ChatConversation, { name }: ChatChoice): string {
  const isOnly = chat.options.some((option) => option.category === 'mode' && choicesOf(option).length === 1)
  return isOnly ? modeText('fixed', '{name} (fixed)', { name: agentText(name) }) : agentText(name)
}

/** Holds what was written in `asked` for the permission it showed, never one looked up anew, and learns the one its agent starts `chat` in. */
export function promiseMode(app: object, asked: ChatConversation, chat: ChatConversation): void {
  const { host } = chat
  let model = asked.pendingSettings?.model
  const promised = asked.promisedMode
  if (!promised) return
  // It is for this chat alone, and says nothing of another new one.
  if (promised.isPicked) return chat.pickMode(promised)
  chat.promisedMode = promised
  // What a past chat goes on in says nothing of a new one.
  if (asked.sessionId) return
  const learn = () => {
    const { phase: { kind }, pendingSettings: picked, modeNow } = chat
    if (picked?.modelSource === 'explicit') model = picked.model
    const isOpen = kind === 'idle' || kind === 'working'
    // Cleared by the person's own choice, which is for this chat alone.
    const isKept = chat.promisedMode === promised
    if (isKept && !isOpen && kind !== 'ended') return
    off()
    // Full access is never shown before the person chose it.
    if (!isKept || !isOpen || (modeNow && modeNow.value === getAcpAgent(host).modes?.['skip-permissions'])) return
    const started = startedModes.get(app) ?? new Map<string, ChatChoice>()
    // One that did not say is shown as unknown, and still held should it say another time.
    startedModes.set(app, started.set(`${host} ${model ?? ''}`, modeNow
      ? { value: modeNow.value, name: modeLabel(chat, modeNow) } : { value: '', name: modeText('unknown', 'Permissions: Unknown') }))
    followers.get(app)?.forEach(redraw => redraw())
  }
  const off = chat.onChange(learn)
  learn()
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
