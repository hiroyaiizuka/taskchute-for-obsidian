import { createIconSpan } from '@/ui/icons'
import type { AcpSetupItem, AcpSetupState } from '@/features/ai-task/acp/acpSetup'

const STATE_ICONS: Record<AcpSetupState['kind'], string> = {
  waiting: 'circle',
  checking: 'loader',
  ok: 'circle-check',
  missing: 'circle-x',
  outdated: 'circle-x',
  failed: 'circle-x',
  signedOut: 'circle-alert',
  unknown: 'circle-help',
}

/** One thing an AI needs: how it stands, its name and its version. Returns where more can be said below them. */
export function renderSetupItem(list: HTMLElement, { id, state }: AcpSetupItem, name: string): HTMLElement {
  const row = list.createDiv({ cls: `ai-setup__item is-${state.kind}`, attr: { 'data-item': id } })
  createIconSpan(row, STATE_ICONS[state.kind], 'ai-setup__state')
  const body = row.createDiv({ cls: 'ai-setup__body' })
  const head = body.createDiv({ cls: 'ai-setup__name' })
  head.createSpan({ text: name })
  if (state.kind === 'ok' && state.version) head.createSpan({ cls: 'ai-setup__version', text: `v${state.version}` })
  return body
}
