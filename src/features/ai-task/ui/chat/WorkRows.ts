import type { ToolCallContent, ToolKind } from '@agentclientprotocol/sdk'
import { wasStopped, type ChatItem, type ChatToolStatus } from '@/features/ai-task/chat/ChatTranscript'
import type { Step, Tool, Work } from '@/features/ai-task/chat/workGroups'
import { toolTitle } from '@/features/ai-task/chat/chatWording'
import { t } from '@/i18n'
import { applyIcon, createIconSpan } from '@/ui/icons'
import { lineDiff } from './lineDiff'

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

export function image(parent: HTMLElement, { mimeType, data }: { mimeType: string; data: string }): void {
  parent.createEl('img', { cls: 'ai-chat__image', attr: { src: `data:${mimeType};base64,${data}`, alt: '' } })
}

export function toolContent(parent: HTMLElement, content: readonly ToolCallContent[]): void {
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

function fileOf(tool: Tool): string {
  const input = tool.input as { file_path?: unknown; path?: unknown } | undefined
  const path = input?.file_path ?? input?.path ?? tool.content.find(part => part.type === 'diff')?.path
  const name = typeof path === 'string' ? path : /^(?:read|edit|write)\s+(?:file\s+)?(.+)$/iu.exec(tool.title)?.[1]
  return name?.replace(/^['"`]|['"`]$/gu, '').split(/[\\/]/u).pop() ?? ''
}

function title(step: Step, active: boolean): string {
  if (step.kind === 'reply') return step.text
  if (step.kind === 'thought' || (step.toolKind === 'think' && !step.title.trim())) return active ? t('aiChat.work.thinking') : t('aiChat.work.thought')
  if (step.toolKind === 'read' || step.toolKind === 'edit') {
    const file = fileOf(step)
    if (file) {
      if (step.toolKind === 'read') return active ? t('aiChat.work.reading', 'Reading {file}…', { file }) : t('aiChat.work.read', 'Read {file}', { file })
      return active ? t('aiChat.work.writing', 'Writing {file}…', { file }) : t('aiChat.work.write', 'Write {file}', { file })
    }
  }
  if (active) {
    if (step.toolKind === 'execute') return t('aiChat.work.running')
    if (step.toolKind === 'search') return t('aiChat.work.searching')
    if (step.toolKind === 'fetch') return t('aiChat.work.fetching')
  }
  return toolTitle(step.title) || t(active ? 'aiChat.work.busy' : 'aiChat.work.step')
}

function label(group: Work): string {
  if (group.active) return title(group.items[group.items.length - 1], true)
  const count = group.items.filter(item => item.kind === 'tool').length
  if (!count) return group.items.some(item => item.kind === 'thought') ? t('aiChat.work.thought') : t('aiChat.work.note')
  return count === 1 ? t('aiChat.work.one') : t('aiChat.work.many', '{count} steps', { count })
}

function bodyOf(item: Step): ((el: HTMLElement) => void) | undefined {
  if (item.kind !== 'tool') return el => el.createDiv({ cls: 'ai-chat__plain', text: item.text })
  const { input, content } = item
  if (content.some(part => part.type === 'diff' || (part.type === 'content' &&
    (part.content.type === 'image' || (part.content.type === 'text' && part.content.text.trim()))))) {
    return el => toolContent(el, content)
  }
  const text = typeof input === 'string' ? input : input == null ? '' : JSON.stringify(input, null, 2)
  if (text?.trim() && text !== '{}') return el => el.createEl('pre', { text })
}

/** Insert new rows around the ones already in place, preserving focus and selection. */
export function arrange(parent: HTMLElement, rows: HTMLElement[]): void {
  const wanted = new Set(rows)
  for (const child of Array.from(parent.children)) if (!wanted.has(child as HTMLElement)) child.remove()
  let next = parent.firstElementChild
  for (const row of rows) {
    if (row !== next) parent.insertBefore(row, next)
    else next = next.nextElementSibling
  }
}

interface Fold {
  el: HTMLElement
  details: HTMLDetailsElement
  summary: HTMLElement
  icon: HTMLElement
  label: HTMLElement
  list: HTMLElement
}

function fold(): Fold {
  const el = createDiv({ cls: 'ai-chat__item' })
  const details = el.createEl('details', { cls: 'ai-chat__work' })
  const summary = details.createEl('summary', { cls: 'ai-chat__fold-summary' })
  const icon = createIconSpan(summary, 'check', 'ai-chat__work-check')
  const label = summary.createSpan({ cls: 'ai-chat__work-label', attr: { 'aria-live': 'off' } })
  createIconSpan(summary, 'chevron-right', 'ai-chat__fold-mark')
  const list = details.createDiv({ cls: 'ai-chat__fold-body' })
  return { el, details, summary, icon, label, list }
}

interface Entry { item: Step; el: HTMLElement }

function stepRow(item: Step, known?: Entry): Entry {
  if (known?.item === item) return known
  const body = bodyOf(item)
  const cls = item.kind === 'tool' ? 'ai-chat__tool' : 'ai-chat__thought'
  const row = known && (known.el.tagName === 'DETAILS') === !!body ? known.el : body ? createEl('details') : createDiv()
  row.addClass(cls)
  const summary = body ? row.querySelector('summary') ?? row.createEl('summary') : row
  summary.addClass('ai-chat__fold-summary')
  summary.empty()
  createIconSpan(summary, item.kind === 'tool' ? TOOL_ICONS[item.toolKind] ?? 'wrench' : item.kind === 'thought' ? 'brain' : 'message-square')
  const text = title(item, false)
  summary.createSpan({ cls: 'ai-chat__tool-title', text, attr: { title: item.kind === 'tool' ? item.title : text } })
  if (item.kind === 'tool') {
    if (item.status === 'failed') summary.createSpan({
      cls: wasStopped(item) ? 'ai-chat__tool-status' : 'ai-chat__tool-status is-failed',
      text: wasStopped(item) ? t('aiChat.work.stopped') : t('aiChat.work.failed'),
    })
    else createIconSpan(summary, STATUS_ICONS[item.status], 'ai-chat__tool-status is-' + item.status)
  } else createIconSpan(summary, 'chevron-right', 'ai-chat__fold-mark')
  if (body) {
    row.querySelector('.ai-chat__fold-body')?.remove()
    body(row.createDiv({ cls: 'ai-chat__fold-body' }))
  }
  return { item, el: row }
}

/** Reuse a fold by its members, even when a progress note becomes a separate answer. */
export class WorkRows {
  private folds = new Map<number, Fold>()
  private steps = new Map<number, Entry>()
  private failures = new Map<number, Entry>()

  constructor(private readonly reading?: WorkReading) {}

  render(groups: Work[]): Map<Work, HTMLElement> {
    const folds = new Map<number, Fold>()
    const steps = new Map<number, Entry>()
    const failures = new Map<number, Entry>()
    const rendered = new Map<Work, HTMLElement>()
    const used = new Set<Fold>()
    for (const group of groups) {
      const previous = group.items.map(item => this.folds.get(item.id))
      const row = previous.find(old => old && !used.has(old) && old.el.contains(old.el.ownerDocument.activeElement))
        ?? previous.find(old => old && !used.has(old)) ?? fold()
      used.add(row)
      if (previous.some(old => old?.details.open)) {
        row.details.open = true
        if (previous.some(old => old?.details.open && this.reading?.isResumed(old.details))) {
          this.reading?.keepResumed(row.details)
        }
      }
      row.summary.toggleClass('ai-chat__working', group.active)
      const text = label(group)
      const failed = group.failures.length > 0
      const icon = failed ? 'triangle-alert' : 'check'
      if (row.icon.dataset.icon !== icon) applyIcon(row.icon, icon)
      row.icon.toggleClass('is-failed', failed)
      if (failed) row.summary.setAttribute('aria-label', t('aiChat.work.withFailure', '{label}, includes a failure', { label: text }))
      else row.summary.removeAttribute('aria-label')
      if (row.label.textContent !== text) row.label.textContent = text
      arrange(row.list, group.items.map(item => {
        folds.set(item.id, row)
        const entry = stepRow(item, this.steps.get(item.id))
        steps.set(item.id, entry)
        return entry.el
      }))
      arrange(row.el, [row.details, ...group.failures.map(item => {
        const entry = stepRow(item, this.failures.get(item.id))
        entry.el.addClass('ai-chat__failure')
        failures.set(item.id, entry)
        return entry.el
      })])
      rendered.set(group, row.el)
    }
    this.folds = folds
    this.steps = steps
    this.failures = failures
    return rendered
  }
}

/** An open fold pauses following until a send or a new question needs attention. */
export class WorkReading {
  private readonly resumed = new WeakSet<Element>()
  private question?: ChatItem | true
  private readonly selector = '.ai-chat__work[open], .ai-chat__failure[open]'

  constructor(private readonly pane: HTMLElement) {
    pane.addEventListener('toggle', event => {
      const el = event.target as HTMLDetailsElement
      if (!el.open) this.resumed.delete(el)
    }, true)
  }

  resume(): void {
    this.pane.querySelectorAll(this.selector).forEach(el => this.resumed.add(el))
  }

  isResumed(el: Element): boolean {
    return this.resumed.has(el)
  }

  keepResumed(el: Element): void {
    this.resumed.add(el)
  }

  newQuestion(items: readonly ChatItem[], waiting = false): boolean {
    const question = items.find(item => item.kind === 'permission' && item.answer === undefined) ?? (waiting || undefined)
    const arrived = !!question && question !== this.question
    this.question = question
    if (arrived) this.resume()
    return arrived
  }

  paused(): boolean {
    const opened = this.pane.querySelectorAll(this.selector)
    if (!opened.length) return false
    const viewport = this.pane.getBoundingClientRect()
    return Array.from(opened).some(el => {
      if (this.resumed.has(el)) return false
      const rect = el.getBoundingClientRect()
      return rect.bottom > viewport.top && rect.top < viewport.bottom
    })
  }
}

/** Keep the first visible row at its old offset, even in browsers without scroll anchoring. */
export function readingPosition(pane: HTMLElement, following: boolean): (() => void) | undefined {
  if (following) return
  const viewport = pane.getBoundingClientRect()
  const visible: { el: Element; top: number }[] = []
  for (const el of Array.from(pane.querySelectorAll('.ai-chat__items > *, .ai-chat__work[open] > .ai-chat__fold-body > *'))) {
    const { top, bottom } = el.getBoundingClientRect()
    if (top < viewport.top && el.querySelector(':scope > .ai-chat__work[open] > .ai-chat__fold-body')) continue
    if (top >= viewport.bottom) break
    if (bottom > viewport.top && bottom > top) visible.push({ el, top })
  }
  return () => {
    for (const { el, top } of visible) {
      if (!pane.contains(el)) continue
      const delta = el.getBoundingClientRect().top - top
      if (delta) pane.scrollTop += delta
      break
    }
  }
}
