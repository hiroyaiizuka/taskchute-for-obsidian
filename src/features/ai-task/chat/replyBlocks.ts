/** What a Bot writes for the pane to draw, by the name of its code block. */
export type ReplyBlockKind = 'schedule' | 'choices'

export interface ReplyBlock {
  kind: ReplyBlockKind
  code: string
}

const BLOCK = /^(`{3,})taskchute-(schedule|choices)[^\S\n]*\n([\s\S]*?)(?:(^\1[^\S\n]*$)|(?![\s\S]))/gmu

/** A reply without these blocks, and the blocks that are complete. */
export function splitReply(text: string): { text: string; blocks: ReplyBlock[] } {
  const blocks: ReplyBlock[] = []
  const rest = text.replace(BLOCK, (_block: string, _ticks: string, kind: ReplyBlockKind, code: string, end: string | undefined) => {
    if (end !== undefined) blocks.push({ kind, code: code.trim() })
    return ''
  })
  return { text: blocks.length > 0 || rest !== text ? rest.trimEnd() : text, blocks }
}
