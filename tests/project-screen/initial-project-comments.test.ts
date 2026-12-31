import { createProjectCommentsInitializer } from '@/features/project/services/initialProjectComments'

const post = '## Log\n- [[2026-12-18]]\n    - 💬 11:02 Ready'
const task = '## Log\n- [[2026-12-18]]\n    - 11:00 Meeting\n        - 11:02 Ready'

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach(remove => remove()))

function vault(
  notes: Record<string, string | Error>,
  folder: string | null = 'Projects',
  settings: { dayCommentsEnabled: boolean; projectCommentsEnabled?: boolean } = { dayCommentsEnabled: true },
) {
  const list = jest.fn(async (path: string) => ({
    files: Object.keys(notes).filter(file => file.startsWith(path + '/')),
    folders: [] as string[],
  }))
  const cachedRead = jest.fn(async ({ path }: { path: string }) => {
    const note = notes[path]
    if (note instanceof Error) throw note
    return note
  })
  const saved: typeof settings[] = []
  const plugin = {
    settings,
    registerDomEvent(target: Window, type: string, listener: EventListener, capture: boolean) {
      target.addEventListener(type, listener, capture)
      cleanup.push(() => target.removeEventListener(type, listener, capture))
    },
    saveSettings: async () => { saved.push({ ...settings }) },
    pathManager: { getProjectFolderPath: () => folder },
    app: {
      vault: {
        adapter: { list },
        cachedRead,
        getAbstractFileByPath: () => ({ children: Object.keys(notes).map((path) => ({ path })) }),
      },
      metadataCache: {
        getFileCache: ({ path }: { path: string }) =>
          path === 'Projects/Instructions.md' ? { frontmatter: { taskchute_kind: 'project-instructions' } } : {},
      },
    },
  } as unknown as Parameters<typeof createProjectCommentsInitializer>[0]
  const initialize = createProjectCommentsInitializer(plugin)
  return { plugin, cachedRead, list, saved, start: () => initialize(() => true) }
}

test('only a project post counts, even when another project cannot be read', async () => {
  const { plugin, start, saved, list } = vault({ 'Projects/A.md': new Error(), 'Projects/B.md': task, 'Projects/C.md': post })
  await start()
  expect(saved).toEqual([])
  await plugin.saveSettings()
  expect(saved).toEqual([{ dayCommentsEnabled: true, projectCommentsEnabled: true }])
  expect(list).not.toHaveBeenCalled()
})

test('task comments, instructions and notes outside the folder do not count', async () => {
  const { plugin, start, saved } = vault({ 'Projects/A.md': task, 'Projects/Instructions.md': post, 'Other/B.md': post })
  await start()
  expect(plugin.settings.projectCommentsEnabled).toBe(false)
  expect(saved).toEqual([])
})

test.each(['', '/'])('never searches the entire vault for folder "%s"', async (folder) => {
  const { plugin, start, saved, cachedRead } = vault({ 'Other/B.md': post }, folder)
  await start()
  expect(plugin.settings.projectCommentsEnabled).toBe(false)
  expect(saved).toEqual([])
  expect(cachedRead).not.toHaveBeenCalled()
})

test.each(['empty index', 'partial index', 'list error'])('%s defers discovery across a day setting save', async mode => {
  const partial = mode !== 'empty index'
  const missing = partial ? 'Projects/Sub/B.md' : 'Projects/B.md'
  const held = vault(partial ? { 'Projects/A.md': task } : {})
  if (partial) held.list.mockResolvedValueOnce({ files: ['Projects/A.md'], folders: ['Projects/Sub'] })
  if (mode === 'list error') held.list.mockRejectedValueOnce(new Error('EIO'))
  else held.list.mockResolvedValueOnce({ files: [missing], folders: [] })

  await held.start()
  held.plugin.settings.dayCommentsEnabled = false
  await held.plugin.saveSettings()
  expect(held.saved).toStrictEqual([{ dayCommentsEnabled: false }])

  const next = vault({ [missing]: post }, 'Projects', { ...held.saved[0] })
  await next.start()
  expect(next.saved).toEqual([])
  await next.plugin.saveSettings()
  expect(next.saved).toStrictEqual([{ dayCommentsEnabled: false, projectCommentsEnabled: true }])
})

test('a hidden Markdown file does not keep the default pending', async () => {
  const { plugin, start, list, saved } = vault({ 'Projects/A.md': task })
  list.mockResolvedValueOnce({ files: ['Projects/A.md', 'Projects/._A.md'], folders: [] })
  await start()
  expect(plugin.settings.projectCommentsEnabled).toBe(false)
  expect(saved).toEqual([])
})

test('hidden folders are never listed when checking for posts', async () => {
  const { plugin, start, list } = vault({})
  list.mockResolvedValueOnce({ files: [], folders: ['Projects/.claude'] })
  list.mockResolvedValueOnce({ files: ['Projects/.claude/notes.md'], folders: [] })
  await start()
  expect(list.mock.calls).toEqual([['Projects']])
  expect(plugin.settings.projectCommentsEnabled).toBe(false)
})

test('dots inside a folder or note name do not hide an unindexed project', async () => {
  const { plugin, start, list } = vault({})
  list.mockResolvedValueOnce({ files: [], folders: ['Projects/Client.v2'] })
  list.mockResolvedValueOnce({ files: ['Projects/Client.v2/A.v2.md'], folders: [] })
  await start()
  expect(list.mock.calls).toEqual([['Projects'], ['Projects/Client.v2']])
  expect(plugin.settings.projectCommentsEnabled).toBeUndefined()
})

