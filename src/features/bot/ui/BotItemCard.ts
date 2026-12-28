import { Notice } from 'obsidian'
import { t } from '@/i18n'
import { iconButton, textButton } from '@/features/ai-task/ui/chat/chatDom'
import { createIconSpan } from '@/ui/icons'
import type { BotItem } from '../botTypes'
import { iconTextButton } from './botButton'
import { dayAndClock } from './botText'

export interface BotItemCardCallbacks {
  onBack: () => void
  onAnswer: (itemId: string, text: string) => Promise<void>
  onDismiss: (itemId: string) => void
}

function formatItemTimestamp(iso: string | null | undefined, now: Date): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? '' : dayAndClock(new Date(ms), now)
}

export function itemRowTimestamp(item: BotItem, now: Date): string {
  const last = item.exchanges[item.exchanges.length - 1]
  const iso = last?.repliedAt ?? last?.answeredAt ?? item.answeredAt ?? item.createdAt
  const formatted = formatItemTimestamp(iso, now)
  if (formatted !== '') return formatted
  return item.changedAt > 0 ? dayAndClock(new Date(item.changedAt), now) : ''
}

interface ReplyState {
  draft?: { text: string }
  saving?: { refresh: () => void }
  lastChoice?: { option: string; at: number }
}

// BotView recreates the side panel on tab and Bot changes, but the main element
// lives for exactly one opening of the view.
const repliesByView = new WeakMap<Element, Map<string, ReplyState>>()

export class BotItemCard {
  private readonly replies: Map<string, ReplyState>
  private mounted: { state: ReplyState; body: HTMLElement } | null = null

  constructor(
    private readonly parent: HTMLElement,
    private readonly callbacks: BotItemCardCallbacks,
  ) {
    const view = parent.closest('.bot-view__main') ?? parent
    this.replies = repliesByView.get(view) ?? new Map<string, ReplyState>()
    repliesByView.set(view, this.replies)
  }

  draw(item: BotItem, now: Date): void {
    const key = JSON.stringify([item.bot, item.itemId])
    let state = this.replies.get(key)
    if (!state) {
      state = {}
      this.replies.set(key, state)
    }
    if (this.mounted?.state === state) {
      const { body } = this.mounted
      const restored = this.captureBodyFocus(body)
      body.empty()
      this.drawBody(body, item, now, state)
      this.restoreBodyFocus(body, restored)
      return
    }
    this.parent.empty()
    const root = this.parent.createDiv({ cls: 'tc-bot-item-card', attr: { 'data-item': item.itemId } })
    const body = root.createDiv({ cls: 'tc-bot-item-card__body' })
    this.mounted = { state, body }
    this.drawBody(body, item, now, state)
    this.drawComposer(root, item.itemId, state)
    body.querySelector<HTMLElement>('.tc-bot-item-card__back')?.focus()
  }

  unmount(): void {
    this.mounted = null
  }

