import type { App } from 'obsidian'
import { t } from '@/i18n'
import type { DayComment } from '@/types'
import { showConfirmModal } from '@/ui/modals/ConfirmModal'

/** Asks before a comment is deleted, showing it. */
export function confirmDeleteComment(app: App, comment: DayComment): Promise<boolean> {
  return showConfirmModal(app, {
    title: t('taskChuteView.comments.deleteConfirmTitle', 'Delete this comment?'),
    message: comment.text,
    confirmText: t('taskChuteView.comments.delete', 'Delete'),
    cancelText: t('taskChuteView.comments.cancel', 'Cancel'),
    destructive: true,
  })
}
