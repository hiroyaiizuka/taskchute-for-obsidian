import { setIcon } from 'obsidian'
import { getCurrentLocale, t } from '@/i18n'

const groups = ['waiting', 'pinned', 'working', 'resting', 'closed'] as const
type Group = typeof groups[number]

interface Question {
  readonly runId: string
  readonly taskId: string
  readonly itemId: string
  readonly question: string
  readonly options: readonly string[]
  readonly recommend?: string
}

export interface PanelThread {
  readonly chat: Readonly<{ id: string; host: string; name: string; updatedAt: number }>
  readonly pinnedAt?: number
  readonly questions: number
  readonly summary?: string
  readonly pendingQuestions: readonly Question[]
}

interface ThreadList<T> {
  readonly waiting: number
  readonly groups: Readonly<Record<Group, readonly T[]>>
}

interface ThreadActions<T> {
  readonly answer: (thread: T, question: Question, option: string) => void
  readonly pin: (thread: T, pinned: boolean) => void
  readonly resolve: (thread: T) => void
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

function showQuestion(parent: HTMLElement, question: Question, choose: (option: string) => void): void {
  parent.createDiv({ cls: 'tc-threads__question', text: question.question })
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
  const questions = group === 'waiting' ? thread.pendingQuestions : []
  if (thread.summary || !questions.length) {
    const summary = thread.summary || t('threadPanel.unavailable')
    open.createSpan({ cls: 'tc-threads__summary', text: summary, attr: { title: summary } })
  }
  for (const question of questions) {
    showQuestion(row, question, option => actions.answer(thread, question, option))
  }
  if (group === 'pinned' || group === 'resting') {
    const resolve = button(row, 'resolve', t('threadPanel.resolve'))
    resolve.setAttribute('aria-label', `${resolve.textContent} · ${name}`)
    resolve.onclick = () => {
      if (resolve.disabled || !resolve.isConnected || resolve.closest('[hidden]')) return
      resolve.disabled = true
      actions.resolve(thread)
    }
  }
  return open
}

/** One project snapshot. Revalidate actions and supply fresh facts before allowing a retry. */
export function mountThreadPanel<T extends PanelThread>(
  parent: HTMLElement, threads: ThreadList<T>, actions: ThreadActions<T>,
): () => void {
  const panel = parent.createDiv('tc-threads')
  panel.createDiv('tc-threads__header').createSpan({ text: t('threadPanel.title') })
  const list = panel.createDiv('tc-threads__list')
  const now = Date.now()
  let unmount: (() => void) | undefined

  function close(): void {
    const release = unmount
    unmount = undefined
    release?.()
  }

  function addThread(section: HTMLElement, group: Group, thread: T): void {
    const open = drawRow(section, group, thread, now, actions)
    let pinRequested = false
    open.onclick = () => {
      if (!open.isConnected || list.hidden) return
      list.hidden = true
      const detail = panel.createDiv('tc-threads__detail')
      const bar = detail.createDiv('tc-threads__bar')
      const back = button(bar, 'back', t('threadPanel.back'))
      back.onclick = () => {
        if (!back.isConnected) return
        close()
        detail.remove()
        list.hidden = false
        open.focus()
      }
      if (group !== 'closed') {
        const pinned = thread.pinnedAt !== undefined
        const pin = button(bar, 'pin', pinned ? t('projectScreen.menu.unpin') : t('projectScreen.menu.pin'))
        setIcon(pin.createSpan(), pinned ? 'pin-off' : 'pin')
        pin.disabled = pinRequested
        pin.onclick = () => {
          if (pinRequested || !pin.isConnected) return
          pinRequested = true
          pin.disabled = true
          actions.pin(thread, !pinned)
        }
      }
      detail.createDiv({ cls: 'tc-threads__title', text: thread.chat.name })
      detail.createDiv({ cls: 'tc-threads__status', text: label(group) })
      back.focus()
      unmount = actions.mountConversation(detail.createDiv('tc-threads__slot'), thread)
    }
  }

  if (groups.every(group => !threads.groups[group].length)) {
    list.createDiv({ cls: 'tc-threads__empty', text: t('threadPanel.empty') })
  }
  for (const group of groups) {
    const rows = threads.groups[group]
    if (!rows.length) continue
    const section = list.createEl('details', { cls: `tc-threads__${group}` })
    section.open = group !== 'closed'
    const count = group === 'waiting' ? threads.waiting : rows.length
    const heading = section.createEl('summary', { text: `${label(group)} · ${count}` })
    if (group === 'closed') {
      heading.createSpan({ cls: 'tc-threads__expand', text: t('common.expand') })
      heading.createSpan({ cls: 'tc-threads__collapse', text: t('common.collapse') })
    }
    for (const thread of rows) addThread(section, group, thread)
  }

  return () => {
    close()
    panel.remove()
  }
}
