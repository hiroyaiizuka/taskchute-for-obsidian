import type { ChatConnectionState } from '@/features/ai-task/chat/ChatCommandStore'
import { Menu, Notice, type App, type EventRef } from 'obsidian'
import { t } from '@/i18n'
import { applyIcon } from '@/ui/icons'
import { ChatModelPicker, type ChatModelPickerOptions } from './ChatModelPicker'
import type { ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import type { ChatAttachment } from '@/features/ai-task/chat/ChatTranscript'
import { ChatModePicker, modeState } from './ChatModePicker'
import { onStartedMode } from './chatModeText'
import { chatAgentName } from '@/features/ai-task/chat/chatWording'
import { ChatMentionMenu } from './ChatMentionMenu'
import { ChatSlashMenu } from './ChatSlashMenu'
import { attachmentPreview } from './ChatMessages'
import { iconButton } from './chatDom'
import { observeClearance } from './composerClearance'
import { openMenuAt } from './chatPicker'

export interface ChatComposerOptions extends ChatModelPickerOptions {
  app: App
  recordsFolder(): string
  /** Nothing can be sent any more. */
  isOver: boolean
  /** Instead of "Message Claude". */
  placeholder?: string
  workingPlaceholder?(): string | undefined
  connection?: ChatConnectionState
  cancelSettings?(): void
  onInput?(): void
  /** The text may be another one, also when nothing was typed. */
  onDraft?(): void
  readOnly?: boolean
  /** Project rows wait for an explicit send and have room for one image. */
  manualQueue?: boolean
  beforeStop?(): void
  /** Keep Stop available alongside Send, including when editing is locked. */
  canStopWithDraft?(): boolean
  /** With a manual queue, return true only after saving the draft as a row. */
  onSend(draft: ChatDraft): void | boolean
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_INPUT_HEIGHT = 240
/** Between a menu and the input under it, and as much over the menu. */
const MENU_GAP = 8
/** In a menu lower than this, its keys and its button would push the first row out of sight. */
const LOW_MENU = 230
/** What stays in sight of the attachments, or of what is over the box, when there is no room for all: a row. */
const ONE_ROW = 34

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
  private extraStop?: HTMLButtonElement
  private readonly modelPicker: ChatModelPicker
  private readonly modePicker: ChatModePicker
  private readonly signInHint: HTMLElement
  private readonly slash: ChatSlashMenu
  private readonly mention: ChatMentionMenu
  private readonly stopClearance: () => void
  private readonly unfollowModes: () => void
  private showsStartingMode = false
  private readonly cssChange?: EventRef
  private readonly resizing: ResizeObserver
  private readonly roomChange: ResizeObserver
  private attachments: ChatAttachment[] = []
  private destroyed = false
  private imageRequest?: symbol
  private missingImage = false

  constructor(
    parent: HTMLElement,
    private options: ChatComposerOptions,
    onResize?: () => void,
  ) {
    this.boxEl = parent.createDiv({ cls: 'ai-chat__composer' })
    this.slash = new ChatSlashMenu(this.boxEl, {
      commands: () => this.options.conversation.commandList(this.options.connection ?? { kind: 'connected' }),
      agent: () => chatAgentName(this.options.conversation.host),
      options: () => this.options.conversation.options,
      insert: (text) => this.replaceBeforeCursor(0, text),
      setOption: (id, value) => {
        const { conversation } = this.options
        if (!this.modePicker.confirmFullAccess(conversation, id, value)) void conversation.setOption(id, value)
      },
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
      if (this.locked) return
      if (this.input.value && !/^[/／][^\s/／]*(?:\s|$)/u.test(this.input.value)) this.options.onInput?.()
      this.changed()
      this.updateMenus()
    })
    this.input.addEventListener('click', () => this.updateMenus())
    this.input.addEventListener('blur', () => this.closeMenus())
    this.input.addEventListener('keydown', (event) => {
      if (this.locked || composing || event.isComposing) return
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
    if (options.manualQueue) this.fileInput.multiple = false

    this.signInHint = this.boxEl.createDiv({
      cls: 'ai-chat-mode__hint',
      text: t('aiChat.permissions.signInHint', 'Follow the sign-in instructions at the end of the chat.'),
    })
    const toolbar = this.boxEl.createDiv({ cls: 'ai-chat__toolbar ai-chat__composer-tools' })
    iconButton(toolbar, 'plus', t('aiChat.add', 'Add'), (button) => this.openAddMenu(button))
    const pickers = toolbar.createDiv({ cls: 'ai-chat__pickers' })
    this.modelPicker = new ChatModelPicker(pickers, options)
    this.modePicker = new ChatModePicker(pickers.createSpan({ cls: 'ai-chat__composer-mode' }),
      chat => !this.locked && this.options.conversation === chat)
    this.sendButton = toolbar.createEl('button', { cls: 'mod-cta ai-chat__send', attr: { type: 'button' } })
    this.sendButton.addEventListener('click', () => {
      if (this.locked) return
      if (!this.stops()) this.submit()
      else if (this.options.cancelSettings) this.options.cancelSettings()
      else this.stop()
    })
    // The height follows the text, also when the pane gets narrower.
    const refit = () => {
      this.fitHeight()
      onResize?.()
    }
    this.resizing = new ResizeObserver(refit)
    this.resizing.observe(this.boxEl)
    this.cssChange = options.app.workspace?.on?.('css-change', refit)
    // The Bot screen can be low. See the narrow layout in styles.css for what gives way.
    const fitRoom = () => {
      const main = this.boxEl.closest('.bot-view__main')
      if (!main) return
      const box = this.boxEl.getBoundingClientRect()
      // A menu over the input is cut off at the top of the part beside the list.
      const room = Math.floor(box.top - main.getBoundingClientRect().top) - MENU_GAP
      this.boxEl.style.setProperty('--ai-chat-menu-room', `${Math.max(0, room)}px`)
      this.boxEl.toggleClass('has-low-menu', room < LOW_MENU)
      const px = (el: HTMLElement, ...names: string[]) => {
        const style = window.getComputedStyle(el)
        return names.reduce((sum, name) => sum + (parseFloat(style.getPropertyValue(name)) || 0), 0)
      }
      // All of the box but the draft, with a row of the attachments.
      const fixed = toolbar.getBoundingClientRect().bottom + px(this.boxEl, 'padding-bottom', 'border-bottom-width') - box.top -
        this.input.offsetHeight - this.attachmentsEl.offsetHeight + Math.min(this.attachmentsEl.scrollHeight, ONE_ROW)
      parent.style.setProperty('--ai-chat-composer-fixed', `${fixed}px`)
      // The messages that wait and the quota, a row of each.
      const rest = over.filter(el => el.getClientRects().length > 0)
        .reduce((sum, el) => sum + Math.min(el.scrollHeight, ONE_ROW) + px(parent, 'row-gap'), px(parent, 'padding-top', 'padding-bottom'))
      parent.style.setProperty('--ai-chat-bottom-rest', `${rest}px`)
    }
    const over = parent.matches('.ai-chat__bottom') ? Array.from(parent.children).filter(el => el !== this.boxEl) : []
    this.roomChange = new ResizeObserver(fitRoom)
    for (const el of [this.boxEl, toolbar, this.attachmentsEl, this.signInHint, ...over, parent.closest('.ai-chat__chat') ?? parent]) {
      this.roomChange.observe(el)
    }
    this.stopClearance = observeClearance(this.boxEl, options.app, () => {
      fitRoom()
      onResize?.()
    })
    // Only a chat with no agent yet shows it. Any other may have its menu open.
    this.unfollowModes = onStartedMode(options.app, () => { if (this.showsStartingMode) this.renderPickers() })
    this.render()
  }

  destroy(): void {
    this.destroyed = true
    this.closeMenus()
    this.modelPicker.close()
    this.modePicker.close()
    this.resizing.disconnect()
    this.roomChange.disconnect()
    if (this.cssChange) this.options.app.workspace?.offref(this.cssChange)
    this.stopClearance()
    this.unfollowModes()
  }

  focus(): void {
    this.input.focus()
  }

  /** Goes on with another conversation; what is being written stays. */
  setOptions(options: ChatComposerOptions): void {
    const changed = this.options.conversation !== options.conversation
    const leftSignIn = this.options.connection?.kind === 'signIn' && options.connection?.kind !== 'signIn'
    if (changed || leftSignIn) this.slash.reset(leftSignIn)
    this.options = options
    this.render()
  }

  render(): void {
    if (this.locked) {
      this.imageRequest = undefined
      this.closeMenus()
      this.modePicker.close()
      this.modelPicker.close()
    }
    this.renderPickers()
    if (this.options.readOnly !== undefined) {
      this.input.readOnly = this.fileInput.disabled = this.locked
      this.boxEl.querySelectorAll<HTMLButtonElement>('.ai-chat__composer-tools button, .ai-chat__attachments button')
        .forEach(button => { button.disabled = this.locked })
    }
    this.slash.refresh()
    this.boxEl.toggleClass('is-hidden', this.options.isOver)
    this.changed(!this.options.manualQueue)
  }

  /** Restore the saved revision without writing it back or moving an unchanged caret. */
  replaceDraft(draft: ChatDraft): void {
    this.missingImage = !!draft.hadImages
    if (this.input.value !== draft.text) {
      this.closeMenus()
      this.input.value = draft.text
    }
    if (draft.attachments.length !== this.attachments.length ||
        draft.attachments.some((item, i) => item !== this.attachments[i])) {
      this.attachments = [...draft.attachments]
      this.renderAttachments()
    }
    this.changed(false)
  }

  private get locked(): boolean {
    return this.destroyed || !!this.options.readOnly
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
    if (!this.isEmpty) return false
    if (this.options.canStopWithDraft) return !this.locked && this.options.canStopWithDraft()
    return !!this.options.cancelSettings || this.options.conversation.canStop
  }

  private stop(): void {
    if (this.destroyed || (this.options.canStopWithDraft && !this.options.canStopWithDraft())) return
    this.options.beforeStop?.()
    this.options.conversation.stopReply()
    if (this.options.canStopWithDraft) this.focus()
  }

  private submit(): void {
    if (this.locked || this.imageRequest || (this.isEmpty && !this.options.manualQueue)) return
    this.closeMenus()
    const draft: ChatDraft = { text: this.input.value.trim(), attachments: this.attachments }
    if (this.options.manualQueue) {
      if (this.options.onSend(draft)) {
        this.replaceDraft({ text: '', attachments: [] })
      }
      return
    }
    this.input.value = ''
    this.slash.update('')
    this.attachments = []
    this.renderAttachments()
    this.options.onSend(draft)
    // Only now: until the chat has the message, it is still a draft.
    this.changed()
  }

  refreshPlaceholder(): void {
    const { host, phase } = this.options.conversation
    const agent = chatAgentName(host)
    if (phase.kind !== 'working') {
      this.input.placeholder = this.options.placeholder ?? t('aiChat.message', 'Message {agent}', { agent })
    } else if (this.options.manualQueue) {
      this.input.placeholder = t('projectConversation.waitingHint')
    } else {
      const hint = this.locked ? undefined : this.options.workingPlaceholder?.()
      this.input.placeholder = hint ?? t('aiChat.messageLater', 'Sent when {agent} is done', { agent })
    }
  }

  private changed(notify = true): void {
    if (notify) this.options.onDraft?.()
    this.fitHeight()
    this.refreshPlaceholder()
    const working = this.options.conversation.phase.kind === 'working'
    const manual = working && this.options.manualQueue
    const stops = this.stops()
    if (!stops && this.options.canStopWithDraft?.()) {
      if (!this.extraStop) {
        this.extraStop = iconButton(this.sendButton.parentElement!, 'square', t('aiChat.stop', 'Stop'), button => {
          if (button === this.extraStop) this.stop()
        })
        this.sendButton.before(this.extraStop)
      }
      this.extraStop.disabled = false
    } else if (this.extraStop) {
      this.extraStop.remove()
      this.extraStop = undefined
    }
    const label = stops ? t('aiChat.stop', 'Stop') : manual ? t('projectConversation.hold')
      : working ? t('aiChat.sendLater', 'Send later') : t('aiChat.send', 'Send')
    // A manual draft may still have a saved image marker after a reload.
    const disabled = this.locked || (!stops && (!!this.imageRequest || (this.isEmpty && !this.missingImage)))
    if (this.sendButton.getAttribute('aria-label') === label && this.sendButton.disabled === disabled) return
    applyIcon(this.sendButton, stops ? 'square' : 'arrow-up')
    this.sendButton.setAttr('aria-label', label)
    this.sendButton.disabled = disabled
  }

  private fitHeight(): void {
    // Measured with the height let go.
    this.input.style.setProperty('--ai-chat-input-height', 'auto')
    this.input.style.setProperty('--ai-chat-input-height', `${Math.min(this.input.scrollHeight, MAX_INPUT_HEIGHT)}px`)
  }

  private updateMenus(): void {
    if (this.locked) return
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
    if (this.locked) return
    const { value, selectionStart } = this.input
    this.input.value = value.slice(0, from) + text + value.slice(selectionStart)
    this.input.setSelectionRange(from + text.length, from + text.length)
    this.changed()
    this.focus()
  }

  private openAddMenu(button: HTMLElement): void {
    const menu = new Menu()
    const replace = this.options.manualQueue && this.attachments.some(item => item.kind === 'image')
    menu.addItem((item) =>
      item.setTitle(replace ? t('projectConversation.replaceImage') : t('aiChat.addImage', 'Add image')).setIcon('image').onClick(() => {
        if (this.locked) return
        this.fileInput.value = ''
        this.fileInput.click()
      }),
    )
    menu.addItem((item) =>
      item.setTitle(t('aiChat.addFile', 'Add file')).setIcon('file-text').onClick(() => {
        if (this.locked) return
        this.focus()
        const before = this.input.value.slice(0, this.input.selectionStart)
        this.replaceBeforeCursor(before.length, /(^|\s)$/u.test(before) ? '@' : ' @')
        this.updateMenus()
      }),
    )
    menu.addItem((item) =>
      item.setTitle(t('aiChat.addCommand', 'Commands')).setIcon('square-slash').onClick(() => {
        if (this.locked) return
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
    if (this.locked) return
    if (!this.options.manualQueue) return this.addAttachments(await this.readImages(files))
    // Do not send the previous image while its replacement is still loading.
    const request = this.imageRequest = Symbol()
    this.changed(false)
    try {
      const images = await this.readImages(files)
      const image = images.at(-1)
      if (!image || this.locked || request !== this.imageRequest) return
      const notes = this.attachments.filter(item => item.kind === 'note')
      if (notes.length !== this.attachments.length || images.length > 1) new Notice(t('projectConversation.imageReplaced'))
      this.attachments = notes
      this.addAttachments([image])
    } finally {
      if (request === this.imageRequest) {
        this.imageRequest = undefined
        this.changed(false)
      }
    }
  }

  private async readImages(files: readonly File[]): Promise<ChatAttachment[]> {
    const images: ChatAttachment[] = []
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue
      if (file.size > MAX_IMAGE_BYTES) {
        new Notice(t('aiChat.imageTooLarge', '{name} is too large (up to 5 MB).', { name: file.name }))
        continue
      }
      images.push({ kind: 'image', name: file.name, mimeType: file.type, data: toBase64(await file.arrayBuffer()) })
    }
    return images
  }

  private addAttachments(added: readonly ChatAttachment[]): void {
    if (this.locked) return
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
        if (this.locked) return
        this.attachments = this.attachments.filter((kept) => kept !== attachment)
        this.renderAttachments()
        this.changed()
      }).disabled = this.locked
    }
  }

  private renderPickers(): void {
    this.modelPicker.update(this.options)
    const { conversation } = this.options
    const mode = modeState(conversation, this.options.connection ?? { kind: 'connected' }, this.options.app)
    // What is written from here on is meant for the permission now on screen.
    this.showsStartingMode = 'next' in mode
    if ('next' in mode) conversation.promisedMode = mode.next
    this.signInHint.hidden = mode.kind !== 'signIn'
    this.modePicker.update(conversation, mode)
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
