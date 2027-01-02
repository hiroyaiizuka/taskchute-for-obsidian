import { Menu, Platform } from 'obsidian'
import { createIconSpan } from '@/ui/icons'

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
