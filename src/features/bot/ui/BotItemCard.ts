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

/** Redraw only the body so the editor keeps its selection and IME composition. */
export class BotItemCard {
  private readonly drafts = new Map<string, string>()
  private mounted: { id: string; body: HTMLElement } | null = null
  private readonly saving = new Set<string>()

  constructor(
    private readonly parent: HTMLElement,
    private readonly callbacks: BotItemCardCallbacks,
  ) {}

  draw(item: BotItem, now: Date): void {
    if (this.mounted?.id === item.itemId) {
      const { body } = this.mounted
      const restored = this.captureBodyFocus(body)
      body.empty()
      this.drawBody(body, item, now)
      this.restoreBodyFocus(body, restored)
      return
    }
    this.parent.empty()
    const root = this.parent.createDiv({ cls: 'tc-bot-item-card', attr: { 'data-item': item.itemId } })
    const body = root.createDiv({ cls: 'tc-bot-item-card__body' })
    this.mounted = { id: item.itemId, body }
    this.drawBody(body, item, now)
    this.drawComposer(root, item.itemId)
    body.querySelector<HTMLElement>('.tc-bot-item-card__back')?.focus()
  }

  unmount(): void {
    this.mounted = null
  }

  private drawComposer(root: HTMLElement, itemId: string): void {
    const composer = root.createDiv({ cls: 'tc-bot-item-card__composer' })
    const placeholder = t('bot.item.placeholder', 'Write a reply…')
    const input = composer.createEl('textarea', {
      cls: 'tc-bot-item-card__input',
      attr: { rows: '2', placeholder, 'aria-label': placeholder },
    })
    input.value = this.drafts.get(itemId) ?? ''
    const actions = composer.createDiv({ cls: 'tc-bot-item-card__composer-actions' })
    const send = textButton(actions, t('bot.item.send', 'Send'), () => void submit(), 'tc-bot-item-card__send mod-cta')
    const update = () => {
      if (input.value === '') this.drafts.delete(itemId)
      else this.drafts.set(itemId, input.value)
      send.disabled = input.value.trim() === '' || this.saving.has(itemId)
    }
    const submit = async () => {
      if (send.disabled) return
      input.focus()
      const text = input.value
      this.saving.add(itemId)
      update()
      const saved = await this.answer(itemId, text)
      this.saving.delete(itemId)
      if (saved && this.drafts.get(itemId) === text) this.drafts.delete(itemId)
      if (this.mounted?.id !== itemId) return
      const current = this.parent.querySelector('textarea')
      if (current && saved && current.value === text) current.value = ''
      current?.dispatchEvent(new Event('input'))
    }
    update()
    input.addEventListener('input', update)
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
      event.preventDefault()
      void submit()
    })
  }

  private async answer(itemId: string, text: string): Promise<boolean> {
    try {
      await this.callbacks.onAnswer(itemId, text)
      return true
    } catch (error) {
      console.error('[Bot] Could not save', error)
      new Notice(t('bot.saveFailed', 'Could not save it.'))
      return false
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

  private drawBody(body: HTMLElement, item: BotItem, now: Date): void {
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
        const button = textButton(optionsEl, option, () => void this.answer(item.itemId, option), cls)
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
