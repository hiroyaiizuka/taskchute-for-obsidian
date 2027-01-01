import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { showConfirmModal, type ConfirmModalOptions } from '@/ui/modals/ConfirmModal'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { chatAgentName, permissionText, toolTitle } from '@/features/ai-task/chat/chatWording'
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

function drawHistory(slot: HTMLElement, row: ThreadRow, items: readonly ChatItem[] | undefined, apply: Apply): void {
  const follow = slot.scrollHeight - slot.scrollTop - slot.clientHeight < 40
  const log = createDiv('tc-threads__history')
  const requests = createDiv('tc-threads__requests')
  const agent = chatAgentName(row.chat.host)
  for (const item of items ?? []) {
    if (item.kind === 'permission' && item.answer === undefined) {
      showPermission(requests, row, item, apply)
    } else if (item.kind === 'user' || item.kind === 'reply' || item.kind === 'notice') {
      const message = log.createDiv('tc-threads__entry')
      if (item.kind !== 'notice') message.createEl('strong', { text: item.kind === 'user' ? t('aiChat.you') : agent })
      message.createDiv({ text: item.text })
      if (item.kind === 'user') {
        for (const attachment of item.attachments) message.createDiv({ text: attachment.name })
      }
    }
  }
  if (!items || (!log.childElementCount && !requests.childElementCount)) {
    log.createDiv({ cls: 'tc-threads__empty', text: t('aiChat.unsent.readFailed') })
  }
  for (const question of row.pendingQuestions) {
    showQuestion(requests, question, option => apply(row, { kind: 'question', question, option }))
  }
  if (!slot.firstElementChild?.isEqualNode(log)) slot.replaceChildren(log)
  slot.querySelector('.tc-threads__requests')?.remove()
  slot.append(requests)
  if (follow) slot.scrollTop = slot.scrollHeight
}

export function mountProjectThreadPanel(slot: HTMLElement, plugin: TaskChutePluginLike, project: string): () => void {
  if (!isAiTaskFeatureAvailable(plugin)) {
    const unavailable = slot.createDiv({ cls: 'tc-threads__empty', text: t('aiChat.unavailable') })
    return () => unavailable.remove()
  }
  let disposed = false
  let detail: { target: HTMLElement; row: ThreadRow; items?: readonly ChatItem[] } | undefined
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
    mountConversation(target, row) {
      if (review && review.target !== target) review = undefined
      const current = { target, row }
      detail = current
      const loading = !target.hasChildNodes() && target.createDiv({ text: t('aiChat.loading') })
      function show(items?: readonly ChatItem[] | null): void {
        if (detail !== current || items === null) return
        detail.items = items
        if (review?.action.kind === 'permission' && !items?.includes(review.action.item)) review = undefined
        drawHistory(target, row, items, (thread, action, confirmation, valid) => {
          if (detail === current) void act(thread, action, confirmation, valid)
        })
        panel.syncButtons()
      }
      void readThreadItems(plugin, project, row).then(show, () => show())
      return () => {
        detail = undefined
        target.querySelectorAll('.tc-threads__choices').forEach(el => el.remove())
        if (loading) loading.remove()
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
