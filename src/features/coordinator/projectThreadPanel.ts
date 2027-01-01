import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { isAiTaskFeatureAvailable } from '@/features/ai-task/availability'
import type { ChatItem } from '@/features/ai-task/chat/ChatTranscript'
import { chatAgentName } from '@/features/ai-task/chat/chatWording'
import { mountThreadPanel } from './ThreadPanel'
import { THREAD_GROUPS } from './projectThreads'
import { readThreadItems, watchProjectThreads } from './threadFeed'
import type { ThreadList, ThreadRow } from './threadList'

function drawHistory(slot: HTMLElement, row: ThreadRow, items: readonly ChatItem[] | undefined): void {
  const follow = slot.scrollHeight - slot.scrollTop - slot.clientHeight < 40
  const log = createDiv('tc-threads__history')
  const agent = chatAgentName(row.chat.host)
  for (const item of items ?? []) {
    if (item.kind === 'permission' && item.answer === undefined) {
      log.createDiv({ cls: 'tc-threads__question', text: item.title })
    } else if (item.kind === 'user' || item.kind === 'reply' || item.kind === 'notice') {
      const message = log.createDiv('tc-threads__entry')
      if (item.kind !== 'notice') message.createEl('strong', { text: item.kind === 'user' ? t('aiChat.you') : agent })
      message.createDiv({ text: item.text })
      if (item.kind === 'user') {
        for (const attachment of item.attachments) message.createDiv({ text: attachment.name })
      }
    }
  }
  if (!items || !log.childElementCount) {
    log.createDiv({ cls: 'tc-threads__empty', text: t('aiChat.unsent.readFailed') })
  }
  for (const pending of row.pendingQuestions) log.createDiv({ cls: 'tc-threads__question', text: pending.question })
  if (slot.firstElementChild?.isEqualNode(log)) return
  slot.replaceChildren(log)
  if (follow) slot.scrollTop = slot.scrollHeight
}

export function mountProjectThreadPanel(slot: HTMLElement, plugin: TaskChutePluginLike, project: string): () => void {
  if (!isAiTaskFeatureAvailable(plugin)) {
    const unavailable = slot.createDiv({ cls: 'tc-threads__empty', text: t('aiChat.unavailable') })
    return () => unavailable.remove()
  }
  let disposed = false
  const panel = mountThreadPanel<ThreadRow>(slot, undefined, {
    mountConversation(target, row) {
      let current = true
      const loading = !target.hasChildNodes() && target.createDiv({ text: t('aiChat.loading') })
      function show(items?: readonly ChatItem[] | null): void {
        if (current && items !== null) drawHistory(target, row, items)
      }
      void readThreadItems(plugin, project, row).then(show, () => show())
      return () => {
        current = false
        if (loading) loading.remove()
      }
    },
  })
  function onList(list: ThreadList): void {
    if (disposed) return
    for (const group of THREAD_GROUPS) {
      if (list.groups[group].some(({ chat }) =>
        chat.project !== project || chat.bot !== undefined || chat.role === 'coordinator')) {
        panel.fail()
        return
      }
    }
    panel.update(list)
  }
  const stop = watchProjectThreads(plugin, project, onList, () => {
    if (!disposed) panel.fail()
  })
  return () => {
    if (disposed) return
    disposed = true
    stop()
    panel()
  }
}
