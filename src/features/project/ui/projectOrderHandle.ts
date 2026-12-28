import { setIcon } from 'obsidian'
import { keepTouchOnGrip } from '@/features/goal/ui/dragGrip'
import { t } from '@/i18n'

export function projectOrderHandle(
  row: HTMLElement,
  name: string,
  setHeld: (held: boolean) => void,
  move: (target: string, keyboard: boolean) => void,
): HTMLButtonElement {
  const label = t('projectScreen.reorder', 'Move project (drag, long press, or use ↑/↓)')
  const handle = row.createEl('button', {
    cls: 'tc-project-order-handle',
    attr: { type: 'button', title: label, 'aria-label': `${label} · ${name}`, 'aria-keyshortcuts': 'ArrowUp ArrowDown' },
  })
  setIcon(handle, 'grip-vertical')
  keepTouchOnGrip(handle)
  row.prepend(handle)

  function destination(element: Element | null): string | undefined {
    if (!element?.instanceOf(HTMLElement) || element.parentElement !== row.parentElement) return
    if (element.dataset.pinned !== row.dataset.pinned) return
    return element.dataset.project
  }

  handle.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    event.stopPropagation()
    const target = destination(event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling)
    if (target) move(target, true)
  })

  handle.addEventListener('contextmenu', (event) => event.preventDefault())
  handle.addEventListener('pointerdown', (start) => {
    if (!start.isPrimary || start.button !== 0) return
    const id = start.pointerId
    handle.setPointerCapture(id)
    setHeld(true)
    const win = row.win
    let target: HTMLElement | null = null
    const activate = (): void => row.addClass('tc-project-order-moving')
    const timer = start.pointerType === 'touch' ? win.setTimeout(activate, 400) : undefined
    if (timer === undefined) activate()

    function clearTarget(): void {
      target?.removeClasses(['tc-project-order-before', 'tc-project-order-after'])
      target = null
    }

    function point(event: PointerEvent): void {
      clearTarget()
      const hit = row.ownerDocument.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-project]')
      if (!hit || hit === row || !destination(hit)) return
      target = hit
      hit.addClass(hit.getBoundingClientRect().top < row.getBoundingClientRect().top ? 'tc-project-order-before' : 'tc-project-order-after')
    }

    function drag(event: PointerEvent): void {
      if (event.pointerId !== id) return
      if (!row.classList.contains('tc-project-order-moving')) {
        if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 8) finish(event)
        return
      }
      point(event)
    }

    function finish(event: PointerEvent): void {
      if (event.pointerId !== id) return
      const drop = event.type === 'pointerup' && row.isConnected && row.classList.contains('tc-project-order-moving')
      if (drop) point(event)
      const path = destination(target)
      win.clearTimeout(timer)
      clearTarget()
      row.removeClass('tc-project-order-moving')
      handle.removeEventListener('pointermove', drag)
      handle.removeEventListener('pointerup', finish)
      handle.removeEventListener('pointercancel', finish)
      handle.removeEventListener('lostpointercapture', finish)
      if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id)
      try {
        if (drop && path) move(path, false)
      } finally {
        setHeld(false)
      }
    }

    handle.addEventListener('pointermove', drag)
    handle.addEventListener('pointerup', finish)
    handle.addEventListener('pointercancel', finish)
    handle.addEventListener('lostpointercapture', finish)
  })
  return handle
}
