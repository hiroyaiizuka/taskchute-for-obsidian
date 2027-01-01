import type { ChatView, FixedThread } from '@/features/ai-task/ui/chat/ChatView'
import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { showConfirmModal, type ConfirmModalOptions } from '@/ui/modals/ConfirmModal'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { ChatMessages } from '@/features/ai-task/ui/chat/ChatMessages'
import { localChat } from '@/features/ai-task/ui/chat/LocalChat'
import { permissionText, toolTitle } from '@/features/ai-task/chat/chatWording'
import { actionButton, mountThreadPanel, showQuestion } from './ThreadPanel'
import { groupOf, THREAD_GROUPS } from './projectThreads'
import { applyThreadAction, readThreadItems, sameThreadAction, watchProjectThreads, type ThreadAction } from './threadFeed'
import type { ThreadList, ThreadRow } from './threadList'

type Permission = Extract<ChatItem, { kind: 'permission' }>
type Apply = (row: ThreadRow, action: ThreadAction, confirmation?: ConfirmModalOptions, valid?: () => boolean) => void

function showPermission(parent: HTMLElement, row: ThreadRow, item: Permission, apply: Apply): void {
  const card = parent.createDiv('tc-threads__permission')
  const title = toolTitle(item.title).trim()
  card.createDiv({ cls: 'tc-threads__question', text: title || t('aiChat.permission.title') })
  let known = !!title && item.content.length > 0
  for (const part of item.content) {
    if (part.type === 'diff') {
      if (!part.path.trim() || !(part.oldText?.trim() || part.newText?.trim())) known = false
      card.createEl('pre', { text: part.path + '\n' + (part.oldText ?? '') + '\n→\n' + part.newText })
    } else if (part.type === 'content' && part.content.type === 'text' && part.content.text.trim()) {
      card.createEl('pre', { text: part.content.text })
    } else known = false
  }
  if (!known) card.createDiv({ cls: 'tc-threads__empty', text: t('threadPanel.unknownOperation') })
  if (row.activity !== 'waiting') return
  const snapshot = JSON.stringify(item)
  const choices = card.createDiv('tc-threads__choices')
  for (const option of item.options) {
    const { kind, optionId } = option
    if (kind !== 'reject_once' && !(known && kind === 'allow_once')) continue
    if (!optionId.trim() || item.options.filter(o => o.optionId === optionId).length !== 1) continue
    const allow = kind === 'allow_once'
    const action = t(allow ? 'threadPanel.allowOnce' : 'aiChat.permission.reject')
    const detail = permissionText(option, item.options)
    const text = !detail || detail === t(allow ? 'aiChat.permission.allow' : 'aiChat.permission.reject')
      ? action : action + ' · ' + detail
    const valid = () => JSON.stringify(item) === snapshot
    actionButton(choices, 'choice', text, () => {
      if (valid()) apply(row, { kind: 'permission', item, optionId }, allow ? {
        title: t('aiChat.permission.title'), message: row.chat.name + '\n' + title, confirmText: text,
      } : undefined, valid)
    })
  }
}

