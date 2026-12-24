import { t } from '@/i18n'
import type { TaskChutePluginLike } from '@/types'
import { agentLabel } from '@/features/ai-task/chat/chatWording'
import { chatsToShow } from '@/features/ai-task/chat/chatsToShow'
import type { SharedChatStatus } from '@/features/ai-task/chat/SharedChatStore'
import { formatDate, formatTime } from '@/utils/date'
import { dayName } from './taskCardText'

export interface TaskChat {
  id: string
  name: string
  state: SharedChatStatus | 'running' | 'unknown'
  /** "Claude Code · Today 10:28 Succeeded". */
  text: string
}

/** The chats a task was worked on in, last talked in first; none where chats cannot be opened. */
export function taskChats(
  plugin: Pick<TaskChutePluginLike, 'settings' | 'licenseManager' | 'sharedChats' | 'aiTaskManager'>,
  taskPath: string,
  now: Date,
): TaskChat[] {
  const { aiTaskManager } = plugin
  if (!aiTaskManager) return []
  return chatsToShow(plugin)
    .filter(({ task }) => task === taskPath)
    .map(({ id, name, host, status, updatedAt }) => {
      const agent = agentLabel(host)
      // One of another device, or that was cut off with Obsidian, may only seem to go on.
      if (status === undefined && aiTaskManager.liveRunOf(id)) {
        return { id, name, state: 'running', text: `${agent} · ${t('taskChuteView.aiTask.status.running', 'Running')}` }
      }
      const at = new Date(updatedAt)
      const when = `${agent} · ${dayName(formatDate(at), now)} ${formatTime(at)}`
      return { id, name, state: status ?? 'unknown', text: status ? `${when} ${statusText(status)}` : when }
    })
}

function statusText(status: SharedChatStatus): string {
  switch (status) {
    case 'succeeded':
      return t('taskChuteView.aiTask.status.succeeded', 'Succeeded')
    case 'failed':
      return t('taskChuteView.aiTask.status.failed', 'Failed')
    case 'stopped':
      return t('taskChuteView.aiTask.status.stopped', 'Stopped')
  }
}
