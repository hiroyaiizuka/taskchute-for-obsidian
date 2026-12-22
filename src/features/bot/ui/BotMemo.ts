import { Notice } from 'obsidian'
import { t } from '@/i18n'
import { MEMORY_NOTE, SOUL_NOTE, type BotStore } from '../BotStore'
import type { Bot } from '../botTypes'

/** The two notes a Bot goes by, written in place. */
export class BotMemo {
  private disposed = false

  constructor(
    private readonly el: HTMLElement,
    private readonly bot: Bot,
    private readonly store: BotStore,
    private readonly openNote: (path: string) => void,
  ) {
    this.note(SOUL_NOTE, t('bot.memo.soul', 'What this bot is for, and what it keeps to'))
    this.note(MEMORY_NOTE, t('bot.memo.memory', 'What this bot remembers. The nightly tidy-up rewrites it'))
  }

  /** What is being written is saved. */
  destroy(): void {
    this.el.querySelectorAll('textarea').forEach((field) => field.dispatchEvent(new Event('change')))
    this.disposed = true
  }

  /** Shows what was written elsewhere, except over what is being typed here. */
  async update(): Promise<void> {
    for (const field of Array.from(this.el.querySelectorAll('textarea'))) {
      const path = `${this.bot.room}/${field.dataset.note ?? ''}`
      const text = await this.store.readNote(path)
      if (this.disposed) return
      if (field.value !== field.dataset.saved || text === field.dataset.saved) continue
      field.value = text
      field.dataset.saved = text
    }
  }

  private note(name: string, about: string): void {
    const path = `${this.bot.room}/${name}`
    const head = this.el.createDiv({ cls: 'bot-memo__head' })
    head.createSpan({ cls: 'bot-section__title', text: name })
    head.createSpan({ cls: 'bot-memo__about', text: about })
    const open = head.createEl('button', { text: t('bot.memo.open', 'Open note'), attr: { type: 'button' } })
    open.addEventListener('click', () => this.openNote(path))
    const field = this.el.createEl('textarea', { cls: 'bot-memo__text', attr: { 'data-note': name, 'aria-label': name, spellcheck: 'false' } })
    field.dataset.saved = ''
    void this.update()
    field.addEventListener('change', () => {
      const text = field.value
      const before = field.dataset.saved ?? ''
      if (text === before) return
      field.dataset.saved = text
      this.store.writeNote(path, text).catch((error: unknown) => {
        console.error('[Bot] Could not save the note', error)
        field.dataset.saved = before
        new Notice(t('bot.memo.failed', 'Could not save the note.'))
      })
    })
  }
}
