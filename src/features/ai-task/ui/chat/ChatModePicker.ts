import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'
import type { ChatConnectionState } from '@/features/ai-task/chat/ChatCommandStore'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { getAcpAgent, MANUAL_MODE_OPTION } from '@/features/ai-task/acp/acpAgents'
import { agentText, modesToStartIn } from '@/features/ai-task/chat/chatWording'
import { choicesOf, type ChatChoice } from '@/features/ai-task/chat/chatLaunchSettings'
import { pickerButton } from './chatPicker'
import { modeChoice, modeText, startingMode } from './chatModeText'
import { iconButton, textButton } from './chatDom'

export type ChatModeState = (
  | { kind: 'hidden' | 'disconnected' | 'failed' | 'connecting' | 'signIn' | 'current' | 'unconfirmed' | 'fixedFullAccess' }
  | { kind: 'unavailable'; explain: () => string }
  | { kind: 'pending'; value: string }
) & { previous?: boolean; connect?: () => void; next?: ChatChoice; taskMode?: ChatChoice }

export function modeState(chat: ChatConversation, connection: ChatConnectionState, app?: object): ChatModeState {
  const change = chat.permissionChange
  if (change?.kind === 'hidden') return change
  if ('reason' in connection) {
    return { kind: 'unavailable', explain: () => {
      const { reason } = connection
      if (reason === 'aiOff') return t('aiChat.chooseEnabledAgent', 'This AI is turned off. Choose an enabled AI.')
      if (reason === 'startsTask') return modeText('startsTask', "Permissions can't be checked before you send in this chat. Sending a message starts the task again.")
      return t('aiChat.cannotContinue', "This chat can't be continued. Start a new chat.")
    } }
  }
  if (connection.kind === 'connected') {
    if (chat.allowsEverything && !change && !chat.options.some(option => option.category === 'mode' && option !== MANUAL_MODE_OPTION)) {
      return { kind: 'fixedFullAccess' }
    }
    return change ?? { kind: 'current' }
  }
  const previous = chat.options.some(option => option.category === 'mode' && choicesOf(option).length > 1)
  const connect = 'connect' in connection ? connection.connect : undefined
  if (change) return { ...change, previous, connect }
  // Only a chat that never had an agent is opening without one. After a restart such a chat has ended, and a new one takes its place.
  // One that ends here keeps the permission its message was written under.
  const isNew = connection.kind === 'disconnected' &&
    (chat.phase.kind === 'opening' || (chat.phase.kind === 'ended' && !chat.sessionId && chat.isUntouched))
  // The chat of a task goes on with the settings of the task, which starts again.
  const isPast = connection.kind === 'disconnected' && !!chat.sessionId && chat.phase.kind === 'ended' && !connection.isOfTask
  const next = isNew ? startingMode(app, chat)
    : isPast ? chat.nextMode ?? { value: '', name: modeText('checking', 'Permissions: Checking…') } : undefined
  // What its chat goes on in is known where the person chose it there.
  const taskMode = connection.kind === 'disconnected' && chat.phase.kind === 'ended' ? connection.taskMode : undefined
  return { kind: connection.kind, previous, connect, next, taskMode }
}

type Choice = ReturnType<typeof modeChoice>

const title = () => modeText('title', 'Permissions for this chat')

function confirmFullAccess(list: HTMLElement, back: () => void, allow: () => void): void {
  list.empty()
  list.createDiv({ cls: 'ai-chat-mode__description', text: modeText('confirm', 'Allow all actions in this chat without asking?') })
  const actions = list.createDiv({ cls: 'ai-chat-mode__actions' })
  const cancel = textButton(actions, modeText('back', 'Back'), back)
  const confirm = textButton(actions, modeText('allowAll', 'Allow everything'), () => {
    if (list.contains(confirm)) allow()
  }, 'mod-warning')
  cancel.focus()
}

function drawChoices(list: HTMLElement, choices: Choice[], current: Choice | undefined, choose: (value: string) => void, confirm?: string) {
  const mark = () => {
    list.querySelectorAll<HTMLButtonElement>('.ai-chat-mode__row').forEach((row, index) => {
      const selected = choices[index] === current
      row.setAttribute('aria-pressed', String(selected))
      row.querySelector('[data-icon="check"]')?.remove()
      if (selected) createIconSpan(row, 'check')
    })
  }
  const show = (focus = current ?? choices[0]) => {
    list.empty()
    for (const choice of choices) {
      const row = textButton(list, '', () => {
        if (!list.contains(row)) return
        if (choice.full && choice !== current) {
          confirmFullAccess(list, () => show(choice), () => choose(choice.value))
        } else choose(choice.value)
      }, 'ai-chat-mode__row')
      const body = row.createSpan()
      body.createSpan({ text: choice.name, cls: choice.full ? 'is-danger' : '' })
      body.createSpan({ cls: 'ai-chat-mode__detail', text: choice.description })
      if (choice.warning) body.createSpan({ cls: 'ai-chat-mode__detail', text: choice.warning })
      if (choice === focus) row.focus()
    }
    mark()
  }
  const full = choices.find(choice => choice.full && choice.value === confirm)
  if (full) confirmFullAccess(list, () => show(full), () => choose(full.value))
  else show()
  return (value?: string) => {
    current = choices.find(choice => choice.value === value)
    mark()
  }
}

