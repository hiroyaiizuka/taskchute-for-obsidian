import type { ChatItem } from './ChatTranscript'

/** What a Bot writes for the pane to draw, by the name of its code block. */
export type ReplyBlockKind = 'schedule' | 'choices' | 'note'

export interface ReplyBlock {
  kind: ReplyBlockKind
  code: string
}

const BLOCK = /^(`{3,})taskchute-(schedule|choices|note)[^\S\n]*\n([\s\S]*?)(?:(^\1[^\S\n]*$)|(?![\s\S]))/gmu

/** A reply without these blocks, and the blocks that are complete. */
export function splitReply(text: string): { text: string; blocks: ReplyBlock[] } {
  const blocks: ReplyBlock[] = []
  const rest = text.replace(BLOCK, (_block: string, _ticks: string, kind: ReplyBlockKind, code: string, end: string | undefined) => {
    if (end !== undefined) blocks.push({ kind, code: code.trim() })
    return ''
  })
  return { text: blocks.length > 0 || rest !== text ? rest.trimEnd() : text, blocks }
}

/** The blocks of a conversation, each with what tells it from the others: the same change can be proposed again later on. */
export function replyBlocksOf(items: readonly ChatItem[]): { item: ChatItem; block: ReplyBlock; id: string }[] {
  const times = new Map<string, number>()
  return items.flatMap((item) =>
    item.kind !== 'reply'
      ? []
      : splitReply(item.text).blocks.map((block) => {
          const same = times.get(block.code) ?? 0
          times.set(block.code, same + 1)
          return { item, block, id: `${same}:${block.code}` }
        }),
  )
}
