import { initializeProjectComments } from '@/features/project/services/initialProjectComments'
import type { TaskChutePluginLike } from '@/types'

const post = '## Log\n- [[2026-12-18]]\n    - 💬 11:02 Ready'
const task = '## Log\n- [[2026-12-18]]\n    - 11:00 Meeting\n        - 11:02 Ready'

function vault(notes: Record<string, string | Error>, folder = 'Projects') {
  const cachedRead = jest.fn(async ({ path }: { path: string }) => {
    const note = notes[path]
    if (note instanceof Error) throw note
    return note
  })
  const settings = { dayCommentsEnabled: true, projectCommentsEnabled: undefined as boolean | undefined }
  const saved: typeof settings[] = []
  const plugin = {
    settings,
    saveSettings: async () => { saved.push({ ...settings }) },
    pathManager: { getProjectFolderPath: () => folder },
    app: {
      vault: {
        cachedRead,
        getAbstractFileByPath: () => ({ children: Object.keys(notes).map((path) => ({ path })) }),
      },
      metadataCache: {
        getFileCache: ({ path }: { path: string }) =>
          path === 'Projects/Instructions.md' ? { frontmatter: { taskchute_kind: 'project-instructions' } } : {},
      },
    },
  } as unknown as TaskChutePluginLike
  return { plugin, cachedRead, saved, start: () => initializeProjectComments(plugin, () => true) }
}

test('only a project post counts, even when another project cannot be read', async () => {
  const { start, saved } = vault({ 'Projects/A.md': new Error(), 'Projects/B.md': task, 'Projects/C.md': post })
  await start()
  expect(saved).toEqual([{ dayCommentsEnabled: true, projectCommentsEnabled: true }])
})

test('task comments, instructions and notes outside the folder do not count', async () => {
  const { plugin, start, saved } = vault({ 'Projects/A.md': task, 'Projects/Instructions.md': post, 'Other/B.md': post })
  await start()
  expect(plugin.settings.projectCommentsEnabled).toBe(false)
  expect(saved).toEqual([])
})

test('never searches the entire vault when the folder is the root', async () => {
  const { plugin, start, saved, cachedRead } = vault({ 'Other/B.md': post }, '/')
  await start()
  expect(plugin.settings.projectCommentsEnabled).toBe(false)
  expect(saved).toEqual([])
  expect(cachedRead).not.toHaveBeenCalled()
})

test('an unreadable project leaves the decision for the next start', async () => {
  const { plugin, start, saved, cachedRead } = vault({ 'Projects/A.md': new Error() })
  await expect(start()).rejects.toThrow()
  expect(saved).toEqual([])
  expect(plugin.settings.projectCommentsEnabled).toBeUndefined()
  cachedRead.mockResolvedValueOnce(post)
  await start()
  expect(saved).toEqual([{ dayCommentsEnabled: true, projectCommentsEnabled: true }])
})

test('a choice made during the read wins and is not overwritten at the next start', async () => {
  const { plugin, start, saved, cachedRead } = vault({ 'Projects/A.md': post })
  cachedRead.mockImplementationOnce(async () => {
    plugin.settings.projectCommentsEnabled = true
    await plugin.saveSettings()
    plugin.settings.projectCommentsEnabled = false
    await plugin.saveSettings()
    return post
  })
  await start()
  await start()
  expect(cachedRead).toHaveBeenCalledTimes(1)
  expect(saved).toEqual([
    { dayCommentsEnabled: true, projectCommentsEnabled: true },
    { dayCommentsEnabled: true, projectCommentsEnabled: false },
  ])
  expect(plugin.settings.projectCommentsEnabled).toBe(false)
})

test('starting with no posts does not rewrite the settings file just to store the default', async () => {
  const { plugin, start, saved } = vault({})
  await start()
  expect(plugin.settings.projectCommentsEnabled).toBe(false)
  expect(saved).toEqual([])
  await plugin.saveSettings()
  expect(saved).toEqual([{ dayCommentsEnabled: true, projectCommentsEnabled: false }])
})
