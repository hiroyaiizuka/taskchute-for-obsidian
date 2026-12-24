import type { ScopedTranslator } from '@/i18n'
import { getAcpAgent } from '../acp/acpAgents'
import { getAiAgent } from '../agents'
import type { AiTaskHost } from '../types'

export const AI_MODE_NOTE_DISMISSED_KEY = 'taskchute-plus.ai-trust-notice-dismissed'

export interface AiAutoModeNoteStorage {
  loadLocalStorage?: (key: string) => unknown
  saveLocalStorage?: (key: string, value: unknown) => void
}

export interface AiAutoModeNoteOptions {
  doc: { win: Window }
  tv: ScopedTranslator<'taskChuteView'>
  storage: AiAutoModeNoteStorage
}

/**
 * Says, below the execution mode, that an agent without modes of its own asks
 * in the chat in auto mode too. Dismissed per agent, on this device.
 */
export class AiAutoModeNote {
  readonly root: HTMLElement
  private readonly text: HTMLElement
  private id = ''

  constructor(private readonly options: AiAutoModeNoteOptions) {
    const { doc, tv } = options
    this.root = doc.win.createDiv()
    this.root.className = 'ai-task-mode-note hidden'
    this.root.setAttribute('role', 'note')
    this.text = doc.win.createSpan()
    this.text.className = 'ai-task-mode-note__text'
    const dismiss = doc.win.createEl('button')
    dismiss.type = 'button'
    dismiss.className = 'clickable-icon ai-task-mode-note__dismiss'
    dismiss.textContent = '×'
    const label = tv('addTask.aiModeNoteDismiss', 'Dismiss')
    dismiss.setAttribute('aria-label', label)
    dismiss.title = label
    dismiss.addEventListener('click', () => {
      this.rememberDismissed(this.id)
      this.root.classList.add('hidden')
    })
    this.root.append(this.text, dismiss)
  }

  update(host: AiTaskHost, execModeId: string): void {
    const { tv } = this.options
    const { label } = getAiAgent(host)
    // Older versions kept "trust:" and "auto-note:" ids under this key.
    this.id = `asks:${host}`
    this.text.textContent = tv('addTask.aiAutoModeAsks', '{agent} asks for permission in the chat in auto mode too.', {
      agent: tv(label.key, label.fallback),
    })
    const shown = execModeId === 'auto' && !getAcpAgent(host).modes && !this.dismissedIds().includes(this.id)
    this.root.classList.toggle('hidden', !shown)
  }

  private dismissedIds(): string[] {
    try {
      const stored = this.options.storage.loadLocalStorage?.(AI_MODE_NOTE_DISMISSED_KEY)
      return Array.isArray(stored) ? stored.filter((value): value is string => typeof value === 'string') : []
    } catch {
      return []
    }
  }

  private rememberDismissed(id: string): void {
    const ids = this.dismissedIds()
    if (ids.includes(id)) return
    try {
      this.options.storage.saveLocalStorage?.(AI_MODE_NOTE_DISMISSED_KEY, [...ids, id])
    } catch {
      // Device-local storage is optional; the note just shows again next time.
    }
  }
}
