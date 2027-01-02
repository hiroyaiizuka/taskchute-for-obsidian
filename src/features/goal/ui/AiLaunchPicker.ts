import { Menu, Notice, type MenuItem } from 'obsidian'
import type { TaskChutePluginLike } from '@/types'
import { t } from '@/i18n'
import type { AiTaskHost } from '@/features/ai-task/types'
import { getAiAgent } from '@/features/ai-task/agents'
import { AI_REASONING_BUDGETS } from '@/features/ai-task/config/AiTaskAdvancedOptions'
import { agentDefaults, modelEfforts, type AiEffort, type AiLaunchChoice } from '@/features/ai-task/config/aiLaunchChoice'
import { getEnabledAiHosts, resolveDefaultAiHost } from '@/features/ai-task/config/enabledAgents'
import { AiModelCatalog } from '@/features/ai-task/models/AiModelCatalog'
import { createAgentCliDetector } from '@/features/ai-task/services/detectAgentCli'
import { aiAgentIconId } from '@/features/ai-task/ui/agentIcons'
import { openMenuAt } from '@/features/ai-task/ui/chat/chatPicker'
import { effortLabel } from '@/features/ai-task/ui/effortLabel'
import { goalSessionUnavailableReason, offerProForGoalSession } from '../goalSession'
import { canUsePickedLaunch, checkPickedEffort, notifyPickChanged, notifyPickUnavailable } from '../pickedLaunchSupport'

/** After a click elsewhere, its own target must survive until the click is over. */
const REDRAW_AFTER_CLICK_MS = 250

type Target = 'goal' | 'project' | 'task'
type PickerPlugin = Pick<TaskChutePluginLike, 'app' | 'manifest' | 'settings' | 'pathManager'> & {
  licenseManager?: { isActive(): boolean }
  aiTaskManager?: unknown
}

interface ActivePicker {
  anchor: HTMLElement
  cancel: () => void
  current: () => boolean
  redraw?: () => void
}

/** Every level an AI may offer, lowest first. */
const AI_REASONING_LEVELS = [...new Set(Object.values(AI_REASONING_BUDGETS).flat())]

const active = new WeakMap<Document, ActivePicker>()

/** Coalesce background updates without discarding the row that owns the picker. */
export function deferPickerRedraw(root: HTMLElement, redraw: () => void): boolean {
  const picker = active.get(root.ownerDocument)
  if (!picker || !root.contains(picker.anchor)) return false
  if (!picker.current()) {
    picker.redraw = undefined
    picker.cancel()
    return false
  }
  picker.redraw = redraw
  return true
}

export function aiPickerWithin(root: HTMLElement): ActivePicker['cancel'] | undefined {
  const picker = active.get(root.ownerDocument)
  return picker && root.contains(picker.anchor) ? picker.cancel : undefined
}

interface MenuKey {
  key: string | null
  func: (...pressed: unknown[]) => unknown
}

/**
 * Enter on a row that opens a list opens it, as the right arrow does. On its
 * own Obsidian then closes the whole menu, and keeps the keys for a list that
 * is gone. The keys of a menu are not in Obsidian's types.
 */
function openListsOnEnter(menu: Menu): void {
  const { scope, dom } = menu as Menu & { scope?: { keys?: MenuKey[] }; dom?: HTMLElement }
  const keys = scope?.keys ?? []
  const enter = keys.find(({ key }) => key === 'Enter')
  const right = keys.find(({ key }) => key === 'ArrowRight')
  if (!enter || !right) return
  const press = enter.func
  enter.func = (...pressed) => {
    // A list takes the keys a moment after it opened; an Enter before that is still this menu's.
    const selected = dom?.querySelector('.menu-item.selected')
    return (selected?.classList.contains('has-submenu') ? right.func : press)(...pressed)
  }
}

/** Drawn by Obsidian on every system: a Mac's own menu shows no logos and cannot change while open. */
function plainMenu(menu: Menu): Menu {
  return menu.setUseNativeMenu(false)
}

/** `setSubmenu` works in every Obsidian this plugin supports, but its types leave it out. */
function submenuOf(item: MenuItem): Menu {
  return plainMenu((item as MenuItem & { setSubmenu(): Menu }).setSubmenu())
}

/** A row's name with a faint note at its right end. */
function titled(title: string, note: string, shown = true): DocumentFragment {
  return createFragment((fragment) => {
    fragment.appendText(title)
    fragment.createSpan({ cls: 'ai-launch-menu__note', text: note }).classList.toggle('is-blank', !shown)
  })
}

