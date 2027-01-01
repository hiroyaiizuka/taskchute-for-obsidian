import type { App } from 'obsidian'
import { t, type ScopedKey, type ScopedTranslator } from '@/i18n'
import type { TaskChuteSettings } from '@/types'
import { getAiAgent } from '../agents'
import { agentLabel } from '../chat/chatWording'
import {
  AI_REASONING_BUDGETS,
  buildReasoningArgs,
  getAvailableReasoningModes,
  isSafeAiModelId,
  type AiReasoningBudget,
  type AiReasoningMode,
} from '../config/AiTaskAdvancedOptions'
import {
  AI_EXEC_MODE_VARIANTS,
  DEFAULT_AI_EXEC_MODE,
  decodeAiTaskArgs,
  leavesExecMode,
  type AiExecModeId,
} from '../config/AiTaskArgsCodec'
import { agentDefaults, modelEfforts } from '../config/aiLaunchChoice'
import {
  listModalAiAgents,
  resolveDefaultAiHost,
} from '../config/enabledAgents'
import { AiModelCatalog } from '../models/AiModelCatalog'
import type { AiTaskHost } from '../types'
import { AiAutoModeNote, type AiAutoModeNoteStorage } from './AiAutoModeNote'
import { AiModelSelectController } from './AiModelSelectController'
import { renderAiAgentIcon } from './agentIcons'

export type { AiAutoModeNoteStorage }

/** Of the mode select: the note names none. */
export const UNSET_EXEC_MODE = ''

let launchFieldSequence = 0

export type SelectedAiExecMode = AiExecModeId | typeof UNSET_EXEC_MODE

export interface AiLaunchControlsInitialValue {
  host: AiTaskHost
  args: readonly string[]
}

export interface AiLaunchControlsOptions {
  app: App
  doc?: Document
  settings: Pick<
    TaskChuteSettings,
    'aiTaskEnabledHosts' | 'aiTaskDefaultHost' | 'aiTaskAgentDefaults'
  >
  catalog?: AiModelCatalog
  storage?: AiAutoModeNoteStorage
  tv?: ScopedTranslator<'taskChuteView'>
  /** Restricts which AI hosts can be offered (e.g. Claude Code and Codex). */
  allowedHosts?: readonly AiTaskHost[]
  /** Preferred initial host for a new item when enabled and allowed. */
  defaultHost?: AiTaskHost | null
  /** Existing saved AI settings; omitted when configuring a new item. */
  initialValue?: AiLaunchControlsInitialValue
  /** Fires when the user changes the AI, model, reasoning, or execution mode. */
  onChange?: () => void
}

export interface AiLaunchControls {
  readonly agentField: HTMLElement
  readonly execModeField: HTMLElement
  readonly modelField: HTMLElement
  readonly reasoningModeField: HTMLElement
  readonly reasoningBudgetField: HTMLElement
  readonly visibleHosts: readonly AiTaskHost[]
  getHost(): AiTaskHost
  getExecModeId(): SelectedAiExecMode
  getModelId(): string | null
  getReasoningMode(): AiReasoningMode
  getReasoningBudget(): AiReasoningBudget
  getArgs(): string[]
  destroy(): void
}

function withTrailingColon(label: string): string {
  const trimmed = label.trimEnd()
  if (trimmed.endsWith(':') || trimmed.endsWith('：')) {
    return trimmed
  }
  return `${trimmed}:`
}

/** Remove modal-owned model flags after the user explicitly changes model. */
function removeModelArgs(args: readonly string[]): string[] {
  const retained: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token.startsWith('--model=')) continue
    if (token === '--model') {
      if (index + 1 < args.length) index += 1
      continue
    }
    retained.push(token)
  }
  return retained
}

/** Remove modal-owned reasoning flags after the user changes that control. */
function removeReasoningArgs(
  args: readonly string[],
  host: AiTaskHost,
): string[] {
  const reasoning = getAiAgent(host).reasoning
  if (reasoning === null) return [...args]
  const retained: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const effort = reasoning.effortAt(args, index)
    if (effort) {
      index += effort.length - 1
      continue
    }
    retained.push(args[index])
  }
  return retained
}

/**
 * Shared AI agent, execution-mode, model, and reasoning controls used by the
 * AI task modal and the Bot schedule modal. Callers place each returned field
 * in their own layout order so neither modal duplicates control logic.
 */
