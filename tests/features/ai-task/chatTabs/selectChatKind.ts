export function selectChatKindFor(target: Element | null | undefined): void {
  const section = target?.closest<HTMLElement>('.ai-chat__section.is-hidden')
  if (!section) return
  const button = section.closest('.ai-chat__list')?.querySelector<HTMLButtonElement>(
    `.ai-chat__kinds:not(.is-hidden) button[data-kind="${section.dataset.section}"]:not(.is-hidden)`,
  )
  button?.click()
}

export function selectRunKind(root: Element, id: string): void {
  selectChatKindFor(Array.from(root.querySelectorAll<HTMLElement>('[data-run]')).find(row => row.dataset.run === id))
}

export function visitChatRow(row: Element | null | undefined): boolean {
  selectChatKindFor(row)
  return !!row && !row.closest('.ai-chat__list .is-hidden')
}
