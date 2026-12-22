/**
 * The AI agents' logos, shown like every other icon through `setIcon`.
 *
 * Lucide has no brand logos, so each agent definition carries its logo as SVG
 * text from @lobehub/icons-static-svg (MIT, (c) LobeHub). On first use it is registered
 * with Obsidian's `addIcon` as `taskchute-agent-<id>`.
 */

import { addIcon } from 'obsidian'
import { applyIcon } from '@/ui/icons'
import { getAiAgent } from '../agents'
import type { AiTaskHost } from '../types'

const registered = new Set<AiTaskHost>()

/**
 * `addIcon` draws its content in a 0 0 100 100 box. Lobe's files are whole
 * 24x24 `<svg>` documents, so the inner shapes are scaled into that box and
 * the root's own fill settings carried over.
 */
export function toObsidianIconContent(svg: string): string {
  const root = /<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/u.exec(svg.trim())
  if (!root) throw new Error('Not an SVG document')
  const [, attrs, inner] = root
  const viewBox = /viewBox="([^"]+)"/u.exec(attrs)?.[1].split(/[\s,]+/u).map(Number)
  const width = viewBox?.[2] ?? 24
  const fill = /\sfill="([^"]+)"/u.exec(attrs)?.[1] ?? 'currentColor'
  const fillRule = /\sfill-rule="([^"]+)"/u.exec(attrs)?.[1]
  const body = inner.replace(/<title>[\s\S]*?<\/title>/u, '')
  const ruleAttr = fillRule ? ` fill-rule="${fillRule}"` : ''
  return `<g fill="${fill}"${ruleAttr} stroke="none" transform="scale(${100 / width})">${body}</g>`
}

/** The icon id of `host`'s logo, ready for Obsidian's setIcon. */
export function aiAgentIconId(host: AiTaskHost): string {
  const id = `taskchute-agent-${host}`
  if (!registered.has(host)) {
    addIcon(id, toObsidianIconContent(getAiAgent(host).logo))
    registered.add(host)
  }
  return id
}

/** Put `host`'s logo into a new span in `container`, `size` pixels square. */
export function renderAiAgentIcon(container: HTMLElement, host: AiTaskHost, size = 20): HTMLSpanElement {
  const span = container.createSpan({
    cls: 'taskchute-ai-agent-icon',
    attr: { 'aria-hidden': 'true', 'data-ai-icon': host },
  })
  span.style.setProperty('--taskchute-icon-size', `${size}px`)
  applyIcon(span, aiAgentIconId(host))
  return span
}