export function mountProjectThreadPanel(slot: HTMLElement, plugin: TaskChutePluginLike, project: string,
  createChat?: (thread: FixedThread) => ChatView,
): () => void {
  if (!isAiTaskFeatureAvailable(plugin)) {
    const unavailable = slot.createDiv({ cls: 'tc-threads__empty', text: t('aiChat.unavailable') })
    return () => unavailable.remove()
  }
  let disposed = false
  let detail: { target: HTMLElement; row: ThreadRow; items?: readonly ChatItem[]; refresh(row: ThreadRow): void } | undefined
  let review: { target?: HTMLElement; row: ThreadRow; action: ThreadAction } | undefined
  let pending = false
  let waitingForList = false
  let feedback = ''

  async function act(row: ThreadRow, action: ThreadAction, confirmation?: ConfirmModalOptions, valid?: () => boolean) {
    if (disposed || pending || waitingForList) return
    let source = row
    pending = true
    feedback = ''
    panel.actionStatus(confirmation ? '' : t('threadPanel.applying'), true)
    try {
      if (confirmation) {
        review = { target: detail?.target, row, action }
        if (!await showConfirmModal(plugin.app, { ...confirmation, destructive: true, cancelText: t('common.cancel') })) return
        if (disposed || !review || review.target !== detail?.target ||
            (detail && (!detail.target.isConnected || detail.target.closest('[hidden]'))) ||
            (action.kind === 'permission' && !detail?.items?.includes(action.item)) ||
            (valid && !valid()) || !sameThreadAction(plugin, project, row, review.row)) {
          feedback = t('threadPanel.stale')
          return
        }
        source = review.row
        review = undefined
        panel.actionStatus(t('threadPanel.applying'), true)
      }
      waitingForList = true
      const result = await applyThreadAction(plugin, project, source, action)
      if (result !== 'saved') feedback = t(`threadPanel.${result}`)
      return result === 'saved'
    } catch {
      feedback = t('threadPanel.failed')
    } finally {
      review = undefined
      pending = false
      if (feedback) feedback = row.chat.name + ' · ' + feedback
      if (!disposed) panel.actionStatus(feedback || (waitingForList ? t('aiChat.loading') : ''), waitingForList)
    }
  }

  const panel = mountThreadPanel<ThreadRow>(slot, undefined, {
    answer: (row, question, option) => { void act(row, { kind: 'question', question, option }) },
    pin: (row, pinned) => { void act(row, { kind: 'pin', pinned }) },
    resolve: row => {
      const { name, task } = row.chat
      void act(row, { kind: 'resolve' }, {
        title: t('threadPanel.resolve') + ' · ' + name,
        message: t(task ? 'threadPanel.endTask' : 'threadPanel.stopChat'),
        description: task, confirmText: t('threadPanel.resolve'),
      })
    },
    refreshConversation: row => detail?.refresh(row),
    mountConversation(target, row) {
      if (review && review.target !== target) review = undefined
      const current = { target, row, refresh, items: undefined as readonly ChatItem[] | undefined }
      detail = current
      const cards = new Map<HTMLElement, Permission>()
      const apply: Apply = (_, action, confirmation, valid) => {
        if (detail === current) void act(current.row, action, confirmation, valid)
      }
      const requests = target.createDiv('tc-threads__requests')
      const chat = createChat?.({
        id: row.chat.id, project, questions: requests,
        get questionCount() { return current.row.pendingQuestions.length },
        pendingQuestion() {
          const source = current.row
          if (source.pendingQuestions.length !== 1) return
          const question = source.pendingQuestions[0]
          return async owns => {
            const stillHere = () => detail === current && !disposed && current.row.pendingQuestions.length === 1 &&
              current.row.pendingQuestions[0].itemId === question.itemId && owns()
            return stillHere() && await act(source, { kind: 'cancelQuestion', question, owns: stillHere }) === true
          }
        },
        permission(card, item) {
          if (detail !== current) return
          cards.set(card, item)
          current.items = [...cards.values()]
          showPermission(card, current.row, item, apply)
        },
      })
      const offline = !chat && localChat(row.chat.host)
      const log = offline && new ChatMessages(target, plugin.app, offline)
      if (log) {
        target.prepend(log.el)
        log.load()
        log.startEl.setText(t('aiChat.loading'))
      }
      if (chat) {
        target.prepend(chat.containerEl)
        chat.load()
        void chat.onOpen().catch(() => {
          if (detail === current) panel.actionStatus(t('aiChat.unsent.readFailed'), false)
        })
      }
      let read = 0
      function refresh(next: ThreadRow) {
        const count = current.row.pendingQuestions.length
        current.row = next
        if (chat) {
          requests.empty()
          for (const question of next.pendingQuestions) {
            const card = requests.createDiv('ai-chat__card')
            showQuestion(card, question, option => apply(next, { kind: 'question', question, option }))
          }
          for (const [card, item] of cards) {
            if (!target.contains(card)) cards.delete(card)
            else {
              card.empty()
              showPermission(card, next, item, apply)
            }
          }
          current.items = [...cards.values()]
          if (count !== next.pendingQuestions.length) chat.refreshThreadQuestions(next.pendingQuestions.length > count)
          panel.syncButtons()
          return
        }
        const ticket = ++read
        if (target.querySelector('.tc-threads__choices')?.contains(target.ownerDocument.activeElement)) {
          target.parentElement?.querySelector<HTMLElement>('.tc-threads__back')?.focus()
        }
        target.querySelectorAll('.tc-threads__choices').forEach(el => el.remove())
        function show(items?: readonly ChatItem[] | null): void {
          if (detail !== current || read !== ticket || items === null) return
          detail.items = items
          if (review?.action.kind === 'permission' && !items?.includes(review.action.item)) review = undefined
          if (!offline || !log) return
          const lines = items?.filter(item => item.kind === 'user' || item.kind === 'reply' || item.kind === 'notice') ?? []
          if (JSON.stringify(lines) !== JSON.stringify(offline.items)) offline.showItems(lines)
          log.startEl.setText(items?.length ? '' : t('aiChat.unsent.readFailed'))
          log.render()
          requests.empty()
          for (const item of items ?? []) {
            if (item.kind === 'permission' && item.answer === undefined) showPermission(requests, next, item, apply)
          }
          for (const question of next.pendingQuestions) {
            showQuestion(requests, question, option => apply(next, { kind: 'question', question, option }))
          }
          panel.syncButtons()
        }
        void readThreadItems(plugin, project, next).then(show, () => show())
      }
      refresh(row)
      return () => {
        detail = undefined
        if (chat) {
          void chat.onClose()
          chat.unload()
          chat.containerEl.remove()
        }
        if (log) log.unload()
        requests.remove()
        target.querySelectorAll('.tc-threads__choices').forEach(el => el.remove())
      }
    },
  })
  function fail(): void {
    if (disposed) return
    review = undefined
    panel.fail()
  }
  function onList(list: ThreadList): void {
    if (disposed) return
    for (const group of THREAD_GROUPS) {
      if (list.groups[group].some(({ chat }) =>
        chat.project !== project || chat.bot !== undefined || chat.role === 'coordinator')) {
        fail()
        return
      }
    }
    waitingForList = false
    if (!pending) panel.actionStatus(feedback, false)
    panel.update(list)
    if (!review) return
    const { target, row } = review
    const latest = target ? detail?.row : list.groups[groupOf(row)].find(next => next.chat.id === row.chat.id)
    if (!latest || target !== detail?.target || !sameThreadAction(plugin, project, row, latest)) review = undefined
    else review.row = latest
  }
  const stop = watchProjectThreads(plugin, project, onList, fail)
  return () => {
    if (disposed) return
    disposed = true
    stop()
    panel()
  }
}
