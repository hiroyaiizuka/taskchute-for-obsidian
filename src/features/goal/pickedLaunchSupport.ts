import { Notice } from 'obsidian'
import { t } from '@/i18n'
import { supportsPickedEffort, type AiLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import type { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'

export function checkPickedEffort(choice: AiLaunchChoice, manager: Pick<AiTaskManager, 'getModelCatalog'>): boolean {
  if (supportsPickedEffort(choice, manager.getModelCatalog?.())) return true
  new Notice(t('goals.aiPicker.effortChanged', 'The model’s available effort levels changed. Choose again.'))
  return false
}

export function notifyPickChanged(): void {
  new Notice(t('goals.aiPicker.changed', 'The selected note or AI changed. Choose again.'))
}

export function notifyPickUnavailable(): void {
  new Notice(t('goals.aiPicker.reload', 'Reload Obsidian to start with the selected AI.'))
}

/** A retained runtime may predate one or more agents, even with startAgentSession. */
export function canUsePickedLaunch(manager: unknown): manager is Pick<AiTaskManager, 'preparePickedRun' | 'getModelCatalog' | 'startAgentSession' | 'startPickedAgentSession'> {
  const candidate = manager as Partial<AiTaskManager> | null
  if (typeof candidate?.preparePickedRun === 'function' && typeof candidate.startAgentSession === 'function'
    && typeof candidate.startPickedAgentSession === 'function') return true
  notifyPickUnavailable()
  return false
}
