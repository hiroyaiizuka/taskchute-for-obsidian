import { BOT_WORDS_STORAGE_KEY } from '@/features/bot/BotWords'
import type { BotWord } from '@/features/bot/botWord'

/** `fail`: this device does not take it, or takes it and cannot be read right after. */
export class Device {
  value: string | undefined
  fail: 'no' | 'write' | 'silent' | 'read back' = 'no'
  private isJustWritten = false
  loadLocalStorage = (): unknown => {
    const isUnreadable = this.isJustWritten && this.fail === 'read back'
    this.isJustWritten = false
    if (isUnreadable) throw new Error('Not readable now')
    return this.value === undefined ? null : JSON.parse(this.value)
  }
  saveLocalStorage = (key: string, value: unknown): void => {
    if (key !== BOT_WORDS_STORAGE_KEY) throw new Error(`Another place: ${key}`)
    if (this.fail === 'write') throw new Error('No room')
    if (this.fail === 'silent') return
    this.value = value === null ? undefined : JSON.stringify(value)
    this.isJustWritten = true
  }
  get words(): BotWord[] {
    return this.value === undefined ? [] : (JSON.parse(this.value) as { words: BotWord[] }).words
  }
  put(...words: unknown[]): void {
    this.value = JSON.stringify({ version: 1, words })
  }
}
