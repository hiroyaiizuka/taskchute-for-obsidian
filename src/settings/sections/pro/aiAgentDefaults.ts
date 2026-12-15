import { t } from '@/i18n'
import type { SectionContext } from '@/settings/types'
import { AiModelCatalog } from '@/features/ai-task/models/AiModelCatalog'
import type { AiTaskHost } from '@/features/ai-task/types'
import { agentDefaults, modelEfforts, type AiEffort } from '@/features/ai-task/config/aiLaunchChoice'
import { isSafeAiModelId } from '@/features/ai-task/config/AiTaskAdvancedOptions'
import { effortLabel } from '@/features/ai-task/ui/effortLabel'

export function renderAgentDefaults(parent: HTMLElement, ctx: SectionContext, host: AiTaskHost): void {
  const { plugin } = ctx
  const catalog = plugin.aiTaskManager?.getModelCatalog?.() ?? new AiModelCatalog(plugin.app)
  const defaults = agentDefaults(plugin.settings, host, catalog)
  const controls = parent.createDiv({ cls: 'taskchute-ai-agent-defaults' })
  const select = (field: string, text: string) => {
    const label = controls.createEl('label', { text })
    return label.createEl('select', { attr: { [`data-ai-default-${field}`]: host } })
  }
  const model = select('model', t('goals.aiPicker.model', 'Default model'))
  const effort = select('effort', t('goals.aiPicker.effort', 'Default effort'))
  const showModels = (current: string) => {
    model.replaceChildren()
    model.createEl('option', { text: effortLabel('automatic'), value: '' })
    for (const { id, label } of catalog.state(host).models) {
      if (isSafeAiModelId(id)) model.createEl('option', { text: label, value: id })
    }
    if (current && !catalog.find(host, current)) model.createEl('option', { text: current, value: current })
    model.value = current
  }
  const showEfforts = (current: string) => {
    const levels = modelEfforts(host, model.value, catalog)
    effort.replaceChildren()
    const choices: AiEffort[] = ['automatic', ...levels]
    for (const level of choices) effort.createEl('option', { text: effortLabel(level), value: level })
    effort.disabled = levels.length === 0
    effort.value = levels.find(level => level === current) ?? 'automatic'
  }
  const save = () => {
    plugin.settings.aiTaskAgentDefaults = {
      ...plugin.settings.aiTaskAgentDefaults,
      [host]: { modelId: model.value, effort: effort.value as AiEffort },
    }
    void plugin.saveSettings()
  }
  showModels(defaults.modelId)
  showEfforts(defaults.effort)
  model.addEventListener('change', () => {
    showEfforts(effort.value)
    save()
  })
  effort.addEventListener('change', save)
  if (catalog.state(host).canFetch) {
    const refresh = controls.createEl('button', {
      text: t('taskChuteView.addTask.aiModelRefresh', 'Get the latest models'),
      attr: { type: 'button' },
    })
    refresh.addEventListener('click', () => {
      refresh.disabled = true
      void catalog.refresh(host).finally(() => {
        refresh.disabled = false
        showModels(model.value)
        showEfforts(effort.value)
      })
    })
  }
}
