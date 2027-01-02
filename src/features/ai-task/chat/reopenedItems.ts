/**
 * What a chat shows that Obsidian was closed on: all that its AI kept of it,
 * and what is only known here. The words alone never tell that the AI got a
 * message: what says so, or that it may not have, is not taken away.
 */

import type { ChatItem } from './ChatTranscript'

/** What was kept of the run on this device. */
export interface KeptItems {
  items: readonly ChatItem[]
  /** From here on nothing shows that the AI got what is there. */
  uncertain: number
  /** From here on it never did. */
  unsent: number
}

type Said = Extract<ChatItem, { kind: 'user' | 'reply' }>

const isSaid = (item: ChatItem): item is Said => (item.kind === 'user' || item.kind === 'reply') && item.text.trim() !== ''
const withoutSpace = (text: string): string => text.replace(/\s+/gu, '')
/** A long text was cut off as it was kept: at its end, or at its start. */
const wholePart = (text: string): string => text.replace(/^…\[\+\d+ chars truncated\]\n/u, '').replace(/…$/u, '')

function isSame(kept: Said, read: Said): boolean {
  if (kept.kind !== read.kind) return false
  const [mine, its] = [kept.text.trim(), read.text.trim()]
  return mine === its || (mine.endsWith('…') && its.startsWith(mine.slice(0, -1)))
}

/** Which item of the record each kept one is, in the order of both; of the same words the last ones. */
function pairs(kept: readonly Said[], record: readonly Said[]): Map<ChatItem, ChatItem> {
  const width = record.length + 1
  const longest = new Uint16Array((kept.length + 1) * width)
  for (let i = 1; i <= kept.length; i += 1) {
    for (let j = 1; j < width; j += 1) {
      longest[i * width + j] = isSame(kept[i - 1], record[j - 1])
        ? longest[(i - 1) * width + j - 1] + 1
        : Math.max(longest[(i - 1) * width + j], longest[i * width + j - 1])
    }
  }
  const found = new Map<ChatItem, ChatItem>()
  for (let i = kept.length, j = record.length; i > 0 && j > 0;) {
    if (isSame(kept[i - 1], record[j - 1])) found.set(kept[(i -= 1)], record[(j -= 1)])
    else if (longest[(i - 1) * width + j] > longest[i * width + j - 1]) i -= 1
    else j -= 1
  }
  return found
}

/**
 * The AI has the last words here only when they are also the last that it was
 * told. Said before, they are others. Returned is what has a row of its own
 * that says it may have arrived: the words are there.
 */
function dropEarlier(found: Map<ChatItem, ChatItem>, uncertain: readonly ChatItem[], record: readonly ChatItem[], unconfirmed: readonly string[]): Set<ChatItem> {
  const told = record.flatMap((item) => (item.kind === 'user' ? [item] : []))
  const inRows: ChatItem[] = []
  const known = new Set(found.values())
  for (const text of [...unconfirmed].reverse()) {
    const last = told[told.length - 1]
    if (last && !known.has(last) && last.text.trim() === text.trim()) inRows.push(...told.splice(-1))
  }
  for (const item of [...uncertain].reverse()) {
    const its = found.get(item)
    if (!its) continue
    if (its === told[told.length - 1]) told.pop()
    else found.delete(item)
  }
  // What was said before all that was kept is not that message.
  const paired = new Set(found.values())
  const start = record.findIndex((item) => paired.has(item))
  return new Set(inRows.filter((item) => start >= 0 && record.indexOf(item) > start))
}

/** Messages with nothing between them are read as one. Those at its end that are known here are taken apart again. */
function apart({ items: kept, uncertain, unsent }: KeptItems, record: readonly ChatItem[]): readonly ChatItem[] {
  const last = record.filter(({ kind }) => kind === 'user').pop()
  const told = kept.slice(0, unsent).flatMap((item, index) =>
    item.kind === 'user' && item.text.trim() && !record.some((each) => isSaid(each) && isSame(item, each)) ? [{ text: item.text, isCertain: index < uncertain }] : [])
  return record.flatMap((item): readonly ChatItem[] => {
    if (item.kind !== 'user') return [item]
    let { text } = item
    const ends: string[] = []
    for (const each of [...told].reverse()) {
      if (text.endsWith(each.text) && (each.isCertain || item === last)) {
        ends.unshift(each.text)
        text = text.slice(0, -each.text.length)
      } else if (ends.length) break
    }
    return ends.length ? [...(text.trim() ? [text] : []), ...ends].map((part) => ({ ...item, text: part })) : [item]
  })
}

/** `unconfirmed` is the text of each message that waits in a row and may have arrived. */
export function reopenedItems(known: KeptItems, its: readonly ChatItem[], unconfirmed: readonly string[] = []): readonly ChatItem[] {
  const { items: kept, uncertain, unsent } = known
  const record = apart(known, its)
  const found = pairs(kept.slice(0, unsent).filter(isSaid), record.filter(isSaid))
  const inRows = dropEarlier(found, kept.slice(uncertain, unsent), record, unconfirmed)

  /** What only is here, by the place in the record that it comes before. */
  const extra = new Map<number, ChatItem[]>()
  const mine = new Map<ChatItem, ChatItem>()
  let at = 0
  let isLost = false
  kept.forEach((item, index) => {
    const its = found.get(item)
    if (its) {
      mine.set(its, item)
      at = record.indexOf(its) + 1
      isLost = false
      return
    }
    const next = kept.slice(index + 1).map((each) => found.get(each)).find(Boolean)
    const end = next ? record.indexOf(next) : record.length
    const between = record.slice(at, end)
    if (item.kind === 'user') {
      if (index >= uncertain) at = end
      // It is there in another form.
      else if (between.some(({ kind }) => kind === 'user')) return
      isLost = true
    } else if (item.kind === 'reply') {
      // Several that came one after the other are read as one.
      const part = withoutSpace(wholePart(item.text))
      if (between.some((each) => each.kind === 'reply' && withoutSpace(each.text).includes(part))) return
      at = end
      isLost = true
    } else if (item.kind !== 'notice' && !isLost) return
    extra.set(at, [...(extra.get(at) ?? []), item])
  })

  const firstNew = Math.max(0, ...kept.map(({ id }) => id)) + 1
  const shown = record.flatMap((item, index) => {
    const own = mine.get(item)
    // The same object is not drawn again.
    const isSameItem = own?.kind === 'reply' && item.kind === 'reply' && own.text === item.text
    const before = extra.get(index) ?? []
    return inRows.has(item) ? before : [...before, isSameItem ? own : { ...item, id: own?.id ?? firstNew + index }]
  })
  return [...shown, ...(extra.get(record.length) ?? [])]
}
