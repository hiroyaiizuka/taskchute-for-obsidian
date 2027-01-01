import { t } from '@/i18n'
import type { TaskChuteSettings } from '@/types'
import { createIconSpan } from '@/ui/icons'
import { MANUAL_MODE_OPTION } from '@/features/ai-task/acp/acpAgents'
import type { ChatConversation, ChatModelSelection } from '@/features/ai-task/chat/ChatConversation'
import { agentText, chatAgentName } from '@/features/ai-task/chat/chatWording'
import { choicesOf, type ChatChoice } from '@/features/ai-task/chat/chatLaunchSettings'
import { agentDefaults, modelEfforts } from '@/features/ai-task/config/aiLaunchChoice'
import { getAvailableReasoningModes } from '@/features/ai-task/config/AiTaskAdvancedOptions'
import { AiModelCatalog, type AiModelCatalogState } from '@/features/ai-task/models/AiModelCatalog'
import type { AiTaskHost } from '@/features/ai-task/types'
import { aiAgentIconId } from '../agentIcons'
import { effortLabel } from '../effortLabel'
import { textButton } from './chatDom'

export type { ChatModelSelection }

export interface ChatModelPickerOptions {
  conversation: ChatConversation
  hosts: readonly AiTaskHost[]
  settings: TaskChuteSettings
  catalog?: AiModelCatalog
  onOpenNewTab(host: AiTaskHost, settings: ChatModelSelection): void
}

const builtIn = new AiModelCatalog({})
const defaultModel = () => t('taskChuteView.addTask.aiModelPlaceholder', 'Default model')
const label = () => t('taskChuteView.addTask.aiModelOpen', 'Choose AI model')

export function chatModelDefaults(settings: TaskChuteSettings, host: AiTaskHost, catalog = builtIn): ChatModelSelection | undefined {
  const { modelId, effort } = agentDefaults(settings, host, catalog)
  if (!modelId) return undefined
  return {
    model: modelId, modelSource: 'saved',
    thought_level: effort === 'automatic' ? undefined : effort, effortSource: 'saved',
    fromDefaults: true,
  }
}

const acceptsEffort = (host: AiTaskHost, model: string) =>
  !model || getAvailableReasoningModes(host, model).includes('specified')

function choices({ conversation, settings, catalog = builtIn }: ChatModelPickerOptions, host: AiTaskHost) {
  const current = host === conversation.host
  const options = current ? conversation.options : []
  const find = (category: string) => options.find((option) => option.category === category && option.type === 'select')
  const model = find('model')
  const effort = find('thought_level')
  const pending = current ? conversation.pendingSettings : chatModelDefaults(settings, host, catalog)
  const selected = pending?.model ?? String(model?.currentValue ?? '')
  // Some agents keep a generic list even on a model such as Haiku with no effort setting.
  const canSetEffort = acceptsEffort(host, selected)
  const level = canSetEffort ? pending?.thought_level ?? String(effort?.currentValue ?? '') : ''
  const noSettings = options.length === 0 || (host === 'cursor' && options.length === 1 && options[0] === MANUAL_MODE_OPTION)
  const live = model ? choicesOf(model) : []
  const cached = !live.length && (!current || conversation.phase.kind === 'ended' ||
    (noSettings && (conversation.phase.kind === 'opening' || conversation.needsUser)))
  const state = catalog.state(host)
  const listed = state.models
  const models: ChatChoice[] = !cached ? live : [
    { value: '', name: defaultModel() },
    ...listed.map(({ id, label }) => ({ value: id, name: label })),
  ]
  const levels = new Set(cached ? listed.flatMap(({ id }) => modelEfforts(host, id, catalog)) : [])
  const efforts: ChatChoice[] = effort && canSetEffort ? choicesOf(effort) : cached
    ? Array.from(levels, (value) => ({ value, name: effortLabel(value) }))
    : []
  return { selected, level, models, efforts, pending, provisional: cached ? state : undefined }
}

