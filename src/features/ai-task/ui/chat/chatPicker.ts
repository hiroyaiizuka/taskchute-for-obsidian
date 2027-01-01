import { Menu, Platform } from 'obsidian'
import { createIconSpan } from '@/ui/icons'

export interface PickerChoice {
  value: string
  name: string
  /** On the button, where the name alone says too little. */
  short?: string
  icon?: string
}

export interface PickerOptions {
  label: string
  choices: readonly PickerChoice[]
  value: string
  /** Why it cannot be changed now. */
  locked?: string
  /** Capture the menu's context at open and compare against the live choice on click. */
  checkSelection?(): (value: string) => boolean
  onPick(value: string): void
}

export function pickerButton(parent: HTMLElement, text: string, label: string, popup?: 'menu' | 'dialog'): HTMLButtonElement {
  const button = parent.createEl('button', {
    cls: 'clickable-icon ai-chat__picker',
    attr: { type: 'button', 'aria-label': label },
  })
  button.createSpan({ text })
  if (popup) {
    createIconSpan(button, 'chevron-down')
    button.setAttr('aria-haspopup', popup)
  } else {
    button.addClass('is-locked')
    button.setAttr('aria-disabled', 'true')
  }
  return button
}

/** A text button that opens Obsidian's menu with the choices, the current one ticked. */
export function chatPicker(parent: HTMLElement, options: PickerOptions): HTMLButtonElement {
  const { label, choices, value, locked } = options
  const current = choices.find((choice) => choice.value === value)
  const button = pickerButton(parent, current?.short ?? current?.name ?? value, locked ?? label, locked === undefined ? 'menu' : undefined)
  if (locked !== undefined) return button
  button.addEventListener('click', () => {
    const menu = new Menu()
    const changed = options.checkSelection?.() ?? ((candidate: string) => candidate !== value)
    for (const choice of choices) {
      menu.addItem((item) => {
        item.setTitle(choice.name).setChecked(choice.value === value)
        if (choice.icon) item.setIcon(choice.icon)
        item.onClick(() => {
          if (changed(choice.value)) options.onPick(choice.value)
        })
      })
    }
    openMenuAt(menu, button)
  })
  return button
}

/** Right under the button, or right above it where there is no room below. */
export function openMenuAt(menu: Menu, button: HTMLElement): void {
  const { left, top, bottom, width } = button.getBoundingClientRect()
  // Where there is no room to the right, the menu ends at the button's right edge.
  menu.showAtPosition({ x: left, y: bottom + 4, width, overlap: true }, button.doc)
  // Obsidian moves a menu up only until it fits, over the button: the pointer would then be on a row.
  const { dom } = menu as Menu & { dom?: HTMLElement }
  if (Platform.isPhone || !dom?.isConnected) return
  const menuRect = dom.getBoundingClientRect()
  const above = top - 4 - menuRect.height
  if (menuRect.top < bottom && above >= 0) dom.setCssStyles({ top: `${dom.offsetTop + above - menuRect.top}px` })
}
