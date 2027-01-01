import { Component, Keymap, MarkdownRenderer, Platform, type App } from 'obsidian'
import type { PlanEntry, ToolCallContent, ToolKind } from '@agentclientprotocol/sdk'
import { t } from '@/i18n'
import { createIconSpan } from '@/ui/icons'
import type { ChatConversation, ChatDraft } from '@/features/ai-task/chat/ChatConversation'
import type { ChatAttachment, ChatItem, ChatToolStatus } from '@/features/ai-task/chat/ChatTranscript'
import { productsByTurn } from '@/features/ai-task/chat/chatProducts'
import { replyBlocksOf, splitReply, type ReplyBlock } from '@/features/ai-task/chat/replyBlocks'
import { chatAgentName, permissionText, toolTitle } from '@/features/ai-task/chat/chatWording'
import { copyButton, iconButton, textButton, workingDots } from './chatDom'
import { lineDiff } from './lineDiff'
import { removeMarks, safeMarkdown } from './safeMarkdown'
import { productKind, productRow } from './productRow'
import { vaultPathOf, vaultPathOfLink } from './vaultLink'

const TOOL_ICONS: Record<ToolKind, string> = {
  read: 'file-text',
  edit: 'pencil',
  delete: 'trash-2',
  move: 'folder-input',
  search: 'search',
  execute: 'square-chevron-right',
  think: 'brain',
  fetch: 'globe',
  switch_mode: 'toggle-right',
  other: 'wrench',
}

const STATUS_ICONS: Record<ChatToolStatus, string> = {
  pending: 'circle-dashed',
  in_progress: 'loader',
  completed: 'check',
  failed: 'x',
}

const PLAN_ICONS: Record<PlanEntry['status'], string> = {
  pending: 'circle',
  in_progress: 'circle-dot',
  completed: 'circle-check',
}

/** The user has scrolled away from the end when it is further than this. */
const END_DISTANCE = 40
/** Code blocks in these are for a terminal. */
const COMMAND_LANGUAGES = new Set(['bash', 'sh', 'zsh', 'shell', 'console', 'fish', 'powershell'].map((name) => `language-${name}`))

