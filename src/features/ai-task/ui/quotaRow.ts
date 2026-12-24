import { t } from '@/i18n'
import { chatAgentName } from '../chat/chatWording'
import type { AiQuotaLimit } from '../quota/aiQuota'
import type { AiTaskHost } from '../types'
import { renderAiAgentIcon } from './agentIcons'

/** What is left of an AI's plan, behind its logo. */
export function drawQuota(parent: HTMLElement, host: AiTaskHost, limit: AiQuotaLimit, now: Date): void {
  const agent = chatAgentName(host)
  const name = limitName(limit)
  const about = t('aiQuota.about', 'What is left of {agent}', { agent })
  const el = parent.createSpan({ cls: 'ai-quota', attr: { title: name ? `${about} (${name})` : about } })
  renderAiAgentIcon(el, host, 14)
  el.createSpan({ text: quotaText(limit, now) })
}

/** "12% left · resets 18:00", with the day when it is not today. */
export function quotaText({ left, resetsAt }: AiQuotaLimit, now: Date): string {
  if (resetsAt === null) return t('aiQuota.left', '{left}% left', { left })
  const at = new Date(resetsAt)
  const clock = `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`
  const time = at.toDateString() === now.toDateString() ? clock : `${at.getMonth() + 1}/${at.getDate()} ${clock}`
  return t('aiQuota.leftUntil', '{left}% left · resets {time}', { left, time })
}

/** Which limit it is: "5 hours", "Week", "Opus · Week". Empty when the agent does not say. */
export function limitName({ model, window }: AiQuotaLimit): string {
  return [model, window && windowName(window)].filter(Boolean).join(' · ')
}

function windowName(window: string): string {
  if (window === 'P7D' || window === 'P1W') return t('aiQuota.week', 'Week')
  const [, count, unit] = /^P(?:T(?=\d+H$))?(\d+)([DH])$/u.exec(window) ?? []
  if (unit === 'H') return t('aiQuota.hours', '{count} hours', { count })
  return unit === 'D' ? t('aiQuota.days', '{count} days', { count }) : ''
}
