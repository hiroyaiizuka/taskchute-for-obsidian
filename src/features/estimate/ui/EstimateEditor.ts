import { parseEstimateInput } from '../estimateMinutes'

export interface EstimateEditorOptions {
  anchor: HTMLElement
  initial: number | null
  /** Ask for whole minutes on a number keyboard. */
  minutesOnly: boolean
  placeholder: string
  ariaLabel: string
  /**
   * 0 clears the estimate. `released` settles once the press that closed the
   * box is over: redrawing the row before that would take the pressed button
   * away from under its own click.
   */
  onSave: (minutes: number, released: Promise<void>) => void | Promise<void>
}

/**
 * LEV-500: the box that opens when a row's estimate is pressed. Enter or
 * pressing outside saves; Escape closes without saving. Accepts `45`, `1h30`,
 * `1:30`; an empty box clears the estimate. Text it cannot read keeps the box
 * open on Enter, and is dropped when pressing outside.
 */
export function openEstimateEditor(options: EstimateEditorOptions): () => void {
  const doc = options.anchor.ownerDocument
  const pop = doc.body.createDiv({ cls: 'tc-estimate-editor' })
  const input = pop.createEl('input', {
    cls: 'tc-estimate-editor__input',
    attr: {
      type: 'text',
      inputmode: options.minutesOnly ? 'numeric' : 'text',
      placeholder: options.placeholder,
      'aria-label': options.ariaLabel,
    },
  })
  input.value = options.initial ? String(options.initial) : ''

  const rect = options.anchor.getBoundingClientRect()
  const win = doc.defaultView ?? window
  const left = Math.min(rect.left, win.innerWidth - 140)
  pop.style.setProperty('--tc-estimate-left', `${Math.max(4, left)}px`)
  const place = () => {
    // A phone's keyboard leaves less of the window than `innerHeight` says.
    const viewport = win.visualViewport
    const bottom = viewport ? viewport.offsetTop + viewport.height : win.innerHeight
    const below = rect.bottom + 4
    const fits = below + pop.offsetHeight <= bottom
    pop.style.setProperty('--tc-estimate-top', `${fits ? below : Math.max(4, Math.min(rect.top, bottom) - pop.offsetHeight - 4)}px`)
  }
  place()
  win.visualViewport?.addEventListener('resize', place)

  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    doc.removeEventListener('pointerdown', onOutside, true)
    win.visualViewport?.removeEventListener('resize', place)
    pop.remove()
  }
  const commit = (onInvalid: 'stay' | 'discard', released = Promise.resolve()) => {
    const minutes = parseEstimateInput(input.value)
    if (minutes === null && onInvalid === 'discard') {
      close()
      return
    }
    if (minutes === null) {
      input.classList.add('is-invalid')
      input.focus()
      return
    }
    close()
    void options.onSave(minutes, released)
  }
  // `mousedown` never comes from a row that starts a drag, nor from a phone's row buttons.
  const onOutside = (e: Event) => {
    if (!pop.contains(e.target as Node)) commit('discard', pressReleased(doc))
  }

  input.addEventListener('keydown', (e) => {
    // The Enter that confirms an IME conversion is not the one that saves.
    if (e.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      commit('stay')
    } else if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  })
  doc.addEventListener('pointerdown', onOutside, true)
  win.setTimeout(() => {
    input.focus()
    input.select()
  }, 0)
  return close
}

/** Settles after the click of the press now going on, or when the press is given up. */
function pressReleased(doc: Document): Promise<void> {
  const win = doc.defaultView ?? window
  return new Promise((resolve) => {
    const done = () => {
      doc.removeEventListener('pointerup', done, true)
      doc.removeEventListener('pointercancel', done, true)
      win.setTimeout(resolve, 0)
    }
    doc.addEventListener('pointerup', done, true)
    doc.addEventListener('pointercancel', done, true)
  })
}
