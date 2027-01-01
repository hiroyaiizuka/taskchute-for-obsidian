import { setIcon } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'
import { THREAD_GROUPS as groups, type ThreadGroup as Group } from './projectThreads'
import type { ThreadRow } from './threadList'
import type { ThreadQuestion as Question } from './threadQuestions'

type Chat = ThreadRow['chat']

export interface PanelThread extends Pick<ThreadRow, 'activity' | 'pinnedAt' | 'questions' | 'summary' | 'pendingQuestions'> {
  readonly chat: Readonly<Pick<Chat, 'id' | 'host' | 'name' | 'updatedAt'> & Partial<Pick<Chat, 'startedAt' | 'task' | 'role'>>>
}

interface ThreadList<T> {
  readonly waiting: number
  readonly groups: Readonly<Record<Group, readonly T[]>>
}

interface ThreadActions<T> {
  readonly answer?: (thread: T, question: Question, option: string) => void
  readonly pin?: (thread: T, pinned: boolean) => void
  readonly resolve?: (thread: T) => void
  readonly mountConversation: (slot: HTMLElement, thread: T) => () => void
}

function label(group: Group): string {
  switch (group) {
    case 'waiting': return t('bot.waiting')
    case 'pinned': return t('projectScreen.materials.pinned')
    default: return t(`threadPanel.${group}`)
  }
}

function lastActive(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return t('threadPanel.now')
  if (minutes < 60) return t('logView.restore.minutesAgo', undefined, { count: minutes })
  if (minutes < 1440) return t('logView.restore.hoursAgo', undefined, { count: Math.floor(minutes / 60) })
  return new Date(at).toLocaleDateString(getCurrentLocale(), { month: 'short', day: 'numeric' })
}

function button(parent: HTMLElement, cls: string, text: string): HTMLButtonElement {
  return parent.createEl('button', { cls: `tc-threads__${cls}`, text, attr: { type: 'button' } })
}

function showQuestion(parent: HTMLElement, question: Question, choose?: (option: string) => void): void {
  parent.createDiv({ cls: 'tc-threads__question', text: question.question })
  if (!choose) return
  const choices = parent.createDiv({
    cls: 'tc-threads__choices', attr: { role: 'group', 'aria-label': question.question },
  })
  for (const option of question.options) {
    const choice = button(choices, 'choice', option)
    if (option === question.recommend) choice.classList.add('mod-cta')
    choice.onclick = () => {
      if (choice.disabled || !choice.isConnected || choice.closest('[hidden]')) return
      choices.querySelectorAll('button').forEach(el => { el.disabled = true })
      choose(option)
    }
  }
}

function drawRow<T extends PanelThread>(
  parent: HTMLElement, group: Group, thread: T, now: number, actions: ThreadActions<T>,
): HTMLButtonElement {
  const row = parent.createDiv('tc-threads__row')
  const { name, updatedAt } = thread.chat
  const open = button(row, 'open', '')
  open.title = name
  open.createSpan({ cls: 'tc-threads__name', text: name })
  open.createSpan({ cls: 'tc-threads__time', text: lastActive(updatedAt, now) })
  if (group === 'pinned' && thread.activity === 'working') {
    open.createSpan({ cls: 'tc-threads__activity', text: label('working') })
  }
  const questions = group === 'waiting' ? thread.pendingQuestions : []
  if (thread.summary || !questions.length) {
    const summary = thread.summary || t('threadPanel.unavailable')
    open.createSpan({ cls: 'tc-threads__summary', text: summary, attr: { title: summary } })
  }
  const { answer, resolve: onResolve } = actions
  for (const question of questions) {
    showQuestion(row, question, answer && (option => answer(thread, question, option)))
  }
  if (onResolve && (group === 'pinned' || group === 'resting')) {
    const resolve = button(row, 'resolve', t('threadPanel.resolve'))
    resolve.setAttribute('aria-label', `${resolve.textContent} · ${name}`)
    resolve.onclick = () => {
      if (resolve.disabled || !resolve.isConnected || resolve.closest('[hidden]')) return
      resolve.disabled = true
      onResolve(thread)
    }
  }
  return open
}

function keyOf({ chat }: PanelThread): string {
  return JSON.stringify([chat.id, chat.host, chat.startedAt, chat.task, chat.role])
}

