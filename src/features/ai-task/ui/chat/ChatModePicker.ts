import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'
import type { ChatConversation } from '@/features/ai-task/chat/ChatConversation'
import { choicesOf } from '@/features/ai-task/chat/chatLaunchSettings'
import { pickerButton } from './chatPicker'
import { modeChoice, modeText } from './chatModeText'
import { iconButton, textButton } from './chatDom'

export type ChatModeState =
  | { kind: 'hidden' | 'connecting' | 'signIn' | 'current' | 'unconfirmed' }
  | { kind: 'disconnected'; connect?: () => void }
  | { kind: 'failed'; connect: () => void }
  | { kind: 'pending'; value: string }

type Choice = ReturnType<typeof modeChoice>

const title = () => modeText('title', 'Permissions for this chat')

function confirmFullAccess(list: HTMLElement, back: () => void, allow: () => void): void {
  list.empty()
  list.createDiv({ text: modeText('confirm', 'Allow all actions in this chat without asking?') })
  const actions = list.createDiv({ cls: 'ai-chat-mode__actions' })
  const cancel = textButton(actions, modeText('back', 'Back'), back)
  const confirm = textButton(actions, modeText('allowAll', 'Allow everything'), () => {
    if (list.contains(confirm)) allow()
  }, 'mod-warning')
  cancel.focus()
}

function drawChoices(list: HTMLElement, choices: Choice[], current: Choice | undefined, choose: (value: string) => void): void {
  const show = (focus = current ?? choices[0]) => {
    list.empty()
    for (const choice of choices) {
      const row = textButton(list, '', () => {
        if (!list.contains(row)) return
        if (choice.full && choice !== current) {
          confirmFullAccess(list, () => show(choice), () => choose(choice.value))
        } else choose(choice.value)
      }, 'ai-chat-mode__row')
      row.setAttr('aria-pressed', String(choice === current))
      const body = row.createSpan()
      body.createSpan({ text: choice.name, cls: choice.full ? 'is-danger' : '' })
      body.createSpan({ cls: 'ai-chat-mode__detail', text: choice.description })
      if (choice.warning) body.createSpan({ cls: 'ai-chat-mode__detail', text: choice.warning })
      if (choice === current) createIconSpan(row, 'check')
      if (choice === focus) row.focus()
    }
  }
  show()
}

function triggerLabel(state: ChatModeState, choices: Choice[], current?: Choice): string {
  if (state.kind === 'disconnected') return modeText('disconnected', 'Permissions: Not connected')
  if (state.kind === 'failed') return modeText('failed', 'Permissions: Connection failed')
  if (state.kind === 'connecting') return modeText('connecting', 'Permissions: Connecting…')
  if (state.kind === 'signIn') return modeText('signIn', 'Permissions: Waiting for sign-in')
  if (state.kind === 'pending') {
    const pending = choices.find(choice => choice.value === state.value)
    return pending ? modeText('waitingFor', 'Pending: {name}', { name: pending.name }) : modeText('waiting', 'Permissions: Pending')
  }
  if (state.kind === 'unconfirmed') return modeText('unconfirmed', 'Permissions: Unconfirmed — select again')
  if (!current) return modeText('unknown', 'Permissions: Unknown')
  return choices.length === 1 ? modeText('fixed', '{name} (fixed)', { name: current.name }) : current.name
}

export class ChatModePicker {
  private trigger?: HTMLButtonElement
  private popup?: HTMLElement
  private drawn = ''
  private chat?: ChatConversation
  private connect?: () => void

  constructor(
    private readonly parent: HTMLElement,
    private readonly isCurrent: (chat?: ChatConversation) => boolean = () => true,
  ) {}

  update(chat: ChatConversation | undefined, state: ChatModeState): void {
    const connect = 'connect' in state ? state.connect : undefined
    const available = state.kind === 'current' || state.kind === 'pending' || state.kind === 'unconfirmed'
    const option = available ? chat?.options.find(entry => entry.category === 'mode' && entry.type === 'select') : undefined
    const drawn = JSON.stringify([state, option])
    if (this.chat === chat && this.connect === connect && this.drawn === drawn) return
    const focused = this.trigger === this.parent.doc.activeElement || this.popup?.contains(this.parent.doc.activeElement)
    this.close()
    this.chat = chat
    this.connect = connect
    this.drawn = drawn
    this.parent.empty()
    this.trigger = undefined
    if (state.kind === 'hidden') return

    const choices = option && chat ? choicesOf(option).map(choice => modeChoice(chat.host, choice)) : []
    const current = state.kind === 'current' ? choices.find(choice => choice.value === option?.currentValue) : undefined
    const label = state.kind === 'current' && option && !choices.length
      ? modeText('empty', 'Permissions: No choices')
      : triggerLabel(state, choices, current)
    const enabled = !!connect || (choices.length > 0 && !(current && choices.length === 1))
    const button = pickerButton(this.parent, label, `${title()} · ${label}`, enabled ? 'dialog' : undefined)
    this.trigger = button
    button.addClass('ai-chat-mode__trigger')
    if (current?.full) button.addClass('is-danger')
    if (focused) button.focus()
    if (!enabled) return
    button.setAttr('aria-expanded', 'false')
    button.addEventListener('click', () => {
      if (button !== this.trigger || !button.isConnected || !this.isCurrent(chat)) return
      if (this.popup) return this.close()
      const popup = this.open(button)
      const list = popup.createDiv({ cls: 'ai-chat-mode__list' })
      const finish = (apply: () => void) => {
        if (popup !== this.popup || !button.isConnected) return
        this.close()
        button.focus()
        if (button === this.trigger && this.isCurrent(chat)) apply()
      }
      if (connect) {
        const failed = state.kind === 'failed'
        const text = failed
          ? modeText('failedHint', 'Could not connect to the AI. Try connecting again.')
          : modeText('explain', 'Connect to see the current permissions and choices.')
        list.createDiv({ text })
        list.createDiv({ cls: 'ai-chat-mode__detail', text: modeText('noSend', 'No message will be sent.') })
        const actions = list.createDiv({ cls: 'ai-chat-mode__actions' })
        const action = failed ? modeText('retry', 'Try again') : modeText('connect', 'Connect to check')
        textButton(actions, action, () => finish(connect), 'mod-cta').focus()
        return
      }
      if (!chat || !option) return
      const allowed = chat.checkModeSelection(option)
      drawChoices(list, choices, current, value => finish(() => {
        if (current?.full && current.value === value) return
        if (allowed(value)) void chat.setOption(option.id, value)
      }))
    })
  }

  close(): void {
    if (!this.popup) return
    this.popup.doc.removeEventListener('pointerdown', this.outside, true)
    this.popup.doc.removeEventListener('focusin', this.outside, true)
    this.popup.remove()
    this.popup = undefined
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
      button.focus()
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
