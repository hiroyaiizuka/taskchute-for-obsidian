/** WebKit (iPhone and iPad) sends the Enter that ends a conversion right after it, as if it were one of its own. */
const SAME_PRESS_MS = 50

/** Runs `run` on Enter, but not on the one that ends the conversion of Japanese or other words. */
export function onEnter(input: HTMLInputElement | HTMLTextAreaElement, run: () => void): void {
  const el: HTMLElement = input
  let convertedAt = -Infinity
  el.addEventListener('compositionend', (event) => {
    convertedAt = event.timeStamp
  })
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.timeStamp - convertedAt < SAME_PRESS_MS) return
    event.preventDefault()
    run()
  })
}
