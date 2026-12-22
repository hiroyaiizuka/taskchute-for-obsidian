import { parseEstimateInput } from '../estimateMinutes'

export interface EstimateEditorOptions {
  anchor: HTMLElement
  initial: number | null
  /** Ask for whole minutes on a number keyboard. */
  minutesOnly: boolean
  placeholder: string
  ariaLabel: string
  /** 0 clears the estimate. */
  onSave: (minutes: number) => void | Promise<void>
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
  pop.style.setProperty('--tc-estimate-top', `${rect.bottom + 4}px`)

  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    doc.removeEventListener('mousedown', onOutside, true)
    pop.remove()
  }
  const commit = (onInvalid: 'stay' | 'discard') => {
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
    void options.onSave(minutes)
  }
  const onOutside = (e: MouseEvent) => {
    if (!pop.contains(e.target as Node)) commit('discard')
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
  doc.addEventListener('mousedown', onOutside, true)
  win.setTimeout(() => {
    input.focus()
    input.select()
  }, 0)
  return close
}
