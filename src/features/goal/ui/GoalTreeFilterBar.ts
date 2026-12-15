import { setIcon } from 'obsidian'
import { t } from '@/i18n'
import {
  TREE_ITEM_STATES,
  GOAL_TREE_DUE_CHOICES,
  GOAL_TREE_KIND_CHOICES,
  activeFilterCount,
  type GoalTreeDueChoice,
  type GoalTreeFilter,
  type GoalTreeKindChoice,
} from '../GoalTreeFilter'
import { goalStatusLabel } from './GoalFormModal'

/**
 * LEV-495: the goal tree's filter, one icon at the top right. It lights
 * while the tree is narrowed, and opens a panel with the three parts as
 * chips: state, today's list and whose task, several of each (a second
 * press takes one off). A chip applies at once. The panel ends with how many
 * projects and tasks are hidden and "Clear all".
 */

const DUE_CHOICES: readonly { value: GoalTreeDueChoice; label: () => string }[] = [
  { value: 'today', label: () => t('goals.filter.due.today', 'On today') },
  { value: 'not-today', label: () => t('goals.filter.due.notToday', 'Not on today') },
]

const KIND_CHOICES: readonly { value: GoalTreeKindChoice; label: () => string; icon: string }[] = [
  { value: 'human', label: () => t('goals.filter.kind.human', 'Human'), icon: 'user' },
  { value: 'ai', label: () => t('goals.filter.kind.ai', 'AI'), icon: 'bot' },
]

/** No condition: every state, on today or not, anyone's task. */
const CLEARED: GoalTreeFilter = { states: [], due: [], kind: [] }

export interface FilterControlOptions {
  filter: GoalTreeFilter
  /** Projects and tasks the filter leaves out. */
  hiddenCount: number
  /** Whether the panel is open. */
  open: boolean
  /** Saves a filter (every chip, "Clear all"). */
  onChange: (filter: GoalTreeFilter) => void
  /** Opens or closes the panel. */
  onOpen: (open: boolean) => void
}

export function renderFilterControl(parent: HTMLElement, options: FilterControlOptions): void {
  const { filter, open } = options
  const active = activeFilterCount(filter) > 0
  const wrap = parent.createDiv({ cls: 'goal-tree-filter' })
  const label = t('goals.filter.button', 'Filter')
  const button = wrap.createEl('button', {
    cls: `clickable-icon goal-tree-filter__button${active ? ' is-active' : ''}${open ? ' is-open' : ''}`,
    attr: { type: 'button', 'aria-label': label, 'aria-haspopup': 'dialog', 'aria-expanded': String(open) },
  })
  setIcon(button, 'list-filter')
  if (active) button.createSpan({ cls: 'goal-tree-filter__dot', attr: { 'aria-hidden': 'true' } })
  button.addEventListener('click', (event) => {
    event.preventDefault()
    // Kept from the document, which closes the panel on a click elsewhere.
    event.stopPropagation()
    options.onOpen(!open)
  })
  if (open) renderPanel(wrap, options)
}

function renderPanel(wrap: HTMLElement, options: FilterControlOptions): void {
  const { filter, onChange } = options
  const panel = wrap.createDiv({ cls: 'goal-tree-filter__panel', attr: { role: 'dialog' } })
  // Opened under the icon, its right edge on the icon's; on a narrow screen it
  // would run off the left, so it moves right until it is on the screen. The
  // icon still moves after this (the buttons after it are drawn later), so it
  // is placed once on the page and again whenever the row around the icon
  // changes size.
  const win = wrap.win
  win.requestAnimationFrame(() => placeOnScreen(panel))
  const Observer = wrap.ownerDocument.defaultView?.ResizeObserver
  if (Observer) {
    const observer = new Observer(() => {
      if (!panel.isConnected) {
        observer.disconnect()
        return
      }
      placeOnScreen(panel)
    })
    observer.observe(wrap.parentElement ?? wrap)
  }
  // A click inside redraws the panel; it must not reach the document and close it.
  panel.addEventListener('click', (event) => event.stopPropagation())

  const states = section(panel, t('goals.filter.statesLabel', 'State'), 'states')
  for (const state of TREE_ITEM_STATES) {
    const selected = filter.states.includes(state)
    chip(states, state, goalStatusLabel(state), selected, () =>
      onChange({ ...filter, states: toggle(TREE_ITEM_STATES, filter.states, state) }),
    )
  }

  const due = section(panel, t('goals.filter.dueLabel', "Today's list"), 'due')
  for (const choice of DUE_CHOICES) {
    const selected = filter.due.includes(choice.value)
    chip(due, choice.value, choice.label(), selected, () =>
      onChange({ ...filter, due: toggle(GOAL_TREE_DUE_CHOICES, filter.due, choice.value) }),
    )
  }

  const kind = section(panel, t('goals.filter.kindLabel', 'Whose task'), 'kind')
  for (const choice of KIND_CHOICES) {
    const selected = filter.kind.includes(choice.value)
    chip(
      kind,
      choice.value,
      choice.label(),
      selected,
      () => onChange({ ...filter, kind: toggle(GOAL_TREE_KIND_CHOICES, filter.kind, choice.value) }),
      choice.icon,
    )
  }

  const footer = panel.createDiv({ cls: 'goal-tree-filter__footer' })
  footer.createSpan({
    cls: 'goal-tree-filter__hidden',
    text: options.hiddenCount > 0 ? t('goals.filter.hidden', '{count} hidden', { count: options.hiddenCount }) : '',
  })
  if (activeFilterCount(filter) > 0) {
    const clear = footer.createEl('a', { cls: 'goal-tree-filter__clear', href: '#', text: t('goals.filter.clear', 'Clear all') })
    clear.addEventListener('click', (event) => {
      event.preventDefault()
      onChange({ ...CLEARED })
    })
  }
}