function showCatalogStatus(list: HTMLElement, state: AiModelCatalogState, refresh: () => void): void {
  const { fetching, failed, canFetch, fetchedAt, models } = state
  const status = list.createDiv({ attr: { role: 'status' } })
  if (fetching) status.createDiv({ text: t('aiChat.modelsLoading', 'Getting models…') })
  else if (failed) status.createDiv({ text: t('aiChat.modelsFailed', 'Could not get the model list.') })
  else if (!models.length) status.createDiv({ text: t('aiChat.modelsEmpty', 'No models listed. Use the default or choose another AI.') })
  if (models.length) {
    status.createDiv({ text: fetchedAt === null
      ? t('aiChat.modelsBuiltIn', 'Built-in models. Availability depends on the AI.')
      : t('aiChat.modelsSaved', 'Saved models. Availability depends on the AI.') })
  }
  if (!fetching && canFetch && (failed || !models.length)) {
    textButton(list, t('taskChuteView.addTask.aiModelRefresh', 'Get the latest models'), refresh, 'ai-chat-model-picker__refresh')
  }
}

/** Keep the search box and the trigger alive while ACP replaces the provisional lists. */
export class ChatModelPicker {
  private readonly trigger: HTMLButtonElement
  private unsubscribe?: () => void
  private popup?: {
    el: HTMLElement
    search: HTMLInputElement
    body: HTMLElement
    host: AiTaskHost
    effort?: string
    resizeEfforts?: () => void
  }
  private drawn = ''

