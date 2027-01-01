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

export function actionButton(parent: HTMLElement, cls: string, text: string, run: () => void): HTMLButtonElement {
  const control = button(parent, cls, text)
  control.onclick = event => {
    if (event.detail > 1 || control.disabled || !control.isConnected || control.closest('[hidden]')) return
    if (control === control.ownerDocument.activeElement) {
      const context = control.closest('.tc-threads__row, .tc-threads__detail')
      context?.querySelector<HTMLElement>('.tc-threads__open, .tc-threads__back')?.focus({ preventScroll: true })
    }
    control.disabled = true
    run()
  }
  return control
}

export function showQuestion(parent: HTMLElement, question: Question, choose?: (option: string) => void): void {
  parent.createDiv({ cls: 'tc-threads__question', text: question.question })
  if (!choose) return
  const choices = parent.createDiv({
    cls: 'tc-threads__choices', attr: { role: 'group', 'aria-label': question.question },
  })
  for (const option of question.options) {
    const choice = actionButton(choices, 'choice', option, () => {
      choices.querySelectorAll('button').forEach(el => { el.disabled = true })
      choose(option)
    })
    if (option === question.recommend) choice.classList.add('mod-cta')
  }
}

const icons: Record<Group, string> = {
  waiting: 'circle-help', pinned: 'pin', working: 'clock', resting: 'circle', closed: 'circle-check',
}

function statusLabel(group: Group, thread: PanelThread): string {
  return group === 'pinned' && thread.activity === 'working'
    ? `${label(group)} · ${label('working')}` : label(group)
}

