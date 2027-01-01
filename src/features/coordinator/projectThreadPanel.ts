import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { showConfirmModal, type ConfirmModalOptions } from '@/ui/modals/ConfirmModal'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { chatAgentName, permissionText, toolTitle } from '@/features/ai-task/chat/chatWording'
import { actionButton, mountThreadPanel, showQuestion } from './ThreadPanel'
import { THREAD_GROUPS } from './projectThreads'
import { applyThreadAction, readThreadItems, watchProjectThreads, type ThreadAction } from './threadFeed'
import type { ThreadList, ThreadRow } from './threadList'

type Permission = Extract<ChatItem, { kind: 'permission' }>
type Apply = (row: ThreadRow, action: ThreadAction, confirmation?: ConfirmModalOptions, valid?: () => boolean) => void

function showPermission(parent: HTMLElement, row: ThreadRow, item: Permission, apply: Apply): void {
  const card = parent.createDiv('tc-threads__permission')
  const title = toolTitle(item.title).trim()
  card.createDiv({ cls: 'tc-threads__question', text: title || t('aiChat.permission.title') })
  let known = !!title
  for (const part of item.content) {
    if (part.type === 'diff') card.createEl('pre', { text: part.path + '\n' + (part.oldText ?? '') + '\n→\n' + part.newText })
    else if (part.type === 'content' && part.content.type === 'text') card.createEl('pre', { text: part.content.text })
    else known = false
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
    const valid = () => choices.isConnected && !choices.closest('[hidden]') && JSON.stringify(item) === snapshot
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
  let revision = 0
  let pending = false
  let waitingForList = false
  let feedback = ''

  async function act(row: ThreadRow, action: ThreadAction, confirmation?: ConfirmModalOptions, valid?: () => boolean) {
    if (disposed || pending || waitingForList) return
    const started = revision
    pending = true
    feedback = ''
    panel.actionStatus(confirmation ? '' : t('threadPanel.applying'), true)
    try {
      if (confirmation) {
        if (!await showConfirmModal(plugin.app, { ...confirmation, destructive: true, cancelText: t('common.cancel') })) return
        if (disposed || revision !== started || (valid && !valid())) {
          feedback = t('threadPanel.stale')
          return
        }
        panel.actionStatus(t('threadPanel.applying'), true)
      }
      waitingForList = true
      const result = await applyThreadAction(plugin, project, row, action)
      if (result !== 'saved') feedback = t(`threadPanel.${result}`)
    } catch {
      feedback = t('threadPanel.failed')
    } finally {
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
      revision++
      let current = true
      const loading = !target.hasChildNodes() && target.createDiv({ text: t('aiChat.loading') })
      function show(items?: readonly ChatItem[] | null): void {
        if (!current || items === null) return
        drawHistory(target, row, items, (thread, action, confirmation, valid) => {
          if (current) void act(thread, action, confirmation, valid)
        })
        panel.syncButtons()
      }
      void readThreadItems(plugin, project, row).then(show, () => show())
      return () => {
        current = false
        revision++
        target.querySelectorAll('.tc-threads__choices').forEach(el => el.remove())
        if (loading) loading.remove()
      }
    },
  })
  function fail(): void {
    if (disposed) return
    revision++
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
    revision++
    waitingForList = false
    if (!pending) panel.actionStatus(feedback, false)
    panel.update(list)
  }
  const stop = watchProjectThreads(plugin, project, onList, fail)
  return () => {
    if (disposed) return
    disposed = true
    stop()
    panel()
  }
}
