import { Notice, Scope, setIcon } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { t } from '@/i18n'
import type { AiTaskHost } from '@/features/ai-task/types'
import { getAiAgent } from '@/features/ai-task/agents'
import { agentDefaults, modelEfforts, type AiEffort, type AiLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import { getEnabledAiHosts, resolveDefaultAiHost } from '@/features/ai-task/config/enabledAgents'
import { AiModelCatalog } from '@/features/ai-task/models/AiModelCatalog'
import { createAgentCliDetector } from '@/features/ai-task/services/detectAgentCli'
import { renderAiAgentIcon } from '@/features/ai-task/ui/agentIcons'
import { effortLabel } from '@/features/ai-task/ui/effortLabel'
import { goalSessionUnavailableReason, offerProForGoalSession } from '../goalSession'
import { canUsePickedLaunch, checkPickedEffort, notifyPickChanged, notifyPickUnavailable } from '../pickedLaunchSupport'

type Target = 'goal' | 'project' | 'task'
type PickerPlugin = Pick<TaskChutePluginLike, 'app' | 'manifest' | 'settings' | 'pathManager'> & {
  licenseManager?: { isActive(): boolean }
  aiTaskManager?: unknown
}

interface ActivePicker {
  anchor: HTMLElement
  cancel: (focus?: boolean) => void
  current: () => boolean
  redraw?: () => void
}

const active = new WeakMap<Document, ActivePicker>()

/** Coalesce background updates without discarding the row that owns the picker. */
export function deferPickerRedraw(root: HTMLElement, redraw: () => void): boolean {
  const picker = active.get(root.ownerDocument)
  if (!picker || !root.contains(picker.anchor)) return false
  if (!picker.current()) {
    picker.redraw = undefined
    picker.cancel(false)
    return false
  }
  picker.redraw = redraw
  return true
}

export function aiPickerWithin(root: HTMLElement): ActivePicker['cancel'] | undefined {
  const picker = active.get(root.ownerDocument)
  return picker && root.contains(picker.anchor) ? picker.cancel : undefined
}

/** No note, settings or timer changes until the caller receives a choice. */
export function pickAiLaunch(
  anchor: HTMLElement, plugin: PickerPlugin, target: Target, brainstormOnly = false,
  options: { taskHost?: AiTaskHost; scope?: Scope; current?: () => boolean } = {},
): Promise<AiLaunchChoice | null> {
  const doc = anchor.ownerDocument
  active.get(doc)?.cancel(false)
  if (offerProForGoalSession(plugin)) return Promise.resolve(null)
  const reason = goalSessionUnavailableReason(plugin)
  if (reason) {
    new Notice(reason)
    return Promise.resolve(null)
  }
  const manager = plugin.aiTaskManager
  if (!canUsePickedLaunch(manager)) return Promise.resolve(null)
  const catalog = manager.getModelCatalog?.() ?? new AiModelCatalog(plugin.app)
  const { settings } = plugin
  const preferred = resolveDefaultAiHost(settings)
  const hosts = [preferred, ...getEnabledAiHosts(settings).filter(host => host !== preferred)]
  const detector = createAgentCliDetector(() => settings)
  const win = doc.defaultView!
  const modal = anchor.closest<HTMLElement>('.modal-container')
  const root = modal ?? doc.body
  // The first outside click in an editor cancels only the choice.
  const shield = modal?.createDiv({ cls: 'ai-launch-picker-shield' })
  const heading = t(`goals.aiPicker.${target}`, 'Ask AI')
  const panel = root.createDiv({ cls: 'ai-launch-picker', attr: { role: 'dialog', 'aria-label': heading, tabindex: '-1' } })
  const button = (parent: HTMLElement, cls: string) => parent.createEl('button', { cls, attr: { type: 'button' } })
  const badge = (parent: HTMLElement) => parent.createSpan({ cls: 'ai-launch-picker__badge', text: t('goals.aiPicker.default', 'Default') })
  panel.createDiv({ cls: 'ai-launch-picker__heading', text: heading })
  let mode: AiLaunchChoice['mode'] = brainstormOnly ? 'brainstorm' : 'advance'
  const updateLabels: (() => void)[] = []
  if (!brainstormOnly) {
    const bar = panel.createDiv({ cls: 'ai-launch-picker__modes' })
    for (const value of ['advance', 'brainstorm'] as const) {
      const control = button(bar, 'ai-launch-picker__mode')
      control.dataset.mode = value
      setIcon(control.createSpan(), value === 'advance' ? 'play' : 'messages-square')
      control.createSpan({ text: value === 'advance' ? t('goals.aiPicker.advance', 'Advance') : t('goals.aiPicker.brainstorm', 'Brainstorm') })
      updateLabels.push(() => control.setAttribute('aria-pressed', String(mode === value)))
      control.addEventListener('click', () => {
        mode = value
        updateLabels.forEach(update => update())
      })
    }
  }

  return new Promise(resolve => {
    // Obsidian can handle Escape before the DOM listener in an editor.
    const escapeScope = options.scope && plugin.app.keymap && typeof Scope === 'function' ? new Scope(options.scope) : null
    let closed = false
    const rows = new Map<AiTaskHost, () => void>()
    const stopWatching = catalog.subscribe(host => rows.get(host)?.())
    const position = () => {
      const rect = anchor.getBoundingClientRect()
      const left = Math.max(8, Math.min(rect.left, win.innerWidth - panel.offsetWidth - 8))
      const top = Math.max(8, Math.min(rect.bottom + 4, win.innerHeight - panel.offsetHeight - 8))
      panel.style.setProperty('--picker-x', `${left}px`)
      panel.style.setProperty('--picker-y', `${top}px`)
    }
    const finish = (choice: AiLaunchChoice | null, focus = true) => {
      if (closed) return
      closed = true
      active.delete(doc)
      if (escapeScope) plugin.app.keymap.popScope(escapeScope)
      stopWatching()
      observer.disconnect()
      doc.removeEventListener('mousedown', outside, true)
      doc.removeEventListener('click', outside, true)
      win.removeEventListener('keydown', keydown, true)
      win.removeEventListener('resize', position)
      panel.remove()
      shield?.remove()
      anchor.setAttribute('aria-expanded', 'false')
      if (focus && anchor.isConnected) anchor.focus({ preventScroll: true })
      resolve(choice)
      // Deliver the choice against the original button before replacing it.
      const redraw = picker.redraw
      if (redraw) void Promise.resolve().then(redraw)
    }
    const outside = (event: MouseEvent) => {
      const target = event.target as Node
      if (panel.contains(target)) return
      if (modal?.contains(target)) {
        // Keep the shield until click so the same gesture cannot close the editor.
        event.preventDefault()
        event.stopImmediatePropagation()
        if (event.type === 'click') finish(null)
        return
      }
      finish(null, false)
    }
    const isFront = () => {
      const modals = doc.querySelectorAll('.modal-container:not([hidden]):not([aria-hidden="true"])')
      return !modals.length || modals[modals.length - 1] === modal
    }
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!isFront()) return
        event.preventDefault()
        event.stopImmediatePropagation()
        finish(null)
        return
      }
      if (event.target !== doc && event.target !== win && !panel.contains(event.target as Node)) return
      if (!['Tab', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
      const items = Array.from(panel.querySelectorAll<HTMLButtonElement>('button:enabled'))
        .filter(item => !item.closest('[hidden]'))
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!items.length) {
        panel.focus()
        return
      }
      const index = items.findIndex(item => item === doc.activeElement)
      const back = event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey)
      const next = back ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length
      items[next].focus()
    }
    const observer = new MutationObserver(() => {
      if (!anchor.isConnected || !panel.isConnected) finish(null, false)
    })
    observer.observe(doc.body, { childList: true, subtree: true })
    const picker: ActivePicker = {
      anchor,
      cancel: focus => finish(null, focus),
      current: () => anchor.isConnected && (options.current?.() ?? true),
    }
    active.set(doc, picker)
    if (escapeScope) {
      escapeScope.register([], 'Escape', () => {
        if (!isFront()) return true
        finish(null)
        return false
      })
      plugin.app.keymap.pushScope(escapeScope)
    }
    anchor.setAttribute('aria-expanded', 'true')
    doc.addEventListener('mousedown', outside, true)
    doc.addEventListener('click', outside, true)
    win.addEventListener('keydown', keydown, true)
    win.addEventListener('resize', position)

    let fold: (() => void) | undefined
    for (const host of hosts) {
      const agent = getAiAgent(host)
      const name = t(`taskChuteView.${agent.label.key}`, agent.label.fallback)
      const defaults = agentDefaults(settings, host, catalog)
      const savedEffort = settings.aiTaskAgentDefaults?.[host]?.effort
      const { modelId } = defaults
      let effort = defaults.effort
      const row = panel.createDiv({ cls: 'ai-launch-picker__row is-disabled' })
      const start = button(row, 'ai-launch-picker__start')
      start.dataset.aiStart = host
      start.disabled = true
      renderAiAgentIcon(start, host, 24)
      const text = start.createSpan({ cls: 'ai-launch-picker__text' })
      const title = text.createSpan({ cls: 'ai-launch-picker__title' })
      const action = title.createSpan()
      updateLabels.push(() => {
        action.textContent = mode === 'advance'
          ? t('goals.aiPicker.advanceWith', 'Advance with {agent}', { agent: name })
          : t('goals.aiPicker.brainstormWith', 'Brainstorm with {agent}', { agent: name })
      })
      if (host === preferred) badge(title)
      const useTaskSettings = target === 'task' && host === options.taskHost && !modelId
      const model = text.createSpan({
        cls: 'ai-launch-picker__model',
        text: useTaskSettings
          ? t('goals.aiPicker.taskSettings', 'Use task settings')
          : catalog.find(host, modelId)?.label ?? (modelId || effortLabel('automatic')),
      })
      if (!modelId && !useTaskSettings) {
        void catalog.defaultModel(host).then(label => {
          if (label && !closed) model.textContent = label
        })
      }
      start.addEventListener('click', () => {
        if (closed || start.disabled) return
        if (!picker.current()) {
          notifyPickChanged()
          finish(null, false)
          return
        }
        if (manager !== plugin.aiTaskManager) {
          notifyPickUnavailable()
          finish(null)
          return
        }
        const denial = goalSessionUnavailableReason(plugin)
        if (denial || offerProForGoalSession(plugin) || !getEnabledAiHosts(plugin.settings).includes(host)) {
          if (denial) new Notice(denial)
          finish(null)
          return
        }
        const choice = { host, modelId, effort, mode }
        if (!checkPickedEffort(choice, manager)) {
          refreshEffort()
          return
        }
        finish(choice)
      })
      let toggle: HTMLButtonElement | undefined
      let previousLevels: string | undefined
      const refreshEffort = () => {
        if (modelId) model.textContent = catalog.find(host, modelId)?.label ?? modelId
        const levels = modelEfforts(host, modelId, catalog)
        if (previousLevels === levels.join()) return
        previousLevels = levels.join()
        const expanded = toggle?.getAttribute('aria-expanded') === 'true'
        const focused = row.contains(doc.activeElement) && !start.contains(doc.activeElement)
        if (expanded) fold?.()
        while (start.nextSibling) start.nextSibling.remove()
        toggle = undefined
        const defaultEffort = levels.find(level => level === savedEffort) ?? 'automatic'
        if (effort !== 'automatic' && !levels.includes(effort)) effort = 'automatic'
        if (!levels.length) {
          row.createSpan({ cls: 'ai-launch-picker__dash', text: '—' })
          if (focused) start.focus()
          position()
          return
        }
        const control = button(row, 'ai-launch-picker__effort')
        toggle = control
        control.disabled = start.disabled
        control.dataset.aiEffort = host
        const choices = row.createDiv({ cls: 'ai-launch-picker__choices' })
        const update = () => {
          control.textContent = effortLabel(effort) + ' ▾'
          control.setAttribute('aria-label', t('goals.aiPicker.effortFor', 'Effort for {agent}', { agent: name }) + ' ' + effortLabel(effort))
          control.classList.toggle('is-changed', effort !== defaultEffort)
          for (const el of Array.from(choices.children)) el.setAttribute('aria-pressed', String(el.getAttribute('data-effort') === effort))
        }
        const collapse = () => {
          choices.hidden = true
          control.setAttribute('aria-expanded', 'false')
          fold = undefined
        }
        choices.hidden = !expanded
        control.setAttribute('aria-expanded', String(expanded))
        if (expanded) fold = collapse
        control.addEventListener('click', () => {
          const expand = choices.hidden
          fold?.()
          if (expand) {
            choices.hidden = false
            control.setAttribute('aria-expanded', 'true')
            fold = collapse
          }
          position()
        })
        const options: AiEffort[] = ['automatic', ...levels]
        for (const value of options) {
          const option = button(choices, 'ai-launch-picker__choice')
          option.dataset.effort = value
          option.textContent = effortLabel(value)
          if (defaultEffort === value) badge(option)
          option.addEventListener('click', () => {
            effort = value
            update()
            collapse()
            position()
            control.focus()
          })
        }
        update()
        if (focused) control.focus()
        position()
      }
      rows.set(host, refreshEffort)
      refreshEffort()
      // Someone who only launches from here must still get the CLI's current efforts.
      catalog.refreshIfStale(host)
      void detector.detect(host).then(found => {
        if (closed) return
        row.classList.toggle('is-disabled', !found)
        start.disabled = !found
        if (toggle) toggle.disabled = !found
        if (!found) row.title = t('settings.aiTask.notDetected', 'Not detected')
      })
    }
    updateLabels.forEach(update => update())
    panel.createDiv({ cls: 'ai-launch-picker__hint', text: t('goals.aiPicker.hint', 'Choose a row to start.') })
    position()
    panel.focus()
  })
}