export function mountThreadPanel<T extends PanelThread>(
  parent: HTMLElement, initial: ThreadList<T> | undefined, actions: ThreadActions<T>,
) {
  const panel = parent.createDiv('tc-threads')
  panel.createDiv('tc-threads__header').createSpan({ text: t('threadPanel.title') })
  const message = panel.createDiv({ cls: 'tc-threads__message', attr: { role: 'status' } })
  const list = panel.createDiv('tc-threads__list')
  const sections = new Map<Group, HTMLDetailsElement>()
  const rows = new Map<string, { open: HTMLButtonElement; group: Group; thread: T }>()
  let selected: {
    key: string; detail: HTMLElement; title: HTMLElement; status: HTMLElement; slot: HTMLElement
  } | undefined
  let unmount: (() => void) | undefined

  function close(): void {
    unmount?.()
    unmount = undefined
    selected?.detail.remove()
    selected = undefined
    list.hidden = false
  }

  function focusRow(key: string, options?: FocusOptions): void {
    const row = rows.get(key)
    if (row) {
      const section = sections.get(row.group)
      if (section) section.open = true
      row.open.focus(options)
    } else {
      list.focus(options)
    }
  }

  function refreshDetail(): void {
    if (!selected) return
    const row = rows.get(selected.key)
    if (!row) {
      const focused = selected.detail.contains(panel.ownerDocument.activeElement)
      close()
      if (focused) list.focus({ preventScroll: true })
      return
    }
    const { thread, group } = row
    selected.title.textContent = thread.chat.name
    selected.status.textContent = group === 'pinned' && thread.activity === 'working'
      ? `${label(group)} · ${label('working')}` : label(group)
    unmount?.()
    unmount = actions.mountConversation(selected.slot, thread)
  }

  function addThread(section: HTMLElement, group: Group, thread: T, now: number): void {
    const open = drawRow(section, group, thread, now, actions)
    const key = keyOf(thread)
    rows.set(key, { open, thread, group })
    let pinRequested = false
    open.onclick = () => {
      if (!open.isConnected || list.hidden || !message.hidden) return
      list.hidden = true
      const detail = panel.createDiv('tc-threads__detail')
      const bar = detail.createDiv('tc-threads__bar')
      const back = button(bar, 'back', t('threadPanel.back'))
      back.onclick = () => {
        if (!back.isConnected) return
        close()
        focusRow(key)
      }
      const onPin = actions.pin
      if (onPin && group !== 'closed') {
        const pinned = thread.pinnedAt !== undefined
        const pin = button(bar, 'pin', pinned ? t('projectScreen.menu.unpin') : t('projectScreen.menu.pin'))
        setIcon(pin.createSpan(), pinned ? 'pin-off' : 'pin')
        pin.disabled = pinRequested
        pin.onclick = () => {
          if (pinRequested || !pin.isConnected) return
          pinRequested = true
          pin.disabled = true
          onPin(thread, !pinned)
        }
      }
      selected = {
        key, detail, title: detail.createDiv('tc-threads__title'),
        status: detail.createDiv('tc-threads__status'), slot: detail.createDiv('tc-threads__slot'),
      }
      back.focus()
      refreshDetail()
    }
  }

  function update(threads: ThreadList<T>): void {
    message.hidden = true
    message.textContent = ''
    const active = panel.ownerDocument.activeElement
    const focused = Array.from(rows).find(([, row]) => row.open === active)?.[0]
    const heading = Array.from(sections).find(([, section]) => section.firstElementChild === active)?.[0]
    const scroll = list.scrollTop
    list.replaceChildren()
    rows.clear()
    const now = Date.now()
    for (const group of groups) {
      const items = threads.groups[group]
      if (!items.length) {
        sections.delete(group)
        continue
      }
      const section = list.createEl('details', { cls: `tc-threads__${group}` })
      section.open = sections.get(group)?.open ?? group !== 'closed'
      sections.set(group, section)
      const count = group === 'waiting' ? threads.waiting : items.length
      const summary = section.createEl('summary', { text: `${label(group)} · ${count}` })
      if (group === 'closed') {
        summary.createSpan({ cls: 'tc-threads__expand', text: t('common.expand') })
        summary.createSpan({ cls: 'tc-threads__collapse', text: t('common.collapse') })
      }
      for (const thread of items) addThread(section, group, thread, now)
    }
    if (!rows.size) list.createDiv({ cls: 'tc-threads__empty', text: t('threadPanel.empty') })
    list.scrollTop = scroll
    if (focused) focusRow(focused, { preventScroll: true })
    if (heading) (sections.get(heading)?.querySelector('summary') ?? list).focus({ preventScroll: true })
    refreshDetail()
  }

  function fail(): void {
    unmount?.()
    unmount = undefined
    message.hidden = false
    message.textContent = t('threadPanel.loadFailed')
    for (const { open } of rows.values()) open.setAttribute('aria-disabled', 'true')
  }

  list.tabIndex = -1
  if (initial) update(initial)
  else message.textContent = t('aiChat.loading')
  return Object.assign(() => {
    close()
    panel.remove()
  }, { update, fail })
}