  constructor(parent: HTMLElement, private options: ChatModelPickerOptions) {
    this.trigger = parent.createEl('button', {
      cls: 'clickable-icon ai-chat__picker ai-chat-model-picker__trigger',
      attr: { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
    })
    this.trigger.addEventListener('click', () => this.popup ? this.close() : this.open())
  }

  update(options: ChatModelPickerOptions): void {
    const { conversation, hosts } = options
    if (conversation !== this.options.conversation) this.close()
    this.options = options
    const drawn = JSON.stringify([conversation.host, conversation.options, conversation.pendingSettings, hosts, conversation.phase.kind])
    if (drawn === this.drawn) return
    this.drawn = drawn
    const { selected, level, models, efforts } = choices(options, conversation.host)
    const name = (list: ChatChoice[], id: string) => agentText(list.find(({ value }) => value === id)?.name ?? id)
    const agent = chatAgentName(conversation.host)
    const model = selected ? name(models, selected) : ''
    const effort = name(efforts, level)
    const title = [agent, model, effort].filter(Boolean).join(' · ')
    const text = [model || agent, effort].filter(Boolean).join(' · ')
    this.trigger.empty()
    this.trigger.setAttr('aria-label', title)
    createIconSpan(this.trigger, aiAgentIconId(conversation.host))
    this.trigger.createSpan({ cls: 'ai-chat-model-picker__title', text })
    createIconSpan(this.trigger, 'chevron-down')
    this.draw()
  }

  close(): void {
    if (!this.popup) return
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.trigger.ownerDocument.removeEventListener('pointerdown', this.outside, true)
    this.trigger.ownerDocument.defaultView?.removeEventListener('resize', this.resize)
    this.popup.el.remove()
    this.popup = undefined
    this.trigger.setAttr('aria-expanded', 'false')
  }

  private readonly outside = (event: PointerEvent): void => {
    const path = event.composedPath()
    if (this.popup && !path.includes(this.popup.el) && !path.includes(this.trigger)) this.close()
  }

  private readonly resize = (): void => {
    if (!this.popup) return
    const rect = this.trigger.getBoundingClientRect()
    this.popup.el.style.setProperty('--picker-left', `${rect.left}px`)
    this.popup.el.style.setProperty('--picker-top', `${rect.top}px`)
    this.popup.resizeEfforts?.()
  }

  private open(): void {
    const doc = this.trigger.ownerDocument
    const el = doc.body.createDiv({ cls: 'ai-chat-model-picker', attr: { role: 'dialog', 'aria-label': label() } })
    const search = el.createEl('input', {
      cls: 'ai-chat-model-picker__search-input',
      attr: { type: 'search', placeholder: t('aiChat.searchButton', 'Search'), 'aria-label': label() },
    })
    const body = el.createDiv({ cls: 'ai-chat-model-picker__body' })
    this.popup = { el, search, body, host: this.options.conversation.host }
    this.unsubscribe = this.options.catalog?.subscribe((host) => {
      if (this.popup?.host === host) this.draw()
    })
    this.resize()
    search.addEventListener('input', () => this.draw())
    el.addEventListener('keydown', (event) => this.handleKey(event))
    doc.addEventListener('pointerdown', this.outside, true)
    doc.defaultView?.addEventListener('resize', this.resize)
    this.trigger.setAttr('aria-expanded', 'true')
    this.draw()
    search.focus()
  }

  private draw(): void {
    const popup = this.popup
    if (!popup) return
    const { body, search, host } = popup
    const { hosts, conversation, catalog = builtIn } = this.options
    const { selected, level, models, efforts, pending, provisional } = choices(this.options, host)
    const focused = body.contains(body.ownerDocument.activeElement)
    body.empty()
    const agents = body.createDiv({ cls: 'ai-chat-model-picker__agents' })
    for (const agent of new Set([...hosts, conversation.host])) {
      const button = textButton(agents, '', () => {
        if (agent !== popup.host) {
          popup.host = agent
          popup.effort = undefined
          search.value = ''
          this.draw()
        }
        // Listing can start a CLI. Only do it for an AI the user explicitly selected.
        if (agent !== conversation.host) catalog.refreshIfStale(agent)
        search.focus()
      }, 'ai-chat-model-picker__host')
      button.dataset['host'] = agent
      button.setAttr('aria-label', chatAgentName(agent))
      button.setAttr('aria-pressed', String(host === agent))
      createIconSpan(button, aiAgentIconId(agent))
    }
    const list = body.createDiv({ cls: 'ai-chat-model-picker__models' })
    const query = search.value.trim().toLowerCase()
    const past = provisional !== undefined && host === conversation.host && conversation.phase.kind === 'ended'
    const choose = (pickedModel?: string) => {
      const model = pickedModel ?? selected
      const thought = popup.effort ?? (past && pickedModel === '' ? undefined : level)
      // ACP can offer levels outside the CLI presets. Check the list again after changing models.
      const settings: ChatModelSelection = {
        model: pickedModel ?? pending?.model ?? (selected || undefined),
        modelSource: pickedModel !== undefined ? 'explicit' : pending?.modelSource ?? 'current',
        thought_level: acceptsEffort(host, model) && thought ? thought : undefined,
        effortSource: popup.effort !== undefined ? 'explicit' : pending?.effortSource ?? 'current',
      }
      const changed = pickedModel !== undefined || popup.effort !== undefined
      this.close()
      this.trigger.focus()
      if (host !== conversation.host) this.options.onOpenNewTab(host, changed ? settings : pending ?? {})
      else if (changed) conversation.setWantedSettings(settings)
    }
    const warning = popup.effort && !efforts.some(({ value }) => value === popup.effort)
      ? list.createSpan({ text: t('aiChat.notice.effortUnavailable', 'The selected effort is unavailable. Choose another effort.') })
      : undefined
    if (provisional) showCatalogStatus(list, provisional, () => void catalog.refresh(host))
    let matches = 0
    for (const { value, name } of models) {
      const pastDefault = past && value === ''
      const title = pastDefault && pending?.model
        ? t('aiChat.keepConversationModel', 'Keep this conversation’s model')
        : agentText(name)
      if (![value, title].some((part) => part.toLowerCase().includes(query))) continue
      matches++
      const button = textButton(list, '', () => choose(value), 'ai-chat-model-picker__model')
      button.dataset['modelId'] = value
      button.disabled = pastDefault && !pending?.model
      const checked = !pastDefault && selected === value
      button.setAttr('aria-pressed', String(checked))
      button.createSpan({ cls: 'ai-chat-model-picker__model-title', text: title })
      if (checked) createIconSpan(button, 'check')
    }
    if (!models.length) {
      list.createSpan({ text: t('aiChat.modelsUnavailable', 'This AI did not offer any models. Try another AI.') })
    } else if (!matches && (!provisional || provisional.models.length)) {
      list.createSpan({ text: t('aiChat.noCommands', 'Nothing matches') })
    }
    const footer = body.createDiv({ cls: 'ai-chat-model-picker__footer' })
    const label = t('goals.aiPicker.effortItem', 'Effort')
    if (efforts.length) footer.createSpan({ text: label })
    const row = footer.createDiv({ cls: 'ai-chat-model-picker__efforts' })
    textButton(footer, t('aiChat.applyModel', 'Apply'), () => choose(), 'mod-cta')
    popup.resizeEfforts = () => {
      if (!efforts.length) return
      const active = row.ownerDocument.activeElement
      const focusedEffort = active?.getAttribute('data-effort')
      const restore = row.contains(active)
      row.empty()
      drawEfforts(row, label, efforts, popup.effort ?? level, value => {
        popup.effort = value
        warning?.remove()
      })
      if (restore) {
        const previous = Array.from(row.querySelectorAll('button')).find(button => button.dataset['effort'] === focusedEffort)
        const current = row.querySelector<HTMLElement>('select, [aria-pressed="true"]')
        ;(previous ?? current ?? row.querySelector('button'))?.focus({ preventScroll: true })
      }
    }
    popup.resizeEfforts()
    if (focused) search.focus()
  }

  private handleKey(event: KeyboardEvent): void {
    if (!this.popup || event.isComposing) return
    const { el, search } = this.popup
    const buttons = Array.from(el.querySelectorAll('button'))
    const models = buttons.filter((button) => !button.disabled && button.hasAttribute('data-model-id'))
    const active = el.ownerDocument.activeElement
    const index = models.findIndex((button) => button === active)
    const key = event.key
    if (key === 'Escape') {
      this.close()
      this.trigger.focus()
    } else if (key === 'Enter' && active === search) {
      const selected = models.find((button) => button.getAttribute('aria-pressed') === 'true')
      if (selected) selected.click()
      else if (search.value.trim()) models[0]?.click()
    } else if ((key === 'ArrowDown' || key === 'ArrowUp') && active?.hasAttribute('data-host')) {
      const hosts = buttons.filter((button) => button.hasAttribute('data-host'))
      const next = hosts.findIndex((button) => button === active) + (key === 'ArrowDown' ? 1 : -1)
      ;(hosts[next] ?? search).focus()
    } else if ((key === 'ArrowDown' || key === 'ArrowUp') && (active === search || index >= 0)) {
      const next = index < 0 && key === 'ArrowUp' ? models.length - 1 : index + (key === 'ArrowDown' ? 1 : -1)
      ;(models[next] ?? search).focus()
    } else if (key === 'ArrowLeft' && index >= 0) el.querySelector<HTMLButtonElement>('[data-host][aria-pressed="true"]')?.focus()
    else if (key === 'ArrowRight' && active?.hasAttribute('data-host')) {
      if (active.getAttribute('aria-pressed') !== 'true') (active as HTMLButtonElement).click()
      el.querySelector<HTMLButtonElement>('[data-model-id]:enabled')?.focus()
    } else if (key === 'Tab' && event.shiftKey && active === search) buttons.at(-1)?.focus()
    else if (key === 'Tab' && !event.shiftKey && active === buttons.at(-1)) search.focus()
    else return
    event.preventDefault()
    event.stopPropagation()
  }
}

function drawEfforts(row: HTMLElement, label: string, efforts: ChatChoice[], selected: string, pick: (value: string) => void): void {
  for (const { value, name } of efforts) {
    const button = textButton(row, agentText(name), () => {
      pick(value)
      row.querySelectorAll('button').forEach(other => other.setAttribute('aria-pressed', String(other === button)))
    }, 'ai-chat-model-picker__effort')
    button.dataset['effort'] = value
    button.setAttr('aria-pressed', String(selected === value))
  }
  if (row.scrollWidth <= row.clientWidth) return
  row.empty()
  const select = row.createEl('select', { cls: 'dropdown', attr: { 'aria-label': label } })
  if (!efforts.some(choice => choice.value === selected)) {
    select.createEl('option', { text: '—', attr: { value: selected, disabled: '' } })
  }
  for (const { value, name } of efforts) select.createEl('option', { text: agentText(name), attr: { value } })
  select.value = selected
  select.addEventListener('change', () => pick(select.value))
}
