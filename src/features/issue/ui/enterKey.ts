/** WebKit (iPhone and iPad) sends the key that ends a conversion right after it, as if it were one of its own. */
const SAME_PRESS_MS = 50

/** Runs `run` on Enter, but not on the one that ends the conversion of Japanese or other words. */
export function onEnter(input: HTMLInputElement | HTMLTextAreaElement, run: () => void): void {
  onOwnKey(input, 'Enter', (event) => {
    event.preventDefault()
    run()
  })
}

/** The same for Escape, which takes a conversion back. */
export function onEscape(input: HTMLInputElement | HTMLTextAreaElement, run: () => void): void {
  onOwnKey(input, 'Escape', run)
}

function onOwnKey(el: HTMLElement, key: string, run: (event: KeyboardEvent) => void): void {
  let convertedAt = -Infinity
  el.addEventListener('compositionend', (event) => {
    convertedAt = event.timeStamp
  })
  el.addEventListener('keydown', (event) => {
    if (event.key === key && !event.isComposing && event.timeStamp - convertedAt >= SAME_PRESS_MS) run(event)
  })
}
