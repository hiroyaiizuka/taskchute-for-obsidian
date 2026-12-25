import type { ChatItem } from './ChatTranscript'

/** What an AI made in a chat: a file of the vault, or a page on claude.ai. */
export type ChatProduct = { kind: 'file'; path: string } | ArtifactProduct

/** `file` stands in for a title that was never given. */
type ArtifactProduct = { kind: 'artifact'; url: string; title: string; file?: string }

export interface TurnProducts {
  /** The item they are shown below: the last one of the reply they were made in. */
  after: number
  /** `times`: in how many replies so far it was written. */
  products: readonly (ChatProduct & { times: number })[]
}

const ARTIFACT_TOOL = /^(?:Artifact|mcp__[\w-]*artifacts?[\w-]*__(?:publish|edit|create)_\w+)$/iu
/** Of the page that was published: the same tool also answers questions, with links to other pages. */
const ARTIFACT_URL = /(?:\bPublished\b.*?|"url"\s*:\s*")(https:\/\/claude\.ai\/(?:code\/)?artifact\/[\w-]+)/u

/** What a tool call that is done wrote; `vaultPath` is null for a file outside the vault. */
export function productsOf(item: ChatItem, vaultPath: (path: string) => string | null): ChatProduct[] {
  if (item.kind !== 'tool' || item.status !== 'completed') return []
  if (ARTIFACT_TOOL.test(item.name ?? item.title)) {
    const text = item.content.map((part) => (part.type === 'content' && part.content.type === 'text' ? part.content.text : '')).join('\n')
    const url = ARTIFACT_URL.exec(text)?.[1]
    return url === undefined ? [] : [{ kind: 'artifact', url, ...artifactName(item.input) }]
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
        const title = titleOf(product, titles.get(key))
        titles.set(key, title)
        made.set(key, { kind: 'artifact', url: product.url, title })
      } else made.set(key, product)
    }
    last = item.id
  }
  end()
  return turns
}

/** An update may leave out the title, which does not change then. */
export function titleOf({ title, file }: ArtifactProduct, known?: string): string {
  return title || known || (file ?? '')
}

function artifactName(input: unknown): { title: string; file?: string } {
  if (typeof input !== 'object' || input === null) return { title: '' }
  const { title, file_path: file } = input as Record<string, unknown>
  return {
    title: typeof title === 'string' ? title.trim() : '',
    ...(typeof file === 'string' ? { file: file.replace(/^.*[\\/]/u, '').replace(/\.\w+$/u, '') } : {}),
  }
}