/**
 * Covers the dialog the button is in while the menu is open: the click that
 * closes the menu must not reach the dialog, which would close too.
 */
function shieldDialog(anchor: HTMLElement, win: Window): () => void {
  const shield = anchor.closest<HTMLElement>('.modal-container')?.createDiv({ cls: 'ai-launch-menu-shield' })
  let pressed = false
  shield?.addEventListener('mousedown', (event) => {
    pressed = event.button === 0
    event.preventDefault()
  })
  shield?.addEventListener('click', event => event.stopPropagation())
  return () => {
    if (!pressed) shield?.remove()
    // The click comes right after the button goes up, wherever that is; then the dialog is free again.
    else win.addEventListener('mouseup', () => win.setTimeout(() => shield?.remove()), { capture: true, once: true })
  }
}

/**
 * "AI ▾": Obsidian's menu with Advance and Brainstorm, each listing the AIs.
 * No note, settings or timer changes until the caller receives a choice.
 */
export function pickAiLaunch(
  anchor: HTMLElement, plugin: PickerPlugin, target: Target, brainstormOnly = false,
  options: { current?: () => boolean; effort?: AiEffort | null } = {},
): Promise<AiLaunchChoice | null> {
  const doc = anchor.ownerDocument
  active.get(doc)?.cancel()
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
  const win = doc.defaultView!

  return new Promise(resolve => {
    /** While an effort is being chosen: only its own list closes, the AIs stay open for the start itself. */
    let choosingEffort = false
    // A row of Obsidian 1.16 closes every menu above its own by `hide()`; before, its click did on the way to the window.
    const heldOpen = (list: Menu): Menu => {
      const hide = list.hide.bind(list)
      list.hide = () => choosingEffort ? list : hide()
      return list
    }
    const menu = heldOpen(plainMenu(new Menu()))
    openListsOnEnter(menu)
    const unshield = shieldDialog(anchor, win)
    let closed = false
    let clickedElsewhere = false
    /** For this start only; null leaves each AI on its own default. */
    let effort: AiEffort | null = options.effort ?? null
    const detected = new Set<AiTaskHost>()
    const missing = new Set<AiTaskHost>()
    const updates: (() => void)[] = []
    const update = () => updates.forEach(run => run())

    const finish = (choice: AiLaunchChoice | null | (() => Promise<AiLaunchChoice | null>)) => {
      if (closed) return
      closed = true
      choosingEffort = false
      active.delete(doc)
      stopWatching()
      observer.disconnect()
      win.removeEventListener('mousedown', noteClick, true)
      menu.hide()
      unshield()
      anchor.setAttribute('aria-expanded', 'false')
      resolve(typeof choice === 'function' ? choice() : choice)
      // Deliver the choice against the original button before replacing it.
      const redraw = picker.redraw
      if (!redraw) return
      if (clickedElsewhere) win.setTimeout(redraw, REDRAW_AFTER_CLICK_MS)
      else void Promise.resolve().then(redraw)
    }
    const noteClick = (event: MouseEvent) => {
      clickedElsewhere = !(event.target as HTMLElement).closest?.('.menu')
    }

    /** An effort goes to the AI with a model; without one the task note or the CLI decides both. */
    const offers = (host: AiTaskHost, level: AiEffort) => {
      const { modelId } = agentDefaults(settings, host, catalog)
      return modelId !== '' && (level === 'automatic' || modelEfforts(host, modelId, catalog).some(other => other === level))
    }

    const start = (host: AiTaskHost, mode: AiLaunchChoice['mode']) => {
      if (closed) return
      if (!picker.current()) {
        notifyPickChanged()
        return finish(null)
      }
      if (manager !== plugin.aiTaskManager) {
        notifyPickUnavailable()
        return finish(null)
      }
      const denial = goalSessionUnavailableReason(plugin)
      if (denial || offerProForGoalSession(plugin) || !getEnabledAiHosts(plugin.settings).includes(host)) {
        if (denial) new Notice(denial)
        return finish(null)
      }
      const defaults = agentDefaults(settings, host, catalog)
      const choice = { host, modelId: defaults.modelId, effort: effort ?? defaults.effort, mode }
      finish(checkPickedEffort(choice, manager) ? choice : null)
    }

    const addAis = (list: Menu, mode: AiLaunchChoice['mode']) => {
      for (const host of hosts) {
        const { label } = getAiAgent(host)
        const name = t(`taskChuteView.${label.key}`, label.fallback)
        list.addItem((item) => {
          item.setIcon(aiAgentIconId(host)).setChecked(host === preferred).onClick(() => start(host, mode))
          updates.push(() => {
            item.setDisabled(!detected.has(host) || (effort !== null && !offers(host, effort)))
            // The note takes its room from the start: an open menu that grows would cover the one beside it.
            item.setTitle(titled(name, t('settings.aiTask.notDetected', 'Not detected'), missing.has(host)))
          })
        })
      }
      addEfforts(list)
    }

    const addEfforts = (list: Menu) => {
      // Rows cannot join an open menu, so a level the models may still turn out to offer is there, off.
      const withModel = hosts.filter(host => agentDefaults(settings, host, catalog).modelId)
      const levels = AI_REASONING_LEVELS.filter(level => withModel.some(host => AI_REASONING_BUDGETS[host].includes(level)))
      if (!levels.length) return
      const ownDefault = withModel.some(host => (settings.aiTaskAgentDefaults?.[host]?.effort ?? 'automatic') !== 'automatic')
      const choices: (AiEffort | null)[] = [null, ...(ownDefault ? ['automatic' as const] : []), ...levels]
      const nameOf = (level: AiEffort | null) => level === null ? t('goals.aiPicker.default', 'Default') : effortLabel(level)
      list.addSeparator()
      list.addItem((parent) => {
        parent.setIcon('brain')
        updates.push(() => parent.setTitle(titled(t('goals.aiPicker.effortItem', 'Effort'), nameOf(effort))))
        const efforts = submenuOf(parent)
        for (const level of choices) {
          efforts.addItem((item) => {
            item.setTitle(nameOf(level)).onClick((event) => {
              event.stopPropagation()
              choosingEffort = true
              win.setTimeout(() => { choosingEffort = false })
              effort = level
              update()
            })
            updates.push(() => {
              // Obsidian does not draw a tick again once it was taken off, so the icon is the tick.
              item.setIcon(effort === level ? 'check' : null)
              item.setDisabled(level !== null && !hosts.some(host => offers(host, level)))
            })
          })
        }
      })
    }

    menu.addItem(item => item.setTitle(t(`goals.aiPicker.${target}`, 'Ask AI')).setIsLabel(true))
    if (brainstormOnly) addAis(menu, 'brainstorm')
    else {
      menu.addItem((item) => {
        item.setTitle(t('goals.aiPicker.advance', 'Advance')).setIcon('play')
        const list = heldOpen(submenuOf(item))
        openListsOnEnter(list)
        addAis(list, 'advance')
      })
      menu.addItem((item) => {
        item.setTitle(t('goals.aiPicker.brainstorm', 'Brainstorm')).setIcon('message-circle')
        const list = heldOpen(submenuOf(item))
        openListsOnEnter(list)
        addAis(list, 'brainstorm')
      })
    }
    update()

    const stopWatching = catalog.subscribe(() => {
      // An effort the AIs no longer offer goes back to their own defaults.
      const chosen = effort
      if (chosen !== null && !hosts.some(host => offers(host, chosen))) effort = null
      update()
    })
    const observer = new MutationObserver(() => {
      if (!anchor.isConnected) finish(null)
    })
    observer.observe(doc.body, { childList: true, subtree: true })
    const picker: ActivePicker = {
      anchor,
      cancel: () => finish(null),
      current: () => anchor.isConnected && (options.current?.() ?? true),
    }
    active.set(doc, picker)
    win.addEventListener('mousedown', noteClick, true)
    // Closed by the choice of an effort all the same, it opens again with that effort rather than end in silence.
    menu.onHide(() => finish(choosingEffort ? () => pickAiLaunch(anchor, plugin, target, brainstormOnly, { ...options, effort }) : null))
    anchor.setAttribute('aria-expanded', 'true')
    // The menu takes no focus itself, so Escape comes back to the button.
    anchor.focus({ preventScroll: true })
    openMenuAt(menu, anchor)

    const detector = createAgentCliDetector(() => settings)
    for (const host of hosts) {
      // Someone who only launches from here must still get the CLI's current efforts.
      catalog.refreshIfStale(host)
      void detector.detect(host).then(found => {
        if (closed) return
        ;(found ? detected : missing).add(host)
        update()
      })
    }
  })
}
