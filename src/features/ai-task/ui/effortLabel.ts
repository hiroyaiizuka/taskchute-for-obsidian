import { t } from '@/i18n'
import type { AiEffort } from '../config/aiLaunchChoice'

export function effortLabel(effort: AiEffort): string {
  switch (effort) {
    case 'automatic': return t('goals.aiPicker.automatic', 'Automatic')
    case 'low': return t('taskChuteView.addTask.aiReasoningLow', 'Low')
    case 'medium': return t('taskChuteView.addTask.aiReasoningMedium', 'Medium')
    case 'high': return t('taskChuteView.addTask.aiReasoningHigh', 'High')
    case 'xhigh': return t('taskChuteView.addTask.aiReasoningXHigh', 'Extra high')
    case 'max': return t('taskChuteView.addTask.aiReasoningMax', 'Maximum')
  }
}
