import type { ChatConnectionState } from '@/features/ai-task/chat/ChatCommandStore'
import { Menu, Notice, type App } from 'obsidian'
import { t } from '@/i18n'
import { applyIcon } from '@/ui/icons'
import { ChatModelPicker, type ChatModelPickerOptions } from './ChatModelPicker'
import type { ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import type { ChatAttachment } from '@/features/ai-task/chat/ChatTranscript'
import { choicesOf } from '@/features/ai-task/chat/chatLaunchSettings'
import { agentText, chatAgentName } from '@/features/ai-task/chat/chatWording'
import { ChatMentionMenu } from './ChatMentionMenu'
import { ChatSlashMenu } from './ChatSlashMenu'
import { attachmentPreview } from './ChatMessages'
import { iconButton } from './chatDom'
import { chatPicker, openMenuAt } from './chatPicker'

export interface ChatComposerOptions extends ChatModelPickerOptions {
  app: App
  recordsFolder(): string
  /** Nothing can be sent any more. */
  isOver: boolean
  /** Instead of "Message Claude". */
  placeholder?: string
  connection?: ChatConnectionState
  onInput?(): void
  /** The text may be another one, also when nothing was typed. */
  onDraft?(): void
  onSend(draft: ChatDraft): void
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_INPUT_HEIGHT = 240

export class ChatComposer {
  static recoveredText(parent: HTMLElement, text: string): void {
    const input = parent.createEl('textarea', { cls: 'ai-chat__input' })
    input.setAttribute('aria-label', t('aiChat.unsent.draft', 'Draft'))
    input.readOnly = true
    input.value = text
  }

  private readonly boxEl: HTMLElement
  private readonly attachmentsEl: HTMLElement
  private readonly input: HTMLTextAreaElement
  private readonly fileInput: HTMLInputElement
  private readonly sendButton: HTMLButtonElement
  private readonly modelPicker: ChatModelPicker
  private readonly modeEl: HTMLElement
  private readonly slash: ChatSlashMenu
  private readonly mention: ChatMentionMenu
  private readonly resizing: ResizeObserver
  private attachments: ChatAttachment[] = []
  private drawnMode = ''
  private destroyed = false

  constructor(
    parent: HTMLElement,
    private options: ChatComposerOptions,
  ) {
    this.boxEl = parent.createDiv({ cls: 'ai-chat__composer' })
    this.slash = new ChatSlashMenu(this.boxEl, {
      commands: () => this.options.conversation.commandList(this.options.connection ?? { kind: 'connected' }),
      agent: () => chatAgentName(this.options.conversation.host),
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
    let composing = false
    this.input.addEventListener('compositionstart', () => { composing = true })
    this.input.addEventListener('compositionend', () => { composing = false })
    this.input.addEventListener('input', () => {
      if (this.input.value && !/^[/／][^\s/／]*(?:\s|$)/u.test(this.input.value)) this.options.onInput?.()
      this.changed()
      this.updateMenus()
    })
    this.input.addEventListener('click', () => this.updateMenus())
    this.input.addEventListener('blur', () => this.closeMenus())
    this.input.addEventListener('keydown', (event) => {
      if (composing || event.isComposing) return
      if (this.slash.handleKey(event) || this.mention.handleKey(event)) {
        event.preventDefault()
        event.stopPropagation()
      } else if (event.key === 'Enter' && !event.shiftKey) {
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

    const toolbar = this.boxEl.createDiv({ cls: 'ai-chat__toolbar ai-chat__composer-tools' })
    iconButton(toolbar, 'plus', t('aiChat.add', 'Add'), (button) => this.openAddMenu(button))
    const pickers = toolbar.createDiv({ cls: 'ai-chat__pickers' })
    this.modelPicker = new ChatModelPicker(pickers, options)
    this.modeEl = pickers.createSpan({ cls: 'ai-chat__composer-mode' })
    this.sendButton = toolbar.createEl('button', { cls: 'mod-cta ai-chat__send', attr: { type: 'button' } })
    this.sendButton.addEventListener('click', () => {
      if (this.stops()) this.options.conversation.stopReply()
      else this.submit()
    })
    // The height follows the text, also when the pane gets narrower.
    this.resizing = new ResizeObserver(() => this.fitHeight())
    this.resizing.observe(this.boxEl)
    this.render()
  }

  destroy(): void {
    this.destroyed = true
    this.modelPicker.close()
    this.resizing.disconnect()
  }

  focus(): void {
    this.input.focus()
  }

  /** Goes on with another conversation; what is being written stays. */
  setOptions(options: ChatComposerOptions): void {
    const changed = this.options.conversation !== options.conversation
    if (changed) this.drawnMode = ''
    const leftSignIn = this.options.connection?.kind === 'signIn' && options.connection?.kind !== 'signIn'
    if (changed || leftSignIn) this.slash.reset(leftSignIn)
    this.options = options
    this.render()
  }

  render(): void {
    this.renderPickers()
    this.slash.refresh()
    this.boxEl.toggleClass('is-hidden', this.options.isOver)
    this.changed()
  }

  /** Puts a message back to change it. What is being written comes after it. */
  restore(draft: ChatDraft): void {
    this.input.value = [draft.text, this.input.value].filter((text) => text !== '').join('\n')
    this.attachments = [...draft.attachments, ...this.attachments]
    if (draft.hadImages) new Notice(t('aiChat.unsent.imagesLost', 'Images were not saved. Attach them again before sending.'))
    this.renderAttachments()
    this.changed()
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
    return this.isEmpty && this.options.conversation.canStop
  }

  private submit(): void {
    if (this.isEmpty) return
    this.closeMenus()
    const draft: ChatDraft = { text: this.input.value.trim(), attachments: this.attachments }
    this.input.value = ''
    this.slash.update('')
    this.attachments = []
    this.renderAttachments()
    this.options.onSend(draft)
    // Only now: until the chat has the message, it is still a draft.
    this.changed()
  }

  private changed(): void {
    this.options.onDraft?.()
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
        this.slash.update('')
        if (!/^[/／]/u.test(this.input.value)) this.input.value = `/${this.input.value}`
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
    this.modelPicker.update(this.options)
    const { conversation } = this.options
    const mode = conversation.options.find((option) => option.category === 'mode' && option.type === 'select')
    const drawn = JSON.stringify(mode ?? null)
    if (drawn === this.drawnMode) return
    this.drawnMode = drawn
    this.modeEl.empty()
    if (!mode) return
    chatPicker(this.modeEl, {
      label: agentText(mode.name),
      choices: choicesOf(mode).map((choice) => {
        const name = agentText(choice.name)
        return { value: choice.value, name, short: t('aiChat.mode', 'Mode: {name}', { name }) }
      }),
      value: String(mode.currentValue),
      checkSelection: () => {
        const changed = conversation.checkModeSelection(mode)
        return (value) => !this.destroyed && this.options.conversation === conversation && changed(value)
      },
      onPick: (value) => void conversation.setOption(mode.id, value),
    })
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
