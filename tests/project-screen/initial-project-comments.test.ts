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
  return { plugin, cachedRead, saved, start: () => initialize(() => true) }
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

test.each(['', '/'])('never searches the entire vault for folder "%s"', async (folder) => {
  const { plugin, start, saved, cachedRead } = vault({ 'Other/B.md': post }, folder)
  await start()
  expect(plugin.settings.projectCommentsEnabled).toBe(false)
  expect(saved).toEqual([])
  expect(cachedRead).not.toHaveBeenCalled()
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