  private drawComposer(root: HTMLElement, itemId: string, state: ReplyState): void {
    const composer = root.createDiv({ cls: 'tc-bot-item-card__composer' })
    const placeholder = t('bot.item.placeholder', 'Write a reply…')
    const input = composer.createEl('textarea', {
      cls: 'tc-bot-item-card__input',
      attr: { rows: '2', placeholder, 'aria-label': placeholder },
    })
    input.value = state.draft?.text ?? ''
    const actions = composer.createDiv({ cls: 'tc-bot-item-card__composer-actions' })
    const submit = () => {
      if (send.disabled || !state.draft) return
      input.focus()
      void this.answer(itemId, state, state.draft.text, state.draft)
    }
    const send = textButton(actions, t('bot.item.send', 'Send'), submit, 'tc-bot-item-card__send mod-cta')
    if (state.saving) state.saving.refresh = () => this.refresh(state)
    this.refresh(state)
    input.addEventListener('input', () => {
      state.draft = input.value ? { text: input.value } : undefined
      send.disabled = !input.value.trim() || !!state.saving
    })
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
      event.preventDefault()
      submit()
    })
  }

  private async choose(itemId: string, state: ReplyState, option: string): Promise<void> {
    const last = state.lastChoice
    const at = window.performance.now()
    if (state.saving || (last?.option === option && at - last.at < 500)) return
    state.lastChoice = { option, at }
    if (!(await this.answer(itemId, state, option))) state.lastChoice = undefined
  }

  private refresh(state: ReplyState): void {
    if (this.mounted?.state !== state) return
    const input = this.parent.querySelector('textarea')
    if (input && !state.draft) input.value = ''
    this.parent.querySelectorAll<HTMLButtonElement>('.tc-bot-item-card__option').forEach((button) => {
      button.disabled = !!state.saving
    })
    const send = this.parent.querySelector<HTMLButtonElement>('.tc-bot-item-card__send')
    if (send) send.disabled = !!state.saving || !state.draft?.text.trim()
  }

  private async answer(itemId: string, state: ReplyState, text: string, submitted?: ReplyState['draft']): Promise<boolean> {
    if (state.saving) return false
    state.saving = { refresh: () => this.refresh(state) }
    if (this.mounted?.body.contains(this.parent.ownerDocument.activeElement)) this.parent.querySelector('textarea')?.focus({ preventScroll: true })
    this.refresh(state)
    try {
      await this.callbacks.onAnswer(itemId, text)
      // Retyping the same words during the save also creates a new draft.
      if (submitted && state.draft === submitted) state.draft = undefined
      return true
    } catch (error) {
      console.error('[Bot] Could not save', error)
      new Notice(t('bot.saveFailed', 'Could not save it.'))
      return false
    } finally {
      const { refresh } = state.saving
      state.saving = undefined
      refresh()
    }
  }

  private captureBodyFocus(body: HTMLElement): { kind: 'back' } | { kind: 'option'; index: string } | null {
    const active = this.parent.ownerDocument.activeElement
    if (!active || !body.contains(active)) return null
    if (active.classList.contains('tc-bot-item-card__back')) return { kind: 'back' }
    const optionIndex = active.getAttribute('data-option-index')
    if (optionIndex !== null) return { kind: 'option', index: optionIndex }
    return null
  }

  private restoreBodyFocus(body: HTMLElement, state: { kind: 'back' } | { kind: 'option'; index: string } | null): void {
    if (!state) return
    if (state.kind === 'back') {
      body.querySelector<HTMLElement>('.tc-bot-item-card__back')?.focus({ preventScroll: true })
      return
    }
    Array.from(body.querySelectorAll<HTMLElement>('.tc-bot-item-card__option'))
      .find((button) => button.dataset.optionIndex === state.index)
      ?.focus({ preventScroll: true })
  }

  private drawBody(body: HTMLElement, item: BotItem, now: Date, state: ReplyState): void {
    const top = body.createDiv({ cls: 'tc-bot-item-card__top' })
    const back = iconTextButton(top, 'arrow-left', t('bot.item.back', 'Home'), () => this.callbacks.onBack())
    back.addClass('tc-bot-item-card__back')
    if (item.status === 'needs_you' || item.status === 'in_progress') {
      iconButton(top, 'x', t('bot.dismiss', 'Dismiss'), () => this.callbacks.onDismiss(item.itemId)).addClass('tc-bot-item-card__dismiss')
    }

    body.createDiv({ cls: 'tc-bot-item-card__title', text: item.question })
    if (item.reason) body.createDiv({ cls: 'tc-bot-item-card__reason', text: item.reason })

    if (item.options.length > 0) {
      const optionsEl = body.createDiv({ cls: 'tc-bot-item-card__options' })
      item.options.forEach((option, index) => {
        const isChosen = item.exchanges.length > 0 && item.answer === option
        const isPrimary = item.status === 'needs_you' && index === 0
        const cls = ['tc-bot-item-card__option', isPrimary ? 'mod-cta' : '', isChosen ? 'is-chosen' : ''].filter(Boolean).join(' ')
        const button = textButton(optionsEl, option, () => void this.choose(item.itemId, state, option), cls)
        button.disabled = !!state.saving
        button.dataset.optionIndex = String(index)
        if (isChosen) button.setAttr('aria-pressed', 'true')
      })
    }

    if (item.exchanges.length === 0) return

    const exchangesEl = body.createDiv({ cls: 'tc-bot-item-card__exchanges' })
    exchangesEl.createDiv({ cls: 'tc-bot-item-card__section-label', text: t('bot.item.history', 'Conversation') })
    item.exchanges.forEach((exchange) => {
      const userTurn = exchangesEl.createDiv({ cls: 'tc-bot-item-card__turn is-user' })
      const userHead = userTurn.createDiv({ cls: 'tc-bot-item-card__turn-head' })
      userHead.createSpan({ cls: 'tc-bot-item-card__speaker', text: t('bot.item.you', 'You') })
      const answeredTime = formatItemTimestamp(exchange.answeredAt, now)
      if (answeredTime) userHead.createSpan({ cls: 'tc-bot-item-card__turn-time', text: answeredTime })
      userTurn.createDiv({ cls: 'tc-bot-item-card__turn-text', text: exchange.answer })

      if (exchange.reply !== null) {
        const botTurn = exchangesEl.createDiv({ cls: 'tc-bot-item-card__turn is-bot' })
        const botHead = botTurn.createDiv({ cls: 'tc-bot-item-card__turn-head' })
        botHead.createSpan({ cls: 'tc-bot-item-card__speaker', text: t('bot.item.botReply', 'Bot') })
        const repliedTime = formatItemTimestamp(exchange.repliedAt, now)
        if (repliedTime) botHead.createSpan({ cls: 'tc-bot-item-card__turn-time', text: repliedTime })
        botTurn.createDiv({ cls: 'tc-bot-item-card__turn-text', text: exchange.reply })
      } else if (exchange.pending) {
        const waiting = exchangesEl.createDiv({ cls: 'tc-bot-item-card__waiting' })
        createIconSpan(waiting, 'loader', 'tc-bot-item-card__waiting-icon')
        waiting.createSpan({ text: t('bot.received', 'Waiting for the bot') })
      }
    })
  }
}