/** Comments, and what a backslash or quotes take the meaning of. */
const QUOTED = /(?:^|\s)#.*|\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|`[^`]*`/g
/** A quote, document, group, pipe or loop whose end is still to come. */
const UNFINISHED = /['"`]|(?:^|[^<])<<[^<]|[({][^)}]*$|(?:[|\\]|&&)\s*$|(?:^|[;&|(])\s*(?:for|while|until|if|case|select)\b(?![\s\S]*\b(?:done|fi|esac)\b)/

/**
 * A console shows what was answered, too: the commands are what follows its
 * prompt, and the lines a backslash goes on in. Empty when a command goes on
 * in a way that cannot be told from an answer.
 */
function commandOf(code: HTMLElement): string {
  const text = code.textContent ?? ''
  if (!code.hasClass('language-console')) return text
  const typed: string[] = []
  let goesOn = false
  for (const line of text.replace(/\n$/, '').split('\n')) {
    if (goesOn) {
      if (/^(?:\$ |>)/.test(line)) return ''
      typed[typed.length - 1] += `\n${line}`
    } else if (line.startsWith('$ ')) typed.push(line.slice(2))
    else continue
    goesOn = typed[typed.length - 1].replace(QUOTED, '_').endsWith('\\')
  }
  return typed.some((command) => UNFINISHED.test(command.replace(QUOTED, '_'))) ? '' : typed.join('\n')
}

interface Drawn {
  item: ChatItem
  el: HTMLElement
  /** Owns what was rendered as Markdown. */
  owner?: Component
}

export function drawChatGreeting(parent: HTMLElement, name: string, question: string): void {
  const greeting = parent.createDiv({ cls: 'ai-chat__start-greeting' })
  greeting.createDiv({ cls: 'ai-chat__start-name', text: name })
  greeting.createDiv({ cls: 'ai-chat__start-question', text: question })
}

/** What was said, drawn again only where it changed. */
export class ChatMessages extends Component {
  readonly el: HTMLElement
  /** Above the items. */
  readonly startEl: HTMLElement
  private readonly itemsEl: HTMLElement
  /** Below the items: that the agent is working, or a card. */
  readonly endEl: HTMLElement
  private readonly drawn = new Map<number, Drawn>()
  /** What was made in a reply, by the item it is below. */
  private readonly products = new Map<number, { el: HTMLElement; drawn: string }>()
  private readonly unfolded = new Set<number>()
  private atEnd = true
  private willFollow = false

  constructor(
    parent: HTMLElement,
    private readonly app: App,
    private readonly conversation: ChatConversation,
    /** Draws what a Bot wrote for the pane; without it, it is shown as it is. */
    private readonly drawBlock?: (el: HTMLElement, block: ReplyBlock, blockId: string) => void,
    /** Puts a command in a terminal, for the person to run; undefined where there is no terminal. */
    private toTerminal?: (command: string) => void,
    private readonly threadPermission?: (card: HTMLElement, item: Extract<ChatItem, { kind: 'permission' }>) => void,
  ) {
    super()
    this.el = parent.createDiv({ cls: 'ai-chat__messages' })
    this.startEl = this.el.createDiv({ cls: 'ai-chat__start' })
    this.itemsEl = this.el.createDiv({ cls: 'ai-chat__items', attr: { role: 'log', 'aria-live': 'off' } })
    this.endEl = this.el.createDiv({ cls: 'ai-chat__end' })
    this.el.addEventListener('scroll', () => {
      const { scrollTop, scrollHeight, clientHeight } = this.el
      this.atEnd = scrollHeight - scrollTop - clientHeight < END_DISTANCE
    })
    // Before Obsidian's own handling, which would look for the full path in the vault.
    this.el.addEventListener('click', (event) => this.openLink(event), { capture: true })
  }

  render(): void {
    const { items } = this.conversation
    const ids = new Set(items.map(({ id }) => id))
    for (const [id, { el, owner }] of this.drawn) {
      if (ids.has(id)) continue
      if (owner) this.removeChild(owner)
      el.remove()
      this.drawn.delete(id)
    }
    for (const item of items) {
      if (this.threadPermission && (item.kind === 'thought' || item.kind === 'tool' || item.kind === 'plan')) continue
      this.draw(item)
    }
    this.drawProducts()
    this.follow()
  }

  /** Shows the end, unless the user is reading further up. */
  follow(): void {
    if (this.atEnd) this.el.scrollTop = this.el.scrollHeight
  }

  /** Once for all the replies drawn together, as each follow() lays the chat out again; still before the user can scroll. */
  private followSoon(): void {
    if (this.willFollow) return
    this.willFollow = true
    window.queueMicrotask(() => {
      this.willFollow = false
      this.follow()
    })
  }

  showEnd(): void {
    this.atEnd = true
    this.follow()
  }

  /** A message on its way to an agent that is being started, looking as it will among the items. */
  drawSent(parent: HTMLElement, { text, attachments }: ChatDraft): void {
    const el = parent.createDiv({ cls: 'ai-chat__item', attr: { 'data-kind': 'user' } })
    this.unfolded.delete(-1)
    this.fillUser(el, { id: -1, kind: 'user', text, attachments })
  }

  /** Below each reply what was made in it, once the reply is over. */
  private drawProducts(): void {
    const { items, phase } = this.conversation
    const turns = productsByTurn(items, (path) => vaultPathOf(path, this.vaultFolder, !Platform.isLinux))
    const lastId = items[items.length - 1]?.id
    const shown = phase.kind === 'working' ? turns.filter(({ after }) => after !== lastId) : turns
    const wanted = new Set(shown.map(({ after }) => after))
    for (const [after, { el }] of this.products) {
      if (wanted.has(after)) continue
      el.remove()
      this.products.delete(after)
    }
    for (const { after, products } of shown) {
      const drawn = JSON.stringify(products)
      const known = this.products.get(after)
      if (known?.drawn === drawn && known.el.previousElementSibling === this.drawn.get(after)?.el) continue
      known?.el.remove()
      const el = createDiv({ cls: 'ai-chat__products' })
      for (const product of products) {
        const again = product.times > 1 ? t('aiChat.product.again', 'Updated, version {count}', { count: product.times }) : ''
        productRow(el, this.app, product, [productKind(product), again].filter(Boolean).join(' · '))
      }
      this.drawn.get(after)?.el.after(el)
      this.products.set(after, { el, drawn })
    }
  }

  private get vaultFolder(): string | undefined {
    return (this.app.vault.adapter as unknown as { getBasePath?(): string }).getBasePath?.()
  }

  private draw(item: ChatItem): void {
    const known = this.drawn.get(item.id)
    if (known?.item === item) return
    // Text that is being written is added to its element, so that a selection further up stays.
    if (known?.owner && item.kind === 'reply') {
      known.item = item
      this.renderReply(known, item.text)
      return
    }
    const el = this.itemsEl.createDiv({ cls: 'ai-chat__item', attr: { 'data-kind': item.kind } })
    const next: Drawn = { item, el }
    this.fill(next, item)
    if (known) {
      if (known.owner) this.removeChild(known.owner)
      known.el.replaceWith(el)
    }
    this.drawn.set(item.id, next)
  }

  private fill(drawn: Drawn, item: ChatItem): void {
    const { el } = drawn
    switch (item.kind) {
      case 'user':
        this.fillUser(el, item)
        break
      case 'reply':
        drawn.owner = this.addChild(new Component())
        el.createDiv({ cls: 'ai-chat__reply markdown-rendered' })
        copyButton(el.createDiv({ cls: 'ai-chat__item-actions' }), () => (drawn.item.kind === 'reply' ? this.split(drawn.item.text).text : ''))
        this.renderReply(drawn, item.text)
        break
      case 'image':
        image(el, item)
        break
      case 'thought':
        this.fold(el, item.id, 'ai-chat__thought', (summary) => {
          createIconSpan(summary, 'brain')
          summary.createSpan({ text: t('aiChat.thinking', 'Thinking') })
          createIconSpan(summary, 'chevron-right', 'ai-chat__fold-mark')
        }, (body) => body.createDiv({ cls: 'ai-chat__plain', text: item.text }))
        break
      case 'tool':
        this.fillTool(el, item)
        break
      case 'plan':
        fillPlan(el, item.entries)
        break
      case 'permission':
        this.fillPermission(el, item)
        break
      case 'notice':
        el.createDiv({ cls: `ai-chat__notice is-${item.tone}`, text: item.text })
        break
    }
  }

  private fillUser(el: HTMLElement, item: Extract<ChatItem, { kind: 'user' }>): void {
    if (item.attachments.length > 0) {
      const list = el.createDiv({ cls: 'ai-chat__attachments' })
      for (const attachment of item.attachments) attachmentPreview(list.createDiv(), attachment)
    }
    if (!item.text) return
    const text = el.createDiv({ cls: 'ai-chat__user-text', text: item.text })
    // The instructions a task starts with can be pages long.
    if (this.unfolded.has(item.id) || (item.text.length < 600 && item.text.split('\n').length < 12)) return
    text.addClass('is-clamped')
    const more = textButton(el, t('aiChat.showAll', 'Show all'), () => {
      this.unfolded.add(item.id)
      text.removeClass('is-clamped')
      more.remove()
    }, 'ai-chat__show-all')
  }

  private renderReply(drawn: Drawn, text: string): void {
    const body = drawn.el.querySelector('.ai-chat__reply')
    if (!body) return
    const { text: shown, blocks } = this.split(text)
    this.renderBlocks(drawn, blocks)
    const before = drawn.owner
    const owner = this.addChild(new Component())
    drawn.owner = owner
    const next = createDiv()
    void MarkdownRenderer.render(this.app, safeMarkdown(shown), next, '', owner).then(() => {
      if (before) this.removeChild(before)
      // A later text is being rendered, or the item is gone.
      if (drawn.owner !== owner) return
      removeMarks(next)
      for (const pre of Array.from(next.querySelectorAll('pre'))) {
        // Obsidian's own copy button only works in a note.
        pre.querySelector('.copy-code-button')?.remove()
        pre.addClass('ai-chat__code')
        copyButton(pre, () => pre.querySelector('code')?.textContent ?? '')
        this.terminalButton(pre)
      }
      body.replaceChildren(...Array.from(next.childNodes))
      this.followSoon()
    })
  }

  /** Terminals turned out to work here after some of it was drawn. */
  offerTerminal(toTerminal: (command: string) => void): void {
    this.toTerminal = toTerminal
    for (const pre of Array.from(this.itemsEl.querySelectorAll<HTMLElement>('.ai-chat__code'))) this.terminalButton(pre)
  }

  private terminalButton(pre: HTMLElement): void {
    const { toTerminal } = this
    const code = pre.querySelector('code')
    if (!toTerminal || !code || !Array.from(code.classList).some((name) => COMMAND_LANGUAGES.has(name))) return
    const command = commandOf(code)
    if (command === '') return
    pre.addClass('has-command')
    const button = iconButton(pre, 'square-terminal', t('aiChat.toTerminalHint', 'Put in the terminal. Enter runs it.'), () => toTerminal(command))
    button.addClass('ai-chat__to-terminal')
    button.createSpan({ text: t('aiChat.toTerminal', 'Put in terminal') })
  }

  private split(text: string): ReturnType<typeof splitReply> {
    return this.drawBlock ? splitReply(text) : { text, blocks: [] }
  }

  private renderBlocks({ el, item }: Drawn, blocks: readonly ReplyBlock[]): void {
    const drawn = Array.from(el.querySelectorAll('.ai-chat__block'))
    if (!this.drawBlock || drawn.length === blocks.length) return
    drawn.forEach((block) => block.remove())
    for (const { item: of, block, id } of replyBlocksOf(this.conversation.items)) {
      if (of === item) this.drawBlock(el.createDiv({ cls: 'ai-chat__block' }), block, id)
    }
  }

  private fillTool(el: HTMLElement, item: Extract<ChatItem, { kind: 'tool' }>): void {
    const { content, input } = item
    const inputText = content.length > 0 || input === undefined || input === null ? '' : typeof input === 'string' ? input : JSON.stringify(input, null, 2)
    const hasBody = content.length > 0 || (inputText !== '' && inputText !== '{}')
    this.fold(
      el,
      item.id,
      'ai-chat__tool',
      (summary) => {
        createIconSpan(summary, TOOL_ICONS[item.toolKind] ?? 'wrench')
        summary.createSpan({ cls: 'ai-chat__tool-title', text: toolTitle(item.title), attr: { title: item.title } })
        createIconSpan(summary, STATUS_ICONS[item.status], `ai-chat__tool-status is-${item.status}`)
      },
      hasBody
        ? (body) => {
            if (content.length > 0) toolContent(body, content)
            else body.createEl('pre', { text: inputText })
          }
        : undefined,
    )
  }

  /** A row that opens; it stays open when the item is drawn again. */
  private fold(
    parent: HTMLElement,
    id: number,
    cls: string,
    fillSummary: (summary: HTMLElement) => void,
    fillBody?: (body: HTMLElement) => void,
  ): void {
    if (!fillBody) {
      fillSummary(parent.createDiv({ cls: `${cls} ai-chat__fold-summary` }))
      return
    }
    const details = parent.createEl('details', { cls })
    details.open = this.unfolded.has(id)
    fillSummary(details.createEl('summary', { cls: 'ai-chat__fold-summary' }))
    fillBody(details.createDiv({ cls: 'ai-chat__fold-body' }))
    details.addEventListener('toggle', () => {
      if (details.open) this.unfolded.add(id)
      else this.unfolded.delete(id)
    })
  }

  private fillPermission(el: HTMLElement, item: Extract<ChatItem, { kind: 'permission' }>): void {
    const card = el.createDiv({ cls: 'ai-chat__card ai-chat__permission' })
    if (this.threadPermission && item.answer === undefined) return this.threadPermission(card, item)
    const title = card.createDiv({ cls: 'ai-chat__card-title' })
    createIconSpan(title, 'shield')
    title.createSpan({ text: t('aiChat.permission.title', 'Allow this?') })
    card.createDiv({ cls: 'ai-chat__card-subject', text: toolTitle(item.title) })
    if (item.content.length > 0) toolContent(card.createDiv({ cls: 'ai-chat__card-detail' }), item.content)
    if (item.answer !== undefined) {
      const chosen = item.options.find(({ optionId }) => optionId === item.answer)
      card.createDiv({
        cls: 'ai-chat__card-answer',
        text: chosen ? permissionText(chosen, item.options) : t('aiChat.permission.gone', 'Not answered'),
      })
      return
    }
    const buttons = card.createDiv({ cls: 'ai-chat__card-buttons' })
    const primary = item.options.find(({ kind }) => kind === 'allow_once')
    for (const option of item.options) {
      textButton(
        buttons,
        permissionText(option, item.options),
        () => this.conversation.answer(item.id, option.optionId),
        option === primary ? 'mod-cta' : option.kind.startsWith('reject') ? 'ai-chat__quiet-button' : '',
      )
    }
  }

  private openLink(event: MouseEvent): void {
    const target = event.target as Partial<Element> | null
    const link = typeof target?.closest === 'function' ? target.closest('a') : null
    if (!link) return
    const path = vaultPathOfLink(link.getAttribute('data-href') ?? link.getAttribute('href') ?? '', this.vaultFolder, !Platform.isLinux)
    if (path === null) return
    const file = this.app.metadataCache.getFirstLinkpathDest(path, '')
    if (!file) return
    event.preventDefault()
    event.stopPropagation()
    void this.app.workspace.getLeaf(Keymap.isModEvent(event)).openFile(file)
  }
}

export function attachmentPreview(el: HTMLElement, attachment: ChatAttachment): void {
  el.addClass('ai-chat__attachment')
  if (attachment.kind === 'image') {
    el.addClass('is-image')
    el.createEl('img', { attr: { src: `data:${attachment.mimeType};base64,${attachment.data}`, alt: attachment.name } })
    return
  }
  createIconSpan(el, attachment.folder ? 'folder' : 'file-text')
  el.createSpan({ cls: 'ai-chat__attachment-name', text: attachment.name, attr: { title: attachment.path } })
}

function image(parent: HTMLElement, { mimeType, data }: { mimeType: string; data: string }): void {
  parent.createEl('img', { cls: 'ai-chat__image', attr: { src: `data:${mimeType};base64,${data}`, alt: '' } })
}

function toolContent(parent: HTMLElement, content: readonly ToolCallContent[]): void {
  for (const part of content) {
    if (part.type === 'diff') {
      parent.createDiv({ cls: 'ai-chat__diff-path', text: part.path })
      const pre = parent.createEl('pre', { cls: 'ai-chat__diff' })
      for (const { kind, text } of lineDiff(part.oldText ?? '', part.newText)) {
        pre.createDiv({ cls: `is-${kind}`, text: text || ' ' })
      }
    } else if (part.type === 'content' && part.content.type === 'text') {
      parent.createEl('pre', { text: part.content.text })
    } else if (part.type === 'content' && part.content.type === 'image') {
      image(parent, part.content)
    }
  }
}

function fillPlan(el: HTMLElement, entries: readonly PlanEntry[]): void {
  const plan = el.createDiv({ cls: 'ai-chat__plan' })
  for (const { status, content } of entries) {
    const row = plan.createDiv({ cls: `ai-chat__plan-entry is-${status}` })
    createIconSpan(row, PLAN_ICONS[status])
    row.createSpan({ text: content })
  }
}

/** "Claude is working", under what was said. */
export function workingRow(parent: HTMLElement, conversation: ChatConversation): void {
  const row = parent.createDiv({ cls: 'ai-chat__working', attr: { role: 'status' } })
  workingDots(row)
  const agent = chatAgentName(conversation.host)
  row.createSpan({
    text:
      conversation.phase.kind === 'working'
        ? t('aiChat.working', '{agent} is working', { agent })
        : t('aiChat.opening', 'Starting {agent}', { agent }),
  })
}

