import type { App, TFile } from 'obsidian'
import { processFrontMatterAndWaitForCache } from '@/utils/metadataSync'

type Listener = (file: { path: string }) => void

function emitter() {
  const listeners = new Map<string, Set<Listener>>()
  return {
    on(name: string, listener: Listener) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name)!.add(listener)
      return { name, listener }
    },
    offref(ref: { name: string; listener: Listener }) {
      listeners.get(ref.name)?.delete(ref.listener)
    },
    emit(name: string, path: string) {
      for (const listener of listeners.get(name) ?? []) listener({ path })
    },
    count() {
      return [...listeners.values()].reduce((sum, set) => sum + set.size, 0)
    },
  }
}

/** An app whose processFrontMatter fires `modify` when `writes` is true, like Obsidian. */
function fakeApp(writes: boolean) {
  const vault = emitter()
  const metadataCache = emitter()
  const frontmatter: Record<string, unknown> = {}
  const app = {
    vault,
    metadataCache,
    fileManager: {
      processFrontMatter: jest.fn(async (file: TFile, edit: (fm: Record<string, unknown>) => void) => {
        edit(frontmatter)
        if (writes) vault.emit('modify', file.path)
      }),
    },
  }
  return { app: app as unknown as App, vault, metadataCache, frontmatter }
}

const FILE = { path: 'Tasks/Stand-up.md' } as TFile

describe('processFrontMatterAndWaitForCache', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  test('resolves only after the metadata cache has read the note again', async () => {
    const { app, metadataCache, frontmatter } = fakeApp(true)
    let done = false
    const promise = processFrontMatterAndWaitForCache(app, FILE, (fm) => {
      fm.task_actions = []
    }).then(() => {
      done = true
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(frontmatter.task_actions).toEqual([])
    expect(done).toBe(false)

    metadataCache.emit('changed', 'Other.md')
    await Promise.resolve()
    expect(done).toBe(false)

    metadataCache.emit('changed', FILE.path)
    await promise
    expect(done).toBe(true)
  })

  test('resolves at once when the write left the note as it was', async () => {
    const { app } = fakeApp(false)
    await expect(processFrontMatterAndWaitForCache(app, FILE, () => undefined)).resolves.toBeUndefined()
  })

  test('gives up waiting after the timeout and removes its listeners', async () => {
    const { app, vault, metadataCache } = fakeApp(true)
    const promise = processFrontMatterAndWaitForCache(app, FILE, () => undefined, 500)
    await Promise.resolve()
    await Promise.resolve()
    jest.advanceTimersByTime(500)
    await promise
    expect(vault.count()).toBe(0)
    expect(metadataCache.count()).toBe(0)
  })
})
