import type { App } from 'obsidian'
import { VIEW_TYPE_ISSUES, VIEW_TYPE_TASKCHUTE } from '@/types'

interface TaskChuteNavigation {
  navigationController?: { refreshNavigationItems?: () => void }
}

/** Issues were turned on or off, or have another folder: the ☰ of today's list and the open screens follow. */
export function notifyIssueSettingsChanged(app: App): void {
  for (const { view } of app.workspace.getLeavesOfType(VIEW_TYPE_TASKCHUTE)) {
    ;(view as TaskChuteNavigation).navigationController?.refreshNavigationItems?.()
  }
  for (const { view } of app.workspace.getLeavesOfType(VIEW_TYPE_ISSUES)) {
    ;(view as { onIssueSettingsChanged?: () => void }).onIssueSettingsChanged?.()
  }
}
