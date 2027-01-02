import { t } from '@/i18n'
import { createIconSpan } from '../icons'

interface SectionHeading {
  title: string
  count: number
  waiting?: boolean
  failed?: boolean
}

export function drawSectionHeading(parent: HTMLElement, { title, count, waiting, failed }: SectionHeading): void {
  parent.addClass('tc-section-heading')
  parent.createSpan({ text: title })
  parent.createSpan({
    cls: waiting && count > 0 ? 'tc-section-heading__badge' : 'tc-section-heading__count',
    text: String(count),
  })
  createIconSpan(parent, 'chevron-down', 'tc-section-heading__arrow').setAttr('aria-hidden', 'true')
  if (failed) {
    const warning = createIconSpan(parent, 'circle-x', 'tc-section-heading__failure')
    warning.setAttr('role', 'img')
    warning.setAttr('aria-label', t('taskChuteView.aiTask.status.failed', 'Failed'))
  }
}