function triggerLabel(state: ChatModeState, choices: Choice[], current?: Choice): string {
  const known = state.next ?? state.taskMode
  if (known) return known.name
  if (state.kind === 'disconnected' || state.kind === 'unavailable') return modeText('disconnected', 'Permissions: Not connected')
  if (state.kind === 'failed') return modeText('failed', 'Permissions: Connection failed')
  if (state.kind === 'connecting') return modeText('connecting', 'Permissions: Connecting…')
  if (state.kind === 'signIn') return modeText('signIn', 'Permissions: Waiting for sign-in')
  if (state.kind === 'pending') {
    const pending = choices.find(choice => choice.value === state.value)
    return pending ? modeText('waitingFor', 'Pending: {name}', { name: pending.name }) : modeText('waiting', 'Permissions: Pending')
  }
  if (state.kind === 'unconfirmed') return modeText('unconfirmed', 'Permissions: Unconfirmed — select again')
  if (state.kind === 'fixedFullAccess') return modeText('fixed', '{name} (fixed)', { name: agentText('Bypass permissions') })
  if (!current) return modeText('unknown', 'Permissions: Unknown')
  return choices.length === 1 ? modeText('fixed', '{name} (fixed)', { name: current.name }) : current.name
}

export class ChatModePicker {
  private trigger?: HTMLButtonElement
  private popup?: HTMLElement
  private drawn = ''
  private chat?: ChatConversation
  private connect?: () => void
  private explain?: () => string
  private showChoices?: (confirm?: string) => void
  private refresh?: (value?: string) => void
  private choices = ''

  constructor(
    private readonly parent: HTMLElement,
    private readonly isCurrent: (chat?: ChatConversation) => boolean = () => true,
  ) {}

  confirmFullAccess(chat: ChatConversation, id: string, value: string): boolean {
    if (value !== getAcpAgent(chat.host).modes?.['skip-permissions'] ||
        !chat.options.some(option => option.id === id && option.category === 'mode')) return false
    const show = this.showChoices
    this.parent.win.queueMicrotask(() => {
      if (this.chat === chat && this.showChoices === show) show?.(value)
    })
    return true
  }