/** The chosen values with one turned on or off, in the order of every choice. */
function toggle<T extends string>(choices: readonly T[], chosen: readonly T[], value: T): T[] {
  return choices.filter((c) => (c === value ? !chosen.includes(c) : chosen.includes(c)))
}

let sectionIds = 0

function section(panel: HTMLElement, heading: string, part: string): HTMLElement {
  // Named by its heading, not aria-label: Obsidian shows an aria-label as a tooltip over the whole group.
  const group = panel.createDiv({ cls: 'goal-tree-filter__section', attr: { role: 'group', 'data-part': part } })
  const title = group.createDiv({ cls: 'goal-tree-filter__heading', text: heading })
  title.id = `goal-tree-filter-${++sectionIds}`
  group.setAttr('aria-labelledby', title.id)
  return group.createDiv({ cls: 'goal-tree-filter__options' })
}

/** A choice as a chip that is on or off; a press applies at once. */
function chip(
  parent: HTMLElement,
  value: string,
  label: string,
  selected: boolean,
  onPick: () => void,
  icon?: string,
): void {
  const button = parent.createEl('button', {
    cls: `goal-tree-filter__choice${selected ? ' is-selected' : ''}`,
    attr: { type: 'button', 'aria-pressed': String(selected), 'data-value': value },
  })
  if (icon) setIcon(button.createSpan({ cls: 'goal-tree-filter__choice-icon' }), icon)
  button.createSpan({ text: label })
  button.addEventListener('click', (event) => {
    event.preventDefault()
    onPick()
  })
}

/** The screen's edge a panel keeps away from. */
const SCREEN_MARGIN = 8

/** Places the panel from where it hangs by default, so an earlier move does not count twice. */
function placeOnScreen(panel: HTMLElement): void {
  if (!panel.isConnected) return
  panel.style.removeProperty('right')
  panel.style.removeProperty('max-width')
  keepOnScreen(panel)
}

function keepOnScreen(panel: HTMLElement): void {
  if (!panel.isConnected) return
  // What scrolls or clips around the panel cuts off what runs past its edges, which may sit inside the screen's.
  const clip = clippingBounds(panel)
  const minLeft = Math.max(SCREEN_MARGIN, clip.left + SCREEN_MARGIN)
  const maxRight = Math.min(panel.win.innerWidth - SCREEN_MARGIN, clip.right - SCREEN_MARGIN)
  if (maxRight > minLeft) panel.style.maxWidth = `${maxRight - minLeft}px`
  const rect = panel.getBoundingClientRect()
  // `right` pushes the panel left when positive, right when negative.
  let shift = 0
  if (rect.right > maxRight) shift = rect.right - maxRight
  if (rect.left - shift < minLeft) shift = rect.left - minLeft
  if (shift !== 0) panel.style.right = `${shift}px`
}

/** The edges of the nearest box around `el` that cuts off what overflows it (the window when none). */
function clippingBounds(el: HTMLElement): { left: number; right: number } {
  const win = el.win
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (win.getComputedStyle(box).overflowX !== 'visible') {
      const rect = box.getBoundingClientRect()
      return { left: rect.left, right: rect.right }
    }
  }
  return { left: 0, right: win.innerWidth }
}
