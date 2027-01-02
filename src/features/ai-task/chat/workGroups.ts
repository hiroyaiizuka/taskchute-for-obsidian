import { wasFinalReply, wasIdleReply, wasPastReply, wasStopped, type ChatItem } from './ChatTranscript'
export type Step = Extract<ChatItem, { kind: 'tool' | 'thought' | 'reply' }>
export type Tool = Extract<ChatItem, { kind: 'tool' }>
export type Work = { kind: 'work'; items: Step[]; failures: Tool[]; active: boolean }

function startsBackgroundWork(tool: Tool): boolean {
  const input = tool.input && typeof tool.input === 'object' ? (tool.input as { run_in_background?: unknown }) : undefined
  if (input?.run_in_background === true) return true
  return (tool.name === 'Agent' || tool.name === 'Task') && input?.run_in_background !== false
}

/** Keep anything that could be a structured answer, including an unfinished Bot block. */
function aside(text: string): boolean {
  return Array.from(text).length <= 300 &&
    /(?:[。．.!?！？：:…][」』）)〉》】”"'’\]]*[ \t]*|\n\s*)$/u.test(text) &&
    !/^\s*(?:[・•①-⑳㉑-㉟㊱-㊿❶-❿]|[（(]?[0-9０-９]+[）)])/mu.test(text) &&
    !/(?:^|\n)(?: {4}|\t|\s*(?:#|>|[-*+]\s|\d+[.)]\s|[=-]+\s*$))|\||`{3}|~{3}|!\[|<\w+/mu.test(text)
}

/** Project chats omit plan lists. An invisible list must not divide the work or displace a product. */
export function withoutPlans(items: readonly ChatItem[]) {
  return items.filter(item => item.kind !== 'plan')
}

/** Look ahead only within this user's turn. A later tool can turn a short reply into a progress note. */
export function workGroups(source: readonly ChatItem[], working: boolean, waiting = false) {
  const items = source.filter(item => item.kind !== 'reply' || item.text.trim())
  const afterBackground = new Set<number>()
  let backgroundStarted = false
  for (const item of items) {
    if (item.kind === 'user') backgroundStarted &&= item.isMeanwhile === true
    else if (item.kind === 'tool' && startsBackgroundWork(item)) backgroundStarted = true
    else if (backgroundStarted && item.kind === 'reply' && wasPastReply(item)) afterBackground.add(item.id)
  }
  const lastReplies = new Set<number>()
  const notes = new Set<number>()
  let live = working
  let question = waiting
  let workAhead = false
  let replyAhead = false
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    const idle = wasIdleReply(item)
    if (item.kind === 'user' || wasFinalReply(item) || idle) live = question = workAhead = replyAhead = false
    if (item.kind === 'permission' && item.answer === undefined) question = true
    else if (item.kind === 'tool' || item.kind === 'thought') workAhead = true
    else if (item.kind === 'reply') {
      if (!replyAhead) lastReplies.add(item.id)
      if (workAhead && !question && (replyAhead || live) && !afterBackground.has(item.id) && aside(item.text)) notes.add(item.id)
      if (!idle) replyAhead = true
    }
  }

  const rows: (ChatItem | Work)[] = []
  let group: Work | undefined
  let latest: Work | undefined
  for (const item of items) {
    if (item.kind === 'tool' || item.kind === 'thought' || (item.kind === 'reply' && notes.has(item.id))) {
      if (!group) {
        group = { kind: 'work', items: [], failures: [], active: false }
        rows.push(group)
      }
      group.items.push(item)
      if (item.kind === 'tool' && item.status === 'failed' && !wasStopped(item)) group.failures.push(item)
      latest = group
    } else {
      group = undefined
      if (item.kind === 'user' || wasFinalReply(item) || wasIdleReply(item) || wasPastReply(item)) latest = undefined
      rows.push(item)
    }
  }
  if (latest && working && !waiting) latest.active = true
  return { items, rows, lastReplies, active: latest?.active === true }
}