  update(chat: ChatConversation | undefined, state: ChatModeState): void {
    const { connect } = state
    const available = state.previous || state.kind === 'current' || state.kind === 'pending' || state.kind === 'unconfirmed'
    const option = available ? chat?.options.find(entry => entry.category === 'mode' && entry.type === 'select') : undefined
    const drawn = JSON.stringify([state, option])
    this.connect = connect
    this.explain = state.kind === 'unavailable' ? state.explain : undefined
    if (this.chat === chat && this.drawn === drawn) return
    const identity = JSON.stringify([option?.id, option && choicesOf(option)])
    const keep = this.chat === chat && identity === this.choices && this.refresh && !connect &&
      this.popup?.querySelector('.ai-chat-mode__row') && (state.kind === 'current' || state.kind === 'pending')
    const focused = this.trigger === this.parent.doc.activeElement || !keep && this.popup?.contains(this.parent.doc.activeElement)
    if (!keep) this.close()
    this.choices = identity
    this.chat = chat
    this.drawn = drawn
    this.parent.empty()
    this.trigger = undefined
    this.showChoices = undefined
    if (state.kind === 'hidden') return

    // Known before there is an agent to ask: what the chat can start in.
    const { next } = state
    const offered = next && chat ? next.value ? modesToStartIn(chat.host, next) : [] : option ? choicesOf(option) : []
    const choices = chat ? offered.map(choice => modeChoice(chat.host, choice)) : []
    const chosen = next ? next.value : state.kind === 'current' ? option?.currentValue : undefined
    const current = choices.find(choice => choice.value === chosen)
    // Its modes are not about asking: TaskChute answers what it asks in each of them.
    const allowsAll = !next && !!current && !!chat?.allowsEverything
    const named = triggerLabel(state, choices, current)
    const label = state.kind === 'current' && option && !choices.length
      ? modeText('empty', 'Permissions: No choices')
      : allowsAll ? `${agentText('Bypass permissions')} · ${named}` : named
    const enabled = !!connect || !!this.explain || (choices.length > 0 && !(current && choices.length === 1))
    const button = pickerButton(this.parent, label, `${title()} · ${label}`, enabled ? 'dialog' : undefined)
    this.trigger = button
    button.addClass('ai-chat-mode__trigger')
    if (current?.full || allowsAll || state.kind === 'fixedFullAccess') button.addClass('is-danger')
    if (focused) button.focus()
    if (!enabled) return
    this.refresh?.(current?.value)
    button.setAttr('aria-expanded', String(!!this.popup))
    const show = (confirm?: string) => {
      if (button !== this.trigger || !button.isConnected || !this.isCurrent(chat)) return
      if (this.popup) {
        this.close()
        if (!confirm) return
      }
      const popup = this.open(button)
      const list = popup.createDiv({ cls: 'ai-chat-mode__list' })
      if (this.explain) {
        list.createDiv({ cls: 'ai-chat-mode__description', text: this.explain() })
        popup.querySelector('button')?.focus()
        return
      }
      const finish = (apply: () => void) => {
        if (popup !== this.popup || !this.trigger?.isConnected) return
        this.close()
        this.trigger.focus()
        if (this.isCurrent(chat)) apply()
      }
      if (next && chat && choices.length) {
        list.createDiv({ cls: 'ai-chat-mode__description ai-chat-mode__detail', text: modeText('before', 'Choices before connecting. They are checked once connected.') })
        drawChoices(list.createDiv(), choices, current, value => finish(() => {
          const pick = offered.find(choice => choice.value === value)
          if (pick && value !== next.value) chat.pickMode(pick)
        }), confirm)
        if (connect) {
          list.createDiv({ cls: 'ai-chat-mode__description ai-chat-mode__detail', text: modeText('noSend', 'No message will be sent.') })
          const actions = list.createDiv({ cls: 'ai-chat-mode__actions' })
          textButton(actions, modeText('connect', 'Connect to check'), () => finish(() => this.connect?.()), 'mod-cta')
        }
        return
      }
      if (connect) {
        const failed = state.kind !== 'disconnected'
        const text = failed
          ? modeText('failedHint', 'Could not connect to the AI. Try connecting again.')
          : modeText('explain', 'Connect to see the current permissions and choices.')
        list.createDiv({ cls: 'ai-chat-mode__description', text })
        list.createDiv({ cls: 'ai-chat-mode__description ai-chat-mode__detail', text: modeText('noSend', 'No message will be sent.') })
        const actions = list.createDiv({ cls: 'ai-chat-mode__actions' })
        const action = failed ? modeText('retry', 'Try again') : modeText('connect', 'Connect to check')
        textButton(actions, action, () => finish(() => this.connect?.()), 'mod-cta').focus()
        if (!choices.length) return
      }
      if (!chat || !option) return
      if (state.previous) list.createDiv({ cls: 'ai-chat-mode__description ai-chat-mode__detail', text: modeText('previous', 'Previous choices. They may change when connected.') })
      const allowed = chat.checkModeSelection(option)
      const refresh = drawChoices(list.createDiv(), choices, current, value => finish(() => {
        if (current?.full && current.value === value) return
        if (allowed(value)) void chat.setOption(option.id, value, 'picker')
      }), confirm)
      if (state.kind === 'pending' || chat.permissionChange?.kind === 'pending') this.refresh = refresh
    }
    this.showChoices = show
    button.addEventListener('click', () => show())
  }

  close(): void {
    if (!this.popup) return
    this.popup.doc.removeEventListener('pointerdown', this.outside, true)
    this.popup.doc.removeEventListener('focusin', this.outside, true)
    this.popup.remove()
    this.popup = undefined
    this.refresh = undefined
    this.trigger?.setAttr('aria-expanded', 'false')
  }

  private readonly outside = (event: Event) => {
    const path = event.composedPath()
    if (this.popup && !path.includes(this.popup) && this.trigger && !path.includes(this.trigger)) this.close()
  }

  private open(button: HTMLButtonElement): HTMLElement {
    const popup = button.doc.body.createDiv({ cls: 'ai-chat-mode', attr: { role: 'dialog', 'aria-label': title() } })
    this.popup = popup
    const { top, right } = button.getBoundingClientRect()
    popup.style.setProperty('--mode-top', `${top}px`)
    popup.style.setProperty('--mode-right', `${right}px`)
    button.setAttr('aria-expanded', 'true')
    const dismiss = () => {
      this.close()
      this.trigger?.focus()
    }
    const header = popup.createDiv({ cls: 'ai-chat-mode__header' })
    header.createSpan({ text: title() })
    iconButton(header, 'x', t('common.close', 'Close'), dismiss)
    popup.addEventListener('keydown', event => {
      if (event.key === 'Escape') dismiss()
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const rows = Array.from(popup.querySelectorAll<HTMLButtonElement>('[aria-pressed]'))
        const index = rows.findIndex(row => row === popup.doc.activeElement)
        if (index < 0) return
        rows[(index + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].focus()
      } else return
      event.preventDefault()
      event.stopPropagation()
    })
    button.doc.addEventListener('pointerdown', this.outside, true)
    button.doc.addEventListener('focusin', this.outside, true)
    return popup
  }
}
