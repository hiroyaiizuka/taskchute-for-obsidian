import { TFile, type EventRef } from 'obsidian'
import { bootstrapPlugin } from '@/app/bootstrap'
import { settleOwner } from '@/services/observedRename'
import type { TaskChutePlugin } from '@/types'

jest.mock('@/app/serviceFactory', () => ({
  initializeServices: async () => ({ pathManager: { dispose: () => undefined } }),
}))

test('from the start of the plugin, a note that is gone keeps its ID from the next note with its name', async () => {
  const path = 'TaskChute/Task/Work.md'
  const note = () => Object.assign(new TFile(), { path, stat: { ctime: 1, mtime: 1, size: 1 } })
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const on = (name: string, listener: (...args: unknown[]) => void) => {
    listeners.set(name, listener)
    return {} as EventRef
  }
  const next = note()
  const app = {
    vault: { on, getAbstractFileByPath: () => next, read: async () => '---\ntags: [task]\n---\n' },
    metadataCache: { on, getFileCache: () => ({ frontmatter: {} }) },
  }
  const plugin = {
    app, settings: { projectCommentsEnabled: false },
    register: () => undefined, registerEvent: () => undefined,
  } as unknown as TaskChutePlugin
  // Only the first steps of the start matter here; the rest needs a whole Obsidian.
  await bootstrapPlugin(plugin).catch(() => undefined)
  const context = app as unknown as Parameters<typeof settleOwner>[0]
  expect(await settleOwner(context, path, 'tc-A')).toBe('unknown')
  listeners.get('deleted')?.(note(), { frontmatter: { taskId: 'tc-A' } })
  expect(await settleOwner(context, path, 'tc-A')).toBe('other')
})
