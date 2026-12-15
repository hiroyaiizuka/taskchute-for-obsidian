import { parseEstimateInput } from '../estimateMinutes'

export interface EstimateEditorOptions {
  anchor: HTMLElement
  initial: number | null
  placeholder: string
  ariaLabel: string
  /** 0 clears the estimate. */
  onSave: (minutes: number) => void | Promise<void>
}

/**
 * LEV-500: the box that opens when a row's estimate is pressed. Enter or
 * leaving the box saves; Escape closes without saving. Accepts `45`, `1h30`,
 * `1:30`; an empty box clears the estimate.
 */
export function openEstimateEditor(options: EstimateEditorOptions): () => void {
  const doc = options.anchor.ownerDocument
  const pop = doc.body.createDiv({ cls: 'tc-estimate-editor' })
  const input = pop.createEl('input', {
    cls: 'tc-estimate-editor__input',
    attr: {
      type: 'text',
      inputmode: 'numeric',
      placeholder: options.placeholder,
      'aria-label': options.ariaLabel,
    },
  })
  input.value = options.initial ? String(options.initial) : ''

  const rect = options.anchor.getBoundingClientRect()
  const win = doc.defaultView ?? window
  const left = Math.min(rect.left, win.innerWidth - 140)
  pop.setCssProps({
    '--tc-estimate-left': `${Math.max(4, left)}px`,
    '--tc-estimate-top': `${rect.bottom + 4}px`,
  })

  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    doc.removeEventListener('mousedown', onOutside, true)
    pop.remove()
  }
  const commit = () => {
    const minutes = parseEstimateInput(input.value)
    if (minutes === null) {
      input.addClass('is-invalid')
      input.focus()
      return
    }
    close()
    void options.onSave(minutes)
  }
  const onOutside = (e: MouseEvent) => {
    if (!pop.contains(e.target as Node)) commit()
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      commit()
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
