import type { ChatItem } from './ChatTranscript'

/** What an AI made in a chat: a file of the vault, or a page on claude.ai. */
export type ChatProduct = { kind: 'file'; path: string } | { kind: 'artifact'; url: string; title: string }

export interface TurnProducts {
  /** The item they are shown below: the last one of the reply they were made in. */
  after: number
  /** `times`: in how many replies so far it was written. */
  products: readonly (ChatProduct & { times: number })[]
}

const ARTIFACT_TOOL = /^(?:Artifact|mcp__\w*artifacts?\w*__(?:publish|edit|create)_\w+)$/iu
const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[\w-]+/u

/** What a tool call that is done wrote; `vaultPath` is null for a file outside the vault. */
export function productsOf(item: ChatItem, vaultPath: (path: string) => string | null): ChatProduct[] {
  if (item.kind !== 'tool' || item.status !== 'completed') return []
  if (ARTIFACT_TOOL.test(item.name ?? item.title)) {
    const text = item.content.map((part) => (part.type === 'content' && part.content.type === 'text' ? part.content.text : '')).join('\n')
    const url = ARTIFACT_URL.exec(text)?.[0]
    return url === undefined ? [] : [{ kind: 'artifact', url, title: artifactTitle(item.input) }]
  }
  return item.content.flatMap((part): ChatProduct[] => {
    const path = part.type === 'diff' ? vaultPath(part.path) : null
    // Folders like .taskchute are for the plugin and the AI, not for the user.
    return path === null || path.split('/').some((name) => name.startsWith('.')) ? [] : [{ kind: 'file', path }]
  })
}

export function productKey(product: ChatProduct): string {
  return product.kind === 'file' ? product.path : product.url
}

/** By reply, each product once. */
export function productsByTurn(items: readonly ChatItem[], vaultPath: (path: string) => string | null): TurnProducts[] {
  const turns: TurnProducts[] = []
  const times = new Map<string, number>()
  const titles = new Map<string, string>()
  let made = new Map<string, ChatProduct>()
  let last = 0
  const end = (): void => {
    if (made.size > 0) {
      const products = [...made].map(([key, product]) => {
        const count = (times.get(key) ?? 0) + 1
        times.set(key, count)
        return { ...product, times: count }
      })
      turns.push({ after: last, products })
    }
    made = new Map()
  }
  for (const item of items) {
    if (item.kind === 'user') end()
    for (const product of productsOf(item, vaultPath)) {
      const key = productKey(product)
      if (product.kind === 'artifact') {
        // An update may leave out what does not change.
        const title = product.title || (titles.get(key) ?? '')
        titles.set(key, title)
        made.set(key, { ...product, title })
      } else made.set(key, product)
    }
    last = item.id
  }
  end()
  return turns
}

function artifactTitle(input: unknown): string {
  if (typeof input !== 'object' || input === null) return ''
  const { title, file_path: file } = input as Record<string, unknown>
  if (typeof title === 'string' && title.trim() !== '') return title.trim()
  return typeof file === 'string' ? file.replace(/^.*[\\/]/u, '').replace(/\.\w+$/u, '') : ''
}