export function createAiLaunchControls(
  options: AiLaunchControlsOptions,
): AiLaunchControls {
  const doc = options.doc ?? activeDocument
  const tv: ScopedTranslator<'taskChuteView'> =
    options.tv ?? ((key, fallback, vars) => t(`taskChuteView.${key}`, fallback, vars))
  const storage: AiAutoModeNoteStorage = options.storage ?? options.app
  const modelCatalog = options.catalog ?? new AiModelCatalog(storage)

  const allowed = options.allowedHosts ? new Set(options.allowedHosts) : null
  const initialValue =
    options.initialValue && (!allowed || allowed.has(options.initialValue.host))
      ? options.initialValue
      : undefined
  const isExisting = Boolean(initialValue)
  const visibleAgents = listModalAiAgents(
    options.settings,
    isExisting ? initialValue?.host : undefined,
  ).filter((agent) => !allowed || allowed.has(agent.id))
  const visibleHosts = visibleAgents.map((agent) => agent.id)

  const resolveInitialHost = (): AiTaskHost => {
    if (isExisting && initialValue) return initialValue.host
    const configuredDefault = resolveDefaultAiHost(options.settings)
    if (!allowed) return configuredDefault
    const preferred = options.defaultHost ?? configuredDefault
    if (visibleHosts.includes(preferred)) return preferred
    return visibleHosts[0] ?? options.allowedHosts?.[0] ?? configuredDefault
  }

  const initialHost = resolveInitialHost()
  let selectedHost: AiTaskHost = initialHost

  const decodedInitialArgs = initialValue
    ? decodeAiTaskArgs(
      initialValue.host,
      initialValue.args,
      // Any model the note names stays selected, listed or not.
      isSafeAiModelId,
    )
    : null
  // An untouched note may name a model or effort no longer in the catalog.
  let keepSavedReasoning = decodedInitialArgs !== null
  let passthroughArgs = [...(decodedInitialArgs?.passthroughArgs ?? [])]
  // The execution-mode tokens as the note has them, kept until the mode is
  // changed, so saving an untouched item writes back exactly what it had.
  let keptExecMode: { id: SelectedAiExecMode; tokens: readonly string[] } | null =
    decodedInitialArgs
      ? {
          id: leavesExecMode(initialHost, decodedInitialArgs)
            ? UNSET_EXEC_MODE
            : decodedInitialArgs.execModeId,
          tokens: decodedInitialArgs.execModeTokens,
        }
      : null

  const buildField = (labelText: string): { field: HTMLElement; labelId: string } => {
    const field = doc.win.createDiv()
    field.className = 'ai-task-field'
    const label = doc.win.createDiv()
    label.className = 'form-label'
    const labelId = `ai-launch-label-${launchFieldSequence += 1}`
    label.id = labelId
    label.textContent = labelText
    field.appendChild(label)
    return { field, labelId }
  }

  // Main-agent card grid with official brand SVG logos.
  const { field: agentField, labelId: agentLabelId } = buildField(
    tv('addTask.aiAgentLabel', 'Main agent'),
  )
  const agentGrid = doc.win.createDiv()
  agentGrid.className = 'ai-task-agent-grid'
  agentGrid.setAttribute('role', 'group')
  agentGrid.setAttribute('aria-labelledby', agentLabelId)
  agentField.appendChild(agentGrid)
  const agentCards = new Map<AiTaskHost, HTMLButtonElement>()
  for (const agent of visibleAgents) {
    const card = doc.win.createEl('button')
    card.type = 'button'
    card.className = 'ai-task-agent-card'
    card.dataset.aiHost = agent.id
    const icon = doc.win.createSpan()
    icon.className = 'ai-task-agent-icon'
    icon.setAttribute('aria-hidden', 'true')
    renderAiAgentIcon(icon, agent.id, 20)
    const name = doc.win.createSpan()
    name.className = 'ai-task-agent-name'
    name.textContent = tv(agent.label.key, agent.label.fallback)
    card.appendChild(icon)
    card.appendChild(name)
    agentGrid.appendChild(card)
    agentCards.set(agent.id, card)
  }

  const { field: execModeField, labelId: execModeLabelId } = buildField(
    withTrailingColon(tv('addTask.aiExecModeLabel', 'Execution mode')),
  )
  const execModeSelect = doc.win.createEl('select')
  execModeSelect.className = 'form-input ai-task-exec-mode'
  execModeSelect.setAttribute('aria-labelledby', execModeLabelId)
  execModeField.appendChild(execModeSelect)
  const useAutoButton = doc.win.createEl('button')
  useAutoButton.type = 'button'
  useAutoButton.className = 'ai-task-use-auto hidden'
  useAutoButton.textContent = tv('addTask.aiExecModeUseAuto', 'Change to auto mode')
  useAutoButton.addEventListener('click', () => {
    execModeSelect.value = 'auto'
    execModeSelect.dispatchEvent(new Event('change'))
    execModeSelect.focus()
  })
  execModeField.appendChild(useAutoButton)
  const autoModeNote = new AiAutoModeNote({
    doc,
    tv: (key, fallback, vars) => tv(key, fallback, vars),
    storage,
  })
  execModeField.appendChild(autoModeNote.root)

  const { field: modelField } = buildField(
    withTrailingColon(tv('addTask.aiModelLabel', 'AI model')),
  )
  const modelSelect = new AiModelSelectController(modelField, {
    app: options.app,
    doc,
    host: selectedHost,
    modelId: decodedInitialArgs?.modelId || null,
    catalog: modelCatalog,
    labels: {
      openMenu: tv('addTask.aiModelOpen', 'Choose AI model'),
      defaultModel: tv('addTask.aiModelPlaceholder', 'Default model'),
      defaultDecidedBy: (host) => {
        const decidedBy = getAiAgent(host).defaultModelDecidedBy
        return decidedBy
          ? tv(decidedBy.key, decidedBy.fallback)
          : tv('addTask.aiModelDefaultByCli', 'The CLI decides')
      },
      refresh: tv('addTask.aiModelRefresh', 'Get the latest models'),
      refreshing: tv('addTask.aiModelRefreshing', 'Getting…'),
      fetchedAt: (time) =>
        tv('addTask.aiModelFetchedAt', 'Got at {time}', { time }),
      neverFetched: tv('addTask.aiModelNeverFetched', 'Not fetched yet'),
      fetching: tv(
        'addTask.aiModelFetching',
        'Getting the latest list… you can still choose',
      ),
      fetchFailed: (hasPrevious) =>
        hasPrevious
          ? tv(
            'addTask.aiModelFetchFailed',
            'Could not get the list. Showing the previous one.',
          )
          : tv(
            'addTask.aiModelFetchFailedBuiltIn',
            'Could not get the list. Showing the built-in one.',
          ),
      newBadge: tv('addTask.aiModelNew', 'New'),
      alwaysNewest: tv(
        'addTask.aiModelAlwaysNewest',
        'Each always runs its newest version. No list to get.',
      ),
    },
    onChange: () => {
      keepSavedReasoning = false
      passthroughArgs = removeModelArgs(passthroughArgs)
      rebuildReasoningModeOptions()
      updateReasoningBudgetVisibility()
      options.onChange?.()
    },
  })

  const { field: reasoningModeField, labelId: reasoningModeLabelId } = buildField(
    withTrailingColon(tv('addTask.aiReasoningModeLabel', 'Reasoning mode')),
  )
  const reasoningModeSelect = doc.win.createEl('select')
  reasoningModeSelect.className = 'form-input ai-task-reasoning-mode'
  reasoningModeSelect.setAttribute('aria-labelledby', reasoningModeLabelId)
  reasoningModeField.appendChild(reasoningModeSelect)

  const { field: reasoningBudgetField, labelId: reasoningBudgetLabelId } = buildField(
    withTrailingColon(
      tv('addTask.aiReasoningBudgetLabel', 'Reasoning budget (effort)'),
    ),
  )
  reasoningBudgetField.classList.add('ai-task-reasoning-budget-field', 'hidden')
  const reasoningBudgetSelect = doc.win.createEl('select')
  reasoningBudgetSelect.className = 'form-input ai-task-reasoning-budget'
  reasoningBudgetSelect.setAttribute('aria-labelledby', reasoningBudgetLabelId)
  reasoningBudgetField.appendChild(reasoningBudgetSelect)
  const reasoningHint = doc.win.createDiv()
  const reasoningHintId = `ai-launch-hint-${launchFieldSequence += 1}`
  reasoningHint.id = reasoningHintId
  reasoningHint.className = 'ai-task-field-description'
  reasoningHint.textContent = tv(
    'addTask.aiReasoningBudgetHint',
    'Controls adaptive reasoning effort, not a fixed token limit.',
  )
  reasoningBudgetSelect.setAttribute('aria-describedby', reasoningHintId)
  reasoningBudgetField.appendChild(reasoningHint)

  const currentVariantTokens = (): readonly string[] => {
    if (keptExecMode && keptExecMode.id === execModeSelect.value) {
      return keptExecMode.tokens
    }
    const variants = AI_EXEC_MODE_VARIANTS[selectedHost]
    const selected = variants.find((variant) => variant.id === execModeSelect.value)
    return selected?.tokens ?? []
  }

  const buildArgs = (): string[] => {
    const args = [...currentVariantTokens()]
    const model = modelSelect.getValue().modelId ?? ''
    if (model.length > 0 && isSafeAiModelId(model)) {
      args.push(`--model=${model}`)
    }
    const mode = reasoningModeSelect.value as AiReasoningMode
    const budget = reasoningBudgetSelect.value
    if (
      mode !== 'specified' ||
      keepSavedReasoning ||
      modelEfforts(selectedHost, model, modelCatalog).some((level) => level === budget)
    ) {
      args.push(...buildReasoningArgs(selectedHost, mode, budget))
    }
    args.push(...passthroughArgs)
    return args
  }

  const rebuildExecModeOptions = () => {
    while (execModeSelect.firstChild) {
      execModeSelect.removeChild(execModeSelect.firstChild)
    }
    for (const variant of AI_EXEC_MODE_VARIANTS[selectedHost]) {
      const option = doc.win.createEl('option')
      option.value = variant.id
      option.textContent = tv(variant.labelKey, variant.labelFallback)
      execModeSelect.appendChild(option)
    }
    execModeSelect.value = DEFAULT_AI_EXEC_MODE
  }

  const updateExecModeNotes = () => {
    useAutoButton.classList.toggle('hidden', execModeSelect.value !== UNSET_EXEC_MODE)
    autoModeNote.update(selectedHost, execModeSelect.value)
  }

  const reasoningBudgetLabel = (budget: AiReasoningBudget): string => {
    const definitions: Record<
      AiReasoningBudget,
      { key: ScopedKey<'taskChuteView'>; fallback: string }
    > = {
      low: { key: 'addTask.aiReasoningLow', fallback: 'Low' },
      medium: { key: 'addTask.aiReasoningMedium', fallback: 'Medium' },
      high: { key: 'addTask.aiReasoningHigh', fallback: 'High' },
      xhigh: { key: 'addTask.aiReasoningXHigh', fallback: 'Extra high' },
      max: { key: 'addTask.aiReasoningMax', fallback: 'Maximum' },
    }
    const definition = definitions[budget]
    return tv(definition.key, definition.fallback)
  }

  const ultraLabel = (): string => {
    const label = getAiAgent(selectedHost).reasoning?.ultraLabel
    return label ? tv(label.key, label.fallback) : ''
  }

  const reasoningModeLabels = (): Record<AiReasoningMode, string> => ({
    automatic: tv(
      'addTask.aiReasoningModeAutomatic',
      'Automatic (model default)',
    ),
    specified: tv('addTask.aiReasoningModeSpecified', 'Specify budget'),
    ultra: ultraLabel(),
  })

  const appendReasoningModeOption = (mode: AiReasoningMode) => {
    const option = doc.win.createEl('option')
    option.value = mode
    option.textContent = reasoningModeLabels()[mode]
    reasoningModeSelect.appendChild(option)
  }

  const rebuildReasoningModeOptions = (preserveSelection = true) => {
    const previousMode = reasoningModeSelect.value as AiReasoningMode
    reasoningModeSelect.replaceChildren()
    const selectedModel = modelSelect.getValue()
    const modes = getAvailableReasoningModes(
      selectedHost,
      selectedModel.modelId ?? '',
      {
        isUnlisted: selectedModel.isUnlisted,
        ...(selectedModel.reasoningLevels
          ? { levels: selectedModel.reasoningLevels }
          : {}),
      },
    )
    const budgets = selectedModel.modelId
      ? modelEfforts(selectedHost, selectedModel.modelId, modelCatalog)
      : [...AI_REASONING_BUDGETS[selectedHost]]
    if (
      keepSavedReasoning &&
      decodedInitialArgs?.reasoningMode === 'specified' &&
      !budgets.includes(decodedInitialArgs.reasoningBudget)
    ) {
      budgets.push(decodedInitialArgs.reasoningBudget)
    }
    for (const mode of modes) {
      if (mode !== 'specified' || budgets.length) appendReasoningModeOption(mode)
    }
    if (
      keepSavedReasoning &&
      decodedInitialArgs &&
      !modes.includes(decodedInitialArgs.reasoningMode)
    ) {
      appendReasoningModeOption(decodedInitialArgs.reasoningMode)
    }
    const previousBudget = reasoningBudgetSelect.value
    reasoningBudgetSelect.replaceChildren()
    for (const budget of budgets) {
      const option = doc.win.createEl('option')
      option.value = budget
      option.textContent = reasoningBudgetLabel(budget)
      reasoningBudgetSelect.appendChild(option)
    }
    const keepBudget =
      preserveSelection && budgets.some((level) => level === previousBudget)
    reasoningBudgetSelect.value = keepBudget
      ? previousBudget
      : budgets.includes('medium')
        ? 'medium'
        : (budgets[0] ?? '')
    const keepMode =
      preserveSelection &&
      (previousMode !== 'specified' || keepBudget) &&
      Array.from(reasoningModeSelect.options).some(
        (option) => option.value === previousMode,
      )
    reasoningModeSelect.value = keepMode ? previousMode : 'automatic'
  }

  // A list fetched while the dialog is open can change what efforts the model takes.
  const stopWatchingModels = modelCatalog.subscribe((host) => {
    if (host !== selectedHost) return
    rebuildReasoningModeOptions()
    updateReasoningBudgetVisibility()
  })

  const updateReasoningBudgetVisibility = () => {
    reasoningBudgetField.classList.toggle(
      'hidden',
      reasoningModeSelect.value !== 'specified',
    )
  }

  const selectHost = (nextHost: AiTaskHost) => {
    const hostChanged = nextHost !== selectedHost
    selectedHost = nextHost
    for (const [cardHost, card] of agentCards) {
      const isSelected = cardHost === nextHost
      card.classList.toggle('is-selected', isSelected)
      card.setAttribute('aria-pressed', isSelected ? 'true' : 'false')
    }
    // The variant set belongs to the host: reset to its default.
    rebuildExecModeOptions()
    if (hostChanged) {
      keepSavedReasoning = false
      passthroughArgs = []
      keptExecMode = null
      modelSelect.setHost(nextHost)
    }
    const defaults = isExisting
      ? null
      : agentDefaults(options.settings, nextHost, modelCatalog)
    if (defaults) modelSelect.setValue(defaults.modelId || null)
    rebuildReasoningModeOptions(false)
    if (defaults && defaults.effort !== 'automatic') {
      reasoningModeSelect.value = 'specified'
      reasoningBudgetSelect.value = defaults.effort
    }
    updateReasoningBudgetVisibility()
    updateExecModeNotes()
  }

  for (const [cardHost, card] of agentCards) {
    card.addEventListener('click', () => {
      // Clicking the already-selected agent is a no-op. Rebuilding its
      // controls would silently reset execution/model/reasoning choices.
      if (cardHost === selectedHost) return
      selectHost(cardHost)
      options.onChange?.()
    })
  }
  reasoningModeSelect.addEventListener('change', () => {
    keepSavedReasoning = false
    rebuildReasoningModeOptions()
    passthroughArgs = removeReasoningArgs(passthroughArgs, selectedHost)
    updateReasoningBudgetVisibility()
    options.onChange?.()
  })
  reasoningBudgetSelect.addEventListener('change', () => {
    keepSavedReasoning = false
    rebuildReasoningModeOptions()
    updateReasoningBudgetVisibility()
    options.onChange?.()
  })
  execModeSelect.addEventListener('change', () => {
    keptExecMode = null
    updateExecModeNotes()
    options.onChange?.()
  })

  selectHost(initialHost)
  if (decodedInitialArgs) {
    if (keptExecMode?.id === UNSET_EXEC_MODE) {
      const option = doc.win.createEl('option')
      option.value = UNSET_EXEC_MODE
      option.textContent = tv(
        'addTask.aiExecModeUnset',
        'Not set (as in the settings of {agent})',
        { agent: agentLabel(selectedHost) },
      )
      execModeSelect.prepend(option)
    }
    execModeSelect.value = keptExecMode?.id ?? decodedInitialArgs.execModeId
    reasoningModeSelect.value = decodedInitialArgs.reasoningMode
    if (decodedInitialArgs.reasoningMode === 'specified') {
      reasoningBudgetSelect.value = decodedInitialArgs.reasoningBudget
    }
    updateReasoningBudgetVisibility()
    updateExecModeNotes()
  }

  return {
    agentField,
    execModeField,
    modelField,
    reasoningModeField,
    reasoningBudgetField,
    visibleHosts,
    getHost: () => selectedHost,
    getExecModeId: () => execModeSelect.value as SelectedAiExecMode,
    getModelId: () => modelSelect.getValue().modelId,
    getReasoningMode: () => reasoningModeSelect.value as AiReasoningMode,
    getReasoningBudget: () => reasoningBudgetSelect.value as AiReasoningBudget,
    getArgs: buildArgs,
    destroy: () => {
      stopWatchingModels()
      modelSelect.destroy()
    },
  }
}
