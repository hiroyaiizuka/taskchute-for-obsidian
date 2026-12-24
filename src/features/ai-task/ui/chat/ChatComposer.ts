import { Menu, Notice, type App } from 'obsidian'
import { t } from '@/i18n'
import { applyIcon } from '@/ui/icons'
import { aiAgentIconId } from '../agentIcons'
import type { ChatConversation, ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import type { ChatAttachment } from '@/features/ai-task/chat/ChatTranscript'
import { choicesOf } from '@/features/ai-task/chat/chatLaunchSettings'
import { agentText, chatAgentName } from '@/features/ai-task/chat/chatWording'
import type { AiTaskHost } from '@/features/ai-task/types'
import { ChatMentionMenu } from './ChatMentionMenu'
import { ChatSlashMenu } from './ChatSlashMenu'
import { attachmentPreview } from './ChatMessages'
import { iconButton } from './chatDom'
import { chatPicker, openMenuAt } from './chatPicker'

export interface ChatComposerOptions {
  app: App
  recordsFolder(): string
  conversation: ChatConversation
  /** The agents to choose from before anything is sent; empty once the chat has started. */
  hosts: readonly AiTaskHost[]
  /** Instead of "Message Claude". */
  placeholder?: string
  onSend(draft: ChatDraft): void
  onHost(host: AiTaskHost): void
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_INPUT_HEIGHT = 240
/** The settings that have a button of their own; the others are in the "/" menu. */
const PICKED = ['model', 'thought_level', 'mode'] as const

/** The box a message is written in, and the row under it with the agent and its settings. */
export class ChatComposer {
  private readonly boxEl: HTMLElement
  private readonly attachmentsEl: HTMLElement
  private readonly input: HTMLTextAreaElement
  private readonly fileInput: HTMLInputElement
  private readonly sendButton: HTMLButtonElement
  private readonly pickersEl: HTMLElement
  private readonly slash: ChatSlashMenu
  private readonly mention: ChatMentionMenu
  private readonly resizing: ResizeObserver
  private attachments: ChatAttachment[] = []
  /** What the row of pickers was drawn from. */
  private drawnPickers = ''

  constructor(
    parent: HTMLElement,
    private options: ChatComposerOptions,
  ) {
    this.boxEl = parent.createDiv({ cls: 'ai-chat__composer' })
    this.slash = new ChatSlashMenu(this.boxEl, {
      commands: () => this.options.conversation.commands,
      options: () => this.options.conversation.options,
      insert: (text) => this.replaceBeforeCursor(0, text),
      setOption: (id, value) => void this.options.conversation.setOption(id, value),
    })
    this.mention = new ChatMentionMenu(this.boxEl, {
      app: this.options.app,
      recordsFolder: () => this.options.recordsFolder(),
      write: (from, text) => this.replaceBeforeCursor(from, text),
      attach: (file) => {
        if (this.attachments.some((added) => added.kind === 'note' && added.path === file.path)) return
        this.addAttachments([file])
      },
    })
    this.attachmentsEl = this.boxEl.createDiv({ cls: 'ai-chat__attachments is-hidden' })
    this.input = this.boxEl.createEl('textarea', { cls: 'ai-chat__input', attr: { rows: '1' } })
    this.input.addEventListener('input', () => {
      this.changed()
      this.updateMenus()
    })
    this.input.addEventListener('click', () => this.updateMenus())
    this.input.addEventListener('blur', () => this.closeMenus())
    this.input.addEventListener('keydown', (event) => {
      if (this.slash.handleKey(event) || this.mention.handleKey(event)) {
        event.preventDefault()
        event.stopPropagation()
      } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        this.submit()
      }
    })
    this.input.addEventListener('paste', (event) => {
      const images = imagesOf(event.clipboardData)
      if (images.length === 0) return
      event.preventDefault()
      void this.addImages(images)
    })
    this.boxEl.addEventListener('dragover', (event) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    })
    this.boxEl.addEventListener('drop', (event) => {
      const images = imagesOf(event.dataTransfer)
      if (images.length === 0) return
      event.preventDefault()
      void this.addImages(images)
    })
    this.fileInput = this.boxEl.createEl('input', {
      cls: 'ai-chat__file-input',
      attr: { type: 'file', accept: 'image/*', multiple: '', 'aria-hidden': 'true', tabindex: '-1' },
    })
    this.fileInput.addEventListener('change', () => {
      void this.addImages(Array.from(this.fileInput.files ?? []))
      this.fileInput.value = ''
    })

    const toolbar = this.boxEl.createDiv({ cls: 'ai-chat__toolbar' })
    iconButton(toolbar, 'plus', t('aiChat.add', 'Add'), (button) => this.openAddMenu(button))
    this.sendButton = toolbar.createEl('button', { cls: 'mod-cta ai-chat__send', attr: { type: 'button' } })
    this.sendButton.addEventListener('click', () => {
      if (this.stops()) this.options.conversation.stopReply()
      else this.submit()
    })
    this.pickersEl = parent.createDiv({ cls: 'ai-chat__pickers' })
    // The height follows the text, also when the pane gets narrower.
    this.resizing = new ResizeObserver(() => this.fitHeight())
    this.resizing.observe(this.boxEl)
    this.render()
  }

  destroy(): void {
    this.resizing.disconnect()
  }

  focus(): void {
    this.input.focus()
  }

  /** Goes on with another conversation; what is being written stays. */
  setOptions(options: ChatComposerOptions): void {
    this.options = options
    this.render()
  }

  render(): void {
    const { conversation } = this.options
    this.renderPickers()
    this.slash.refresh()
    this.boxEl.toggleClass('is-hidden', conversation.phase.kind === 'ended' && conversation.sessionId === undefined)
    this.changed()
  }

  /** Puts a message back to change it. What is being written comes after it. */
  restore(draft: ChatDraft): void {
    this.input.value = [draft.text, this.input.value].filter((text) => text !== '').join('\n')
    this.attachments = [...draft.attachments, ...this.attachments]
    this.renderAttachments()
    this.changed()
    this.focus()
  }

  /** What is being written, to go on with it in another chat. */
  get draft(): ChatDraft {
    return { text: this.input.value, attachments: this.attachments }
  }

  private get isEmpty(): boolean {
    return this.input.value.trim() === '' && this.attachments.length === 0
  }

  /** Whether the button stops the reply instead of sending. */
  private stops(): boolean {
    return this.isEmpty && this.options.conversation.phase.kind === 'working'
  }

  private submit(): void {
    if (this.isEmpty) return
    this.closeMenus()
    const draft: ChatDraft = { text: this.input.value.trim(), attachments: this.attachments }
    this.input.value = ''
    this.attachments = []
    this.renderAttachments()
    this.changed()
    this.options.onSend(draft)
  }

  private changed(): void {
    this.fitHeight()
    const { host, phase } = this.options.conversation
    const working = phase.kind === 'working'
    const agent = chatAgentName(host)
    this.input.placeholder = working
      ? t('aiChat.messageLater', 'Sent when {agent} is done', { agent })
      : (this.options.placeholder ?? t('aiChat.message', 'Message {agent}', { agent }))
    const stops = this.stops()
    const label = stops ? t('aiChat.stop', 'Stop') : working ? t('aiChat.sendLater', 'Send later') : t('aiChat.send', 'Send')
    if (this.sendButton.getAttribute('aria-label') === label && this.sendButton.disabled === (this.isEmpty && !stops)) return
    applyIcon(this.sendButton, stops ? 'square' : 'arrow-up')
    this.sendButton.setAttr('aria-label', label)
    this.sendButton.disabled = this.isEmpty && !stops
  }

  private fitHeight(): void {
    // Measured with the height let go.
    this.input.style.setProperty('--ai-chat-input-height', 'auto')
    this.input.style.setProperty('--ai-chat-input-height', `${Math.min(this.input.scrollHeight, MAX_INPUT_HEIGHT)}px`)
  }

  private updateMenus(): void {
    const before = this.input.value.slice(0, this.input.selectionStart)
    this.slash.update(before)
    this.mention.update(before)
  }

  private closeMenus(): void {
    this.slash.close()
    this.mention.close()
  }

  /** Puts the text in the place of what is from there to the cursor. */
  private replaceBeforeCursor(from: number, text: string): void {
    const { value, selectionStart } = this.input
    this.input.value = value.slice(0, from) + text + value.slice(selectionStart)
    this.input.setSelectionRange(from + text.length, from + text.length)
    this.changed()
    this.focus()
  }

  private openAddMenu(button: HTMLElement): void {
    const menu = new Menu()
    menu.addItem((item) =>
      item.setTitle(t('aiChat.addImage', 'Add image')).setIcon('image').onClick(() => this.fileInput.click()),
    )
    menu.addItem((item) =>
      item.setTitle(t('aiChat.addFile', 'Add file')).setIcon('file-text').onClick(() => {
        this.focus()
        const before = this.input.value.slice(0, this.input.selectionStart)
        this.replaceBeforeCursor(before.length, /(^|\s)$/u.test(before) ? '@' : ' @')
        this.updateMenus()
      }),
    )
    menu.addItem((item) =>
      item.setTitle(t('aiChat.addCommand', 'Commands')).setIcon('square-slash').onClick(() => {
        if (!this.input.value.startsWith('/')) this.input.value = `/${this.input.value}`
        this.focus()
        this.input.setSelectionRange(1, 1)
        this.changed()
        this.updateMenus()
      }),
    )
    openMenuAt(menu, button)
  }

  private async addImages(files: readonly File[]): Promise<void> {
    const images: ChatAttachment[] = []
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue
      if (file.size > MAX_IMAGE_BYTES) {
        new Notice(t('aiChat.imageTooLarge', '{name} is too large (up to 5 MB).', { name: file.name }))
        continue
      }
      images.push({ kind: 'image', name: file.name, mimeType: file.type, data: toBase64(await file.arrayBuffer()) })
    }
    this.addAttachments(images)
  }

  private addAttachments(added: readonly ChatAttachment[]): void {
    this.attachments = [...this.attachments, ...added]
    this.renderAttachments()
    this.changed()
    this.focus()
  }

  private renderAttachments(): void {
    this.attachmentsEl.empty()
    this.attachmentsEl.toggleClass('is-hidden', this.attachments.length === 0)
    for (const attachment of this.attachments) {
      const chip = this.attachmentsEl.createDiv()
      attachmentPreview(chip, attachment)
      iconButton(chip, 'x', t('aiChat.remove', 'Remove'), () => {
        this.attachments = this.attachments.filter((kept) => kept !== attachment)
        this.renderAttachments()
        this.changed()
      })
    }
  }

  private renderPickers(): void {
    const { conversation, hosts } = this.options
    const drawn = JSON.stringify([conversation.host, hosts, conversation.options])
    if (drawn === this.drawnPickers) return
    this.drawnPickers = drawn
    this.pickersEl.empty()
    chatPicker(this.pickersEl, {
      label: t('aiChat.agent', 'AI'),
      choices: (hosts.length > 0 ? hosts : [conversation.host]).map((host) => ({
        value: host,
        name: chatAgentName(host),
        icon: aiAgentIconId(host),
      })),
      value: conversation.host,
      locked: hosts.length > 0 ? undefined : t('aiChat.agentLocked', 'The AI cannot be changed once a chat has started'),
      onPick: (host) => this.options.onHost(host as AiTaskHost),
    })
    for (const category of PICKED) {
      const option = conversation.options.find((candidate) => candidate.category === category && candidate.type === 'select')
      if (!option) continue
      chatPicker(this.pickersEl, {
        label: agentText(option.name),
        choices: choicesOf(option).map((choice) => {
          const name = agentText(choice.name)
          const short =
            category === 'thought_level'
              ? t('aiChat.effort', 'Effort: {name}', { name })
              : category === 'mode'
                ? t('aiChat.mode', 'Mode: {name}', { name })
                : undefined
          return { value: choice.value, name, short }
        }),
        value: String(option.currentValue),
        onPick: (value) => void conversation.setOption(option.id, value),
      })
    }
  }
}

function imagesOf(transfer: DataTransfer | null): File[] {
  return Array.from(transfer?.files ?? []).filter(({ type }) => type.startsWith('image/'))
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunk = 0x8000
  let binary = ''
  for (let start = 0; start < bytes.length; start += chunk) {
    binary += String.fromCharCode(...bytes.subarray(start, start + chunk))
  }
  return btoa(binary)
}