function drawRow<T extends PanelThread>(
  parent: HTMLElement, group: Group, thread: T, now: number, actions: ThreadActions<T>,
): HTMLButtonElement {
  const row = parent.createDiv('tc-threads__row')
  const { name, updatedAt } = thread.chat
  const open = button(row, 'open', '')
  const working = group === 'pinned' && thread.activity === 'working'
  const state = working ? 'working' : group
  setIcon(open.createSpan({ cls: `tc-threads__icon is-${state}`, attr: { 'aria-hidden': 'true' } }), icons[state])
  open.createSpan({ cls: 'tc-threads__name', text: name })
  open.createSpan({ cls: 'tc-threads__time', text: lastActive(updatedAt, now) })
  const questions = group === 'waiting' ? thread.pendingQuestions : []
  const summary = thread.summary || (questions.length ? '' : t('threadPanel.unavailable'))
  open.title = [name, statusLabel(group, thread), summary].filter(Boolean).join('\n')
  const description = [working && label('working'), summary].filter(Boolean).join(' · ')
  if (description) open.createSpan({ cls: 'tc-threads__sr-only', text: description })
  const { answer, resolve: onResolve } = actions
  for (const question of questions) {
    showQuestion(row, question, answer && (option => answer(thread, question, option)))
  }
  if (onResolve && (group === 'pinned' || group === 'resting')) {
    const resolve = actionButton(row, 'resolve', t('threadPanel.resolve'), () => onResolve(thread))
    resolve.setAttribute('aria-label', `${resolve.textContent} · ${name}`)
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
  const feedback = panel.createDiv({ cls: 'tc-threads__feedback', attr: { role: 'status' } })
  const list = panel.createDiv('tc-threads__list')
  const sections = new Map<Group, HTMLDetailsElement>()
  const rows = new Map<string, { open: HTMLButtonElement; group: Group; thread: T }>()
  let selected: {
    key: string; detail: HTMLElement; bar: HTMLElement; back: HTMLButtonElement
    title: HTMLElement; status: HTMLElement; summary: HTMLElement; slot: HTMLElement
  } | undefined
  let unmount: (() => void) | undefined
  let busy = false

  function syncButtons(): void {
    panel.querySelectorAll<HTMLButtonElement>('.tc-threads__choice, .tc-threads__pin, .tc-threads__resolve').forEach(el => {
      el.disabled = busy || !message.hidden
    })
  }

  function actionStatus(text: string, pending: boolean): void {
    feedback.textContent = text
    busy = pending
    syncButtons()
  }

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
    const { bar, back } = selected
    const active = panel.ownerDocument.activeElement
    const restore = active !== back && selected.detail.contains(active)
    const focusedPin = active?.classList.contains('tc-threads__pin')
    for (const el of Array.from(bar.children)) if (el !== back) el.remove()
    const { pin: onPin, resolve: onResolve } = actions
    let pin: HTMLButtonElement | undefined
    if (onPin && group !== 'closed') {
      const pinned = thread.pinnedAt !== undefined
      const text = t(pinned ? 'projectScreen.menu.unpin' : 'projectScreen.menu.pin')
      pin = actionButton(bar, 'pin', text, () => onPin(thread, !pinned))
      setIcon(pin.createSpan(), pinned ? 'pin-off' : 'pin')
    }
    if (onResolve && group !== 'closed' && group !== 'waiting') {
      actionButton(bar, 'resolve', t('threadPanel.resolve'), () => onResolve(thread))
    }
    if (restore) (focusedPin && pin && !busy ? pin : back).focus({ preventScroll: true })
    selected.title.textContent = thread.chat.name
    selected.status.textContent = statusLabel(group, thread)
    const summary = thread.summary ?? ''
    if (selected.summary.textContent !== summary) selected.summary.textContent = summary
    unmount?.()
    unmount = actions.mountConversation(selected.slot, thread)
    if (busy) syncButtons()
  }

  function addThread(section: HTMLElement, group: Group, thread: T, now: number): void {
    const open = drawRow(section, group, thread, now, actions)
    const key = keyOf(thread)
    rows.set(key, { open, thread, group })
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
      selected = {
        key, detail, bar, back, title: detail.createDiv('tc-threads__title'),
        status: detail.createDiv('tc-threads__status'), summary: detail.createDiv('tc-threads__summary'),
        slot: detail.createDiv('tc-threads__slot'),
      }
      back.focus()
      refreshDetail()
    }
  }

  function update(threads: ThreadList<T>): void {
    message.hidden = true
    message.textContent = ''
    const active = panel.ownerDocument.activeElement
    const focused = Array.from(rows).find(([, row]) => row.open.parentElement?.contains(active))?.[0]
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
      if (group === 'closed' && !rows.size) {
        list.createDiv({
          cls: 'tc-threads__empty',
          text: t('threadPanel.noActive', 'There are no threads in progress.'),
        })
      }
      const section = list.createEl('details', { cls: `tc-threads__${group}` })
      section.open = sections.get(group)?.open ?? group !== 'closed'
      sections.set(group, section)
      const count = group === 'waiting' ? threads.waiting : items.length
      const summary = section.createEl('summary')
      const heading = summary.createSpan({ cls: 'tc-threads__heading', text: label(group) })
      heading.createSpan({ cls: 'tc-threads__sr-only', text: ' · ' })
      heading.createSpan({ cls: 'tc-threads__count', text: String(count) })
      if (group === 'closed') {
        setIcon(summary.createSpan({ cls: 'tc-threads__arrow', attr: { 'aria-hidden': 'true' } }), 'chevron-right')
      }
      for (const thread of items) addThread(section, group, thread, now)
    }
    if (!rows.size) list.createDiv({ cls: 'tc-threads__empty', text: t('threadPanel.empty') })
    list.scrollTop = scroll
    if (focused) focusRow(focused, { preventScroll: true })
    if (heading) (sections.get(heading)?.querySelector('summary') ?? list).focus({ preventScroll: true })
    refreshDetail()
    if (busy) syncButtons()
  }

  function fail(): void {
    unmount?.()
    unmount = undefined
    message.hidden = false
    message.textContent = t('threadPanel.loadFailed')
    for (const { open } of rows.values()) open.setAttribute('aria-disabled', 'true')
    syncButtons()
  }

  list.tabIndex = -1
  if (initial) update(initial)
  else message.textContent = t('aiChat.loading')
  return Object.assign(() => {
    close()
    panel.remove()
  }, { update, fail, actionStatus, syncButtons })
}