test('an incomplete disk listing cannot confirm that there are no posts', async () => {
  const { plugin, start, list } = vault({ 'Projects/A.md': task })
  list.mockResolvedValueOnce({ files: [], folders: [] })
  await start()
  expect(plugin.settings.projectCommentsEnabled).toBeUndefined()
})

test('a manual switch while checking the folder beats the default', async () => {
  const { plugin, start, list, saved } = vault({})
  list.mockImplementationOnce(async () => {
    plugin.settings.projectCommentsEnabled = true
    await plugin.saveSettings()
    return { files: [], folders: [] }
  })
  await start()
  expect(plugin.settings.projectCommentsEnabled).toBe(true)
  expect(saved).toStrictEqual([{ dayCommentsEnabled: true, projectCommentsEnabled: true }])
})

test('an undecided folder leaves comments unset across a day setting save until the next start', async () => {
  const notes = { 'Projects/A.md': post }
  const held = vault(notes, null)
  const changed = await held.start()
  expect(held.plugin.settings.projectCommentsEnabled).toBeUndefined()
  expect(changed).toBe(false)
  expect(held.cachedRead).not.toHaveBeenCalled()
  expect(held.saved).toEqual([])

  held.plugin.settings.dayCommentsEnabled = false
  await held.plugin.saveSettings()
  expect(held.saved).toStrictEqual([{ dayCommentsEnabled: false }])

  const next = vault(notes, 'Projects', { ...held.saved[0] })
  await next.start()
  expect(next.cachedRead).toHaveBeenCalledTimes(1)
  expect(next.saved).toEqual([])
  await next.plugin.saveSettings()
  expect(next.saved).toEqual([{ dayCommentsEnabled: false, projectCommentsEnabled: true }])
})

test.each([false, true])('a manual choice of %s while the folder is undecided survives restart', async (enabled) => {
  const notes = { 'Projects/A.md': post }
  const held = vault(notes, null)
  await held.start()
  held.plugin.settings.projectCommentsEnabled = enabled
  await held.plugin.saveSettings()

  const next = vault(notes, 'Projects', { ...held.saved[0] })
  expect(await next.start()).toBe(false)
  expect(next.plugin.settings.projectCommentsEnabled).toBe(enabled)
  expect(next.cachedRead).not.toHaveBeenCalled()
  expect(next.saved).toEqual([])
})

test('an unreadable project leaves the decision for the next start', async () => {
  const { plugin, start, saved, cachedRead } = vault({ 'Projects/A.md': new Error() })
  await expect(start()).rejects.toThrow()
  expect(saved).toEqual([])
  expect(plugin.settings.projectCommentsEnabled).toBeUndefined()
  cachedRead.mockResolvedValueOnce(post)
  await start()
  expect(saved).toEqual([])
  await plugin.saveSettings()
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

test('deleting the last post before a regular save hides the button on restart', async () => {
  const first = vault({ 'Projects/A.md': post })
  await first.start()
  expect(first.plugin.settings.projectCommentsEnabled).toBe(true)
  expect(first.saved).toEqual([])
  const next = vault({ 'Projects/A.md': '' })
  await next.start()
  expect(next.plugin.settings.projectCommentsEnabled).toBe(false)
  expect(next.saved).toEqual([])
})

test('starting with no posts does not rewrite the settings file just to store the default', async () => {
  const { plugin, start, saved } = vault({})
  await start()
  expect(plugin.settings.projectCommentsEnabled).toBe(false)
  expect(saved).toEqual([])
  await plugin.saveSettings()
  expect(saved).toEqual([{ dayCommentsEnabled: true, projectCommentsEnabled: false }])
})

describe('first project comment save during a reload', () => {
  const notes = { 'Projects/A.md': post }

  test('does not start a save when the project read finishes after beforeunload', async () => {
    const old = vault(notes)
    const reading = old.start()
    expect(old.cachedRead).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('beforeunload'))
    await reading
    expect(old.saved).toHaveLength(0)

    const next = vault(notes)
    await next.start()
    expect(next.saved).toEqual([])
    await next.plugin.saveSettings()
    expect(next.saved).toEqual([{ dayCommentsEnabled: true, projectCommentsEnabled: true }])
  })

  test('does not save if leaving while waiting for the folder check', async () => {
    const old = vault(notes)
    window.dispatchEvent(new Event('beforeunload'))
    await old.start()
    expect(old.saved).toHaveLength(0)
  })

  test('leaves a completed migration alone', async () => {
    const old = vault(notes)
    await old.start()
    expect(old.saved).toEqual([])
    await old.plugin.saveSettings()
    window.dispatchEvent(new Event('beforeunload'))
    expect(old.saved).toEqual([{ dayCommentsEnabled: true, projectCommentsEnabled: true }])
  })

  test('the surviving view can show the posts and save a manual choice', async () => {
    const old = vault(notes)
    const reading = old.start()
    window.dispatchEvent(new Event('beforeunload'))
    await reading
    expect(old.plugin.settings.projectCommentsEnabled).toBe(true)
    old.plugin.settings.projectCommentsEnabled = false
    await old.plugin.saveSettings()
    expect(old.saved).toEqual([{ dayCommentsEnabled: true, projectCommentsEnabled: false }])
  })
})
