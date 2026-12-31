/**
 * Comments while the log folder is undecided (Log and Logs both hold files,
 * none chosen) or its choice is still being saved. Add and Save then only ask or
 * wait for the folder: the comment is added or changed when the person does it
 * again, never on its own.
 *
 * Real: the path, day state and store services and the comments controller.
 * Fake: the vault, a map of files, and the view around the controller.
 */
import { Notice, TFile, TFolder, mockApp } from 'obsidian'
import { CommentsController, type CommentsControllerHost } from '@/features/comments/CommentsController'
import DayStatePersistenceService from '@/services/DayStatePersistenceService'
import DayStateStoreService from '@/services/DayStateStoreService'
import { PathService } from '@/services/PathService'
import { TaskChuteSettingTab } from '@/settings/SettingsTab'
import { DEFAULT_SETTINGS } from '@/settings/defaults'
import type { DayState, TaskChutePluginLike, TaskInstance } from '@/types'

type Surface = 'day' | 'task' | 'modal'
const SURFACES: Surface[] = ['day', 'task', 'modal']
const TODAY = '2026-12-16'
const TOMORROW = '2026-12-17'
const STATE = '2026-12-state.json'
const TASK = 'inst-plan'
const OTHER = 'inst-other'

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))
const choice = (name: string) => document.querySelector<HTMLButtonElement>(`button[data-folder-choice="${name}"]`)
const button = (within: ParentNode, text: string) =>
  Array.from(within.querySelectorAll<HTMLButtonElement>('button')).filter((el) => el.textContent === text).pop()!
const running = (instanceId: string, state = 'running') =>
  ({ instanceId, state, task: { path: `${instanceId}.md`, name: instanceId, frontmatter: {} } }) as unknown as TaskInstance

/** The notices on screen: shown, and not hidden since. */
const notices: string[] = []
const cleanups: Array<() => void> = []

function setup({ earlier = [] as string[], other = 'old.md' } = {}) {
  const files: Record<string, string> = { 'TaskChute/Log/old.md': '', [`TaskChute/Logs/${other}`]: '' }
  if (earlier.length) {
    const comments = earlier.map((text) => ({ id: text, at: 1, text, updatedAt: 1 }))
    files[`TaskChute/Log/${STATE}`] = JSON.stringify({ days: { [TODAY]: { comments } }, metadata: { version: '1.0', lastUpdated: '' } })
  }
  const file = (path: string) => Object.assign(Object.create(TFile.prototype) as TFile, { path })
  const inside = (path: string) => Object.keys(files).filter((name) => name.startsWith(`${path}/`))
  /** How many of the next day state writes fail, what happens during the next read, and how saving the settings ends. */
  const io = { failing: 0, writing: async () => undefined as void, reading: null as (() => Promise<void>) | null, settings: async () => undefined as void, savedLog: undefined as string | undefined }
  const save = async (path: string, text: string) => {
    if (path.endsWith(STATE) && io.failing > 0) {
      io.failing -= 1
      throw new Error('disk full')
    }
    if (path.endsWith(STATE)) await io.writing()
    files[path] = text
    return file(path)
  }
  const plugin = {
    settings: { ...DEFAULT_SETTINGS, folderNames: { task: 'Tasks', review: 'Reviews' } },
    saveSettings: async () => {
      const log = plugin.settings.folderNames?.log
      await io.settings()
      io.savedLog = log
    },
    registerDomEvent: () => undefined,
    manifest: { version: '1.0.0' },
    app: {
      ...mockApp,
      vault: {
        getAbstractFileByPath: (path: string) => {
          if (path in files) return file(path)
          // Obsidian does not list what starts with a dot.
          const children = inside(path).filter((name) => !name.includes('/.'))
          return inside(path).length ? Object.assign(Object.create(TFolder.prototype) as TFolder, { children }) : null
        },
        getFiles: () => [],
        getMarkdownFiles: () => [],
        createFolder: async () => undefined,
        create: save,
        modify: (found: TFile, text: string) => save(found.path, text),
        read: async (found: TFile) => {
          const text = files[found.path]
          const during = found.path.endsWith(STATE) ? io.reading : null
          if (during) io.reading = null
          await during?.()
          return text
        },
        adapter: { exists: async (path: string) => path in files, list: async (path: string) => ({ files: inside(path), folders: [] }) },
      },
      workspace: { layoutReady: true },
    },
  } as unknown as TaskChutePluginLike
  const paths = new PathService(plugin as never)
  plugin.pathManager = paths
  const days = new DayStatePersistenceService(plugin)
  plugin.dayStateService = days
  paths.onFolderChosen(() => days.clearCache())
  cleanups.push(() => paths.dispose())

  const shows = { day: TODAY, running: [TASK, OTHER], today: TODAY }
  const store = new DayStateStoreService({
    dayStateService: days,
    getCurrentDateString: () => shows.day,
    parseDateString: (key) => new Date(`${key}T00:00:00`),
    logFolderSaving: () => paths.folderChoiceSaving('log'),
  })
  // The view does not wait for these saves, so a failed one would end the test.
  Object.assign(store, { persistAsync: (key?: string) => void store.persist(key).catch(() => undefined) })
  const root = document.body.createDiv()
  const area = root.createDiv()
  const rows = area.createDiv()
  /** While the list is read again, its rows are drawn before the timers are back. */
  let reading: Promise<void> | null = null
  const settled = async () => {
    while (reading) await reading
  }
  let restored = true
  const rerender = () => {
    rows.empty()
    for (const id of [TASK, OTHER]) {
      const panel = controller.renderPanel(running(id, restored && shows.running.includes(id) ? 'running' : 'idle'))
      if (panel) rows.appendChild(panel)
    }
    controller.renderDay()
  }
  const host: CommentsControllerHost = {
    app: plugin.app,
    tv: (_key, fallback, vars) => fallback.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name])),
    store,
    getDateKey: () => shows.day,
    isViewingToday: () => shows.day === shows.today,
    getRoot: () => root,
    getDayLabel: () => shows.day,
    rerender,
    getInstanceTitle: (id) => id,
    getCommandTargetInstanceId: () => TASK,
    getRunningInstanceIds: () => shows.running.filter((id) => id === TASK),
    settled,
    isNarrow: () => false,
    isPhone: () => false,
    isDayCommentsEnabled: () => true,
    isRowCommentsEnabled: () => false,
    registerCleanup: () => undefined,
  }
  const controller = new CommentsController(host)
  controller.mountDay(area)
  const reload = () => {
    const pass = (async () => {
      store.clear()
      await store.ensure(shows.day)
      restored = false
      rerender()
      await settle(1)
      restored = true
      rerender()
    })()
    reading = pass
    return pass.finally(() => {
      if (reading === pass) reading = null
    })
  }
  // The view reads the day again once a folder is chosen.
  paths.onFolderChosen(() => void reload())

  const dayWindow = () => area.querySelector<HTMLElement>(':scope > .taskchute-day-comments-window')
  const modal = () => Array.from(document.querySelectorAll<HTMLElement>('.taskchute-comment-entry-modal')).pop()
  const place = (surface: Surface) => (surface === 'day' ? dayWindow() : surface === 'task' ? rows : modal())!
  const input = (surface: Surface) => place(surface).querySelector('textarea')!
  return {
    plugin,
    paths,
    io,
    store,
    shows,
    days,
    rows,
    reload,
    settled,
    async choose(name: string) {
      await new Promise<void>((resolve) => {
        const off = paths.onFolderChosen(() => {
          off()
          resolve()
        })
        choice(name)!.click()
      })
      await settled()
      await settle(0)
    },
    controller,
    input,
    dayWindow,
    /** Presses the button that opens the place, or closes it when it is open. */
    async toggle(surface: Surface, instanceId = TASK) {
      await store.ensure(shows.day)
      if (surface === 'day') area.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!.click()
      else if (surface === 'task') controller.togglePanel(running(instanceId))
      else controller.leaveRunningComment()
    },
    write(surface: Surface, text: string) {
      input(surface).value = text
      input(surface).dispatchEvent(new Event('input'))
    },
    async add(surface: Surface) {
      button(place(surface), 'Add').click()
      await settle()
    },
    listed: () =>
      [...store.getComments({ dateKey: TODAY }), ...store.getComments({ dateKey: TODAY, instanceId: TASK })].map(({ text }) => text),
    /** Every comment in both folders' files, as "folder/day text@task". */
    saved: () =>
      ['Log', 'Logs'].flatMap((name) => {
        const stored = JSON.parse(files[`TaskChute/${name}/${STATE}`] ?? '{"days":{}}') as { days: Record<string, DayState> }
        return Object.entries(stored.days).flatMap(([date, day]) =>
          (day.comments ?? [])
            .filter(({ deletedAt }) => !deletedAt)
            .map(({ text, instanceId }) => `${name}/${date} ${text}${instanceId ? `@${instanceId}` : ''}`),
        )
      }),
  }
}

/** The dialog that offers a text whose input is gone. */
const kept = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.taskchute-comment-entry-modal')).find((el) => button(el, 'Copy'))

const onTask = (surface: Surface) => (surface === 'day' ? '' : `@${TASK}`)
const CHOSEN = /^The log folder is set\. The comment has not been added yet\./
const UNDECIDED = /^The comment was not saved because the log folder is not decided\./

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  // Only the clock: the vault's reads and writes run on real timers.
  jest.useFakeTimers({
    now: new Date(2026, 11, 16, 13, 0, 0),
    doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'nextTick', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'hrtime'],
  })
  notices.length = 0
  ;(Notice as unknown as jest.Mock).mockImplementation((text: string) => {
    notices.push(text)
    return { hide: () => void notices.splice(notices.indexOf(text) >>> 0, 1) }
  })
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  document.body.empty()
  jest.restoreAllMocks()
  jest.useRealTimers()
})

describe('a comment written while the log folder is undecided', () => {
  test.each(SURFACES)('choosing a folder does not add it (%s): the text waits in its input for Add', async (surface) => {
    const { toggle, write, add, input, listed, saved, choose } = setup()
    await toggle(surface)
    write(surface, 'mine')
    await add(surface)
    await choose('Log')

    expect(input(surface).value).toBe('mine')
    expect(listed()).toEqual([])
    expect(saved()).toEqual([])
    expect(notices).toEqual([expect.stringMatching(CHOSEN)])
  })

  test.each(SURFACES)('Add again after choosing saves it once, in the chosen folder, on its day and target (%s)', async (surface) => {
    const { toggle, write, add, saved, reload, choose } = setup({ earlier: ['earlier'] })
    await toggle(surface)
    write(surface, 'mine')
    await add(surface)
    await choose('Log')
    write(surface, 'mine, and more')
    await add(surface)
    await reload()

    expect(saved()).toEqual([`Log/${TODAY} earlier`, `Log/${TODAY} mine, and more${onTask(surface)}`])
    expect(notices).toEqual([])
  })

  test.each(SURFACES)('leaving the choice keeps the text and says it is not saved (%s)', async (surface) => {
    const { toggle, write, add, input, listed, saved } = setup()
    await toggle(surface)
    write(surface, 'mine')
    for (let i = 0; i < 2; i += 1) {
      await add(surface)
      button(document.body, 'Cancel').click()
      await settle()
      // One notice, however often it is tried.
      expect(notices).toEqual([expect.stringMatching(UNDECIDED)])
      expect(input(surface).value).toBe('mine')
    }
    expect(listed()).toEqual([])
    expect(saved()).toEqual([])
  })

  test('a choice that cannot be saved keeps the text and says so', async () => {
    const { io, toggle, write, add, input, listed, saved } = setup()
    io.settings = async () => {
      throw new Error('settings not saved')
    }
    await toggle('day')
    write('day', 'mine')
    await add('day')
    choice('Log')!.click()
    await settle()

    expect(input('day').value).toBe('mine')
    expect(listed()).toEqual([])
    expect(saved()).toEqual([])
    expect(notices).toEqual([expect.stringMatching(/^The comment was not saved\. Your text is still in the input\./)])
  })

  test('text nobody added stays out when a write fails, something else is saved and the day is read again', async () => {
    const { io, toggle, write, add, store, reload, listed, saved, choose } = setup({ earlier: ['earlier'] })
    await toggle('day')
    write('day', 'mine')
    await add('day')
    io.failing = 1
    await choose('Log')
    for (let i = 0; i < 2; i += 1) {
      store.setHidden([{ path: `b${i}.md`, instanceId: null }], TODAY)
      await settle()
      await reload()
      expect(listed()).toEqual(['earlier'])
      expect(saved()).toEqual([`Log/${TODAY} earlier`])
    }
  })

  test("a task's comments stay open with the text while the list is read again, and Add saves it for that task", async () => {
    const { toggle, write, add, rows, saved, choose } = setup()
    await toggle('task')
    write('task', 'mine')
    await add('task')
    await choose('Logs')
    expect(Array.from(rows.querySelectorAll('textarea'), ({ value }) => value)).toEqual(['mine'])
    expect(kept()).toBeUndefined()
    await add('task')
    expect(saved()).toEqual([`Logs/${TODAY} mine@${TASK}`])
  })

  test("a task's comments close as before when it stops later on", async () => {
    const { controller, toggle, write, add, rows, reload, shows, choose } = setup()
    await toggle('task')
    write('task', 'mine')
    await add('task')
    await choose('Log')
    shows.running = []
    await reload()
    shows.running = [TASK]
    await reload()
    expect(rows.querySelector('textarea')).toBeNull()
    expect(controller.commentButton(running(TASK))?.open).toBe(false)
  })

  test('the task is not running in the chosen folder: its text is offered to copy, and goes nowhere else', async () => {
    const { toggle, write, add, rows, shows, listed, saved, choose } = setup({ earlier: ['earlier'] })
    const copied: string[] = []
    Object.assign(navigator, { clipboard: { writeText: async (text: string) => void copied.push(text) } })
    await toggle('task')
    write('task', 'mine')
    await add('task')
    shows.running = [OTHER]
    await choose('Logs')

    expect(kept()!.querySelector('textarea')!.value).toBe('mine')
    // No longer "add it again": there is no input to do that in.
    expect(notices).toEqual([])
    button(kept()!, 'Copy').click()
    await settle()
    expect(copied).toEqual(['mine'])
    expect(kept()).toBeDefined()
    button(kept()!, 'Close').click()
    await toggle('task', OTHER)
    shows.running = [OTHER, TASK]
    expect(rows.querySelector('textarea')?.value ?? '').toBe('')
    expect(listed()).toEqual([])
    expect(saved()).toEqual([`Log/${TODAY} earlier`])
  })

  test('the date changes while the folder is chosen: the text stays on its day to copy, and the notice says where', async () => {
    const { toggle, write, add, input, shows, reload, dayWindow, saved, choose } = setup()
    await toggle('day')
    write('day', 'mine')
    await add('day')
    shows.day = TOMORROW
    shows.today = TOMORROW
    await choose('Log')

    expect(notices).toEqual([expect.stringMatching(new RegExp(`^The date has changed, and the comment has not been added yet\\..*${TODAY}`))])
    expect(input('day')).toMatchObject({ value: '', readOnly: false })
    shows.day = TODAY
    await reload()
    expect(input('day')).toMatchObject({ value: 'mine', readOnly: true })
    expect(Array.from(dayWindow()!.querySelectorAll('button'), (el) => el.textContent)).not.toContain('Add')
    expect(saved()).toEqual([])
  })

  test('a look at another day in between leaves the text on its own day', async () => {
    const { toggle, write, add, input, shows, reload, dayWindow, saved, choose } = setup()
    await toggle('day')
    write('day', 'mine')
    await add('day')
    await choose('Log')
    shows.day = TOMORROW
    await reload()
    expect(dayWindow()!.querySelector('textarea')).toBeNull()
    shows.day = TODAY
    await reload()
    expect(input('day').value).toBe('mine')
    await add('day')
    expect(saved()).toEqual([`Log/${TODAY} mine`])
  })

  test('added after midnight it goes to the new day once, as any comment does', async () => {
    const { toggle, write, add, saved, choose } = setup()
    await toggle('day')
    write('day', 'mine')
    await add('day')
    await choose('Log')
    jest.setSystemTime(new Date(2026, 11, 17, 0, 1, 0))
    await add('day')
    expect(saved()).toEqual([`Log/${TOMORROW} mine`])
  })

  test('another task opened in between does not get the text', async () => {
    const { toggle, write, add, input, saved, choose } = setup()
    await toggle('task')
    write('task', 'mine')
    await add('task')
    await choose('Log')
    await toggle('task', OTHER)
    expect(input('task').value).toBe('')
    write('task', 'for the other')
    await add('task')
    await toggle('task')
    expect(input('task').value).toBe('mine')
    await add('task')
    expect(saved()).toEqual([`Log/${TODAY} for the other@${OTHER}`, `Log/${TODAY} mine@${TASK}`])
  })
})

type World = ReturnType<typeof setup>

/** A choice made in the settings. The result ends the saving of it. */
function chooseInSettings({ paths, io, settled }: World, name = 'Log'): (saved: boolean) => Promise<void> {
  let end!: (saved: boolean) => void
  io.settings = () =>
    new Promise<void>((resolve, reject) => {
      end = (saved) => (saved ? resolve() : reject(new Error('settings not saved')))
    })
  const choosing = paths.chooseFolderName('log', name).catch(() => undefined)
  io.settings = async () => undefined
  return async (saved) => {
    end(saved)
    await choosing
    await settled()
    await settle(0)
  }
}

describe('a choice of the log folder that is still being saved', () => {
  test.each(SURFACES)('Add waits for it, and adds only when pressed again (%s)', async (surface) => {
    const world = setup({ earlier: ['earlier'] })
    const { toggle, write, add, input, listed, saved, reload } = world
    await toggle(surface)
    write(surface, 'mine')
    const end = chooseInSettings(world)
    await add(surface)
    await add(surface)
    expect(input(surface).value).toBe('mine')
    expect(listed()).not.toContain('mine')
    expect(saved()).toEqual([`Log/${TODAY} earlier`])
    expect(notices).toEqual([])

    await end(true)
    expect(input(surface).value).toBe('mine')
    expect(saved()).toEqual([`Log/${TODAY} earlier`])
    expect(notices).toEqual([expect.stringMatching(CHOSEN)])
    await add(surface)
    await reload()
    expect(saved()).toEqual([`Log/${TODAY} earlier`, `Log/${TODAY} mine${onTask(surface)}`])
  })

  test.each(SURFACES)('when it cannot be saved, the folder is asked for and the comment goes to that one (%s)', async (surface) => {
    const world = setup({ earlier: ['earlier'] })
    const { toggle, write, add, input, saved, reload, choose } = world
    await toggle(surface)
    write(surface, 'mine')
    const end = chooseInSettings(world)
    await add(surface)
    await end(false)
    await choose('Logs')
    expect(input(surface).value).toBe('mine')
    expect(saved()).toEqual([`Log/${TODAY} earlier`])
    expect(notices).toEqual([expect.stringMatching(CHOSEN)])
    await add(surface)
    await reload()
    expect(saved()).toEqual([`Log/${TODAY} earlier`, `Logs/${TODAY} mine${onTask(surface)}`])
  })

  test('changed to the other folder meanwhile: the comment goes there once, and the first folder is left as it was', async () => {
    const world = setup({ earlier: ['earlier'] })
    const { toggle, write, add, saved, reload } = world
    await toggle('day')
    write('day', 'mine')
    const endFirst = chooseInSettings(world)
    await add('day')
    const endSecond = chooseInSettings(world, 'Logs')
    await endFirst(true)
    await add('day')
    expect(notices).toEqual([])
    await endSecond(true)
    expect(notices).toEqual([expect.stringMatching(CHOSEN)])
    expect(saved()).toEqual([`Log/${TODAY} earlier`])
    await add('day')
    await reload()
    expect(saved()).toEqual([`Log/${TODAY} earlier`, `Logs/${TODAY} mine`])
  })

  test('with the folder already chosen, a save of other settings does not hold Add up', async () => {
    const { paths, settled, plugin, toggle, write, add, saved } = setup()
    await paths.chooseFolderName('log', 'Log')
    await settled()
    await toggle('day')
    write('day', 'mine')
    const finish = paths.noteFolderNamesSaving(plugin.settings.folderNames)
    await add('day')
    expect(saved()).toEqual([`Log/${TODAY} mine`])
    finish(true)
  })

  test.each<Surface>(['day', 'task'])('no longer chosen once the day is read: the text is back in its input, with what to do next (%s)', async (surface) => {
    const { io, paths, settled, plugin, store, reload, toggle, write, add, input, listed, saved, choose } = setup({ earlier: ['earlier'] })
    await paths.chooseFolderName('log', 'Log')
    await settled()
    await toggle(surface)
    write(surface, 'mine')
    io.reading = async () => {
      write(surface, 'typed since')
      delete plugin.settings.folderNames!.log
    }
    store.clear()
    await add(surface)
    expect(input(surface).value).toBe('mine\ntyped since')
    expect(listed()).not.toContain('mine')

    await choose('Log')
    expect(notices).toEqual([expect.stringMatching(CHOSEN)])
    expect(saved()).toEqual([`Log/${TODAY} earlier`])
    await add(surface)
    await reload()
    expect(saved()).toEqual([`Log/${TODAY} earlier`, `Log/${TODAY} mine\ntyped since${onTask(surface)}`])
  })

  test('no longer chosen once the day is read, and the same text typed on meanwhile: it is in the input once', async () => {
    const { io, paths, settled, plugin, store, toggle, write, add, input } = setup({ earlier: ['earlier'] })
    await paths.chooseFolderName('log', 'Log')
    await settled()
    await toggle('day')
    write('day', 'mine')
    io.reading = async () => {
      write('day', 'mine, and more')
      delete plugin.settings.folderNames!.log
    }
    store.clear()
    await add('day')
    expect(input('day').value).toBe('mine, and more')
  })

  /** The day was read from a folder whose choice was then undone, so its comments are on screen. */
  async function undecidedWithComments(): Promise<World> {
    const world = setup({ earlier: ['earlier'] })
    const end = chooseInSettings(world)
    await world.reload()
    await end(false)
    expect(world.days.isFolderHeld()).toBe(true)
    expect(world.listed()).toEqual(['earlier'])
    await world.toggle('day')
    return world
  }

  test('undone after its comments were shown, rewriting one waits for the folder: the new text stays open, and Save again saves it', async () => {
    const { dayWindow, saved, reload, choose } = await undecidedWithComments()
    const editor = () => dayWindow()!.querySelector<HTMLTextAreaElement>('li.is-editing textarea')
    dayWindow()!.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
    editor()!.value = 'rewritten'
    editor()!.dispatchEvent(new Event('input'))
    button(dayWindow()!, 'Save').click()
    await settle()
    await choose('Log')
    expect(editor()?.value).toBe('rewritten')
    expect(notices).toEqual([expect.stringMatching(/^The log folder is set\. The comment has not been changed yet\./)])
    expect(saved()).toEqual([`Log/${TODAY} earlier`])

    button(dayWindow()!, 'Save').click()
    await settle()
    await reload()
    expect(saved()).toEqual([`Log/${TODAY} rewritten`])
  })

  test('undone after its comments were shown, a rewrite of a comment the chosen folder does not have is offered to copy', async () => {
    const { dayWindow, listed, saved, choose } = await undecidedWithComments()
    dayWindow()!.querySelector<HTMLButtonElement>('.taskchute-comment-edit')!.click()
    const editor = dayWindow()!.querySelector<HTMLTextAreaElement>('li.is-editing textarea')!
    editor.value = 'rewritten'
    editor.dispatchEvent(new Event('input'))
    button(dayWindow()!, 'Save').click()
    await settle()
    await choose('Logs')

    expect(kept()!.querySelector('textarea')!.value).toBe('rewritten')
    expect(notices).toEqual([])
    expect(dayWindow()!.querySelector('textarea')!.value).toBe('')
    expect(listed()).toEqual([])
    expect(saved()).toEqual([`Log/${TODAY} earlier`])
  })

  test('undone after its comments were shown, a rewrite in the completion dialog is not taken until the folder is chosen', async () => {
    const { controller, store, saved, choose } = await undecidedWithComments()
    const rewrite = async () => {
      const taken = controller.updateRunningComment(store.getComments({ dateKey: TODAY })[0], 'rewritten', () => undefined)
      await settle()
      return taken
    }
    expect(await rewrite()).toBe(false)
    await choose('Log')
    expect(saved()).toEqual([`Log/${TODAY} earlier`])
    expect(await rewrite()).toBe(true)
    expect(saved()).toEqual([`Log/${TODAY} rewritten`])
  })

  test('undone after its comments were shown, deleting one waits for the folder: it stays, and says so', async () => {
    const { dayWindow, listed, saved, choose } = await undecidedWithComments()
    const remove = async () => {
      dayWindow()!.querySelector<HTMLButtonElement>('.taskchute-comment-delete')!.click()
      await settle()
      button(document.body, 'Delete').click()
      await settle()
    }
    await remove()
    expect(listed()).toEqual(['earlier'])
    button(document.body, 'Cancel').click()
    await settle()
    expect(listed()).toEqual(['earlier'])
    expect(notices).toEqual([expect.stringMatching(/^The comment was not changed because the log folder is not decided\./)])

    await remove()
    await choose('Log')
    expect(saved()).toEqual([`Log/${TODAY} earlier`])
    await remove()
    expect(saved()).toEqual([])
  })
})

describe('a log folder already chosen, and the other one pressed on a screen left open from before', () => {
  const FOLDER = 'folderChoice.log'

  /** Something else asks for the folder while the settings are open, and Log is chosen on one of the two. */
  async function chooseLog(left: 'dialog' | 'settings') {
    const world = setup({ earlier: ['earlier'] })
    const { paths, plugin, toggle, write } = world
    const tab = new TaskChuteSettingTab(plugin.app, plugin as never)
    const redrawn = jest.spyOn(tab, 'update')
    void paths.requireGroupFolderPath('log')
    await settle()
    if (left === 'dialog') {
      await tab.setControlValue(FOLDER, 'Log')
      await world.settled()
    } else await world.choose('Log')
    redrawn.mockClear()
    await toggle('day')
    write('day', 'mine')
    const pressLogs = async () => {
      if (left === 'dialog') choice('Logs')!.click()
      else await tab.setControlValue(FOLDER, 'Logs')
      await settle()
    }
    return { ...world, tab, redrawn, pressLogs }
  }

  test.each(['dialog', 'settings'] as const)('it stays as it was, says which one is in use, and the comment is there (%s)', async (left) => {
    const { io, plugin, paths, store, tab, redrawn, pressLogs, add, reload, listed, saved } = await chooseLog(left)
    // The comment is still to be written, after another save, when Logs is pressed.
    store.setHidden([{ path: 'a.md', instanceId: null }], TODAY)
    const adding = add('day')
    await pressLogs()
    await adding
    await reload()

    expect(notices).toEqual([expect.stringMatching(/^TaskChute\/Log is already chosen and in use\. Nothing was changed\.$/)])
    expect(choice('Logs')).toBeNull()
    expect(plugin.settings.folderNames?.log).toBe('Log')
    expect(io.savedLog).toBe('Log')
    expect(paths.getLogDataPath()).toBe('TaskChute/Log')
    expect(tab.getControlValue(FOLDER)).toBe('Log')
    // The settings show it again as it is; the dialog closes by itself.
    expect(redrawn).toHaveBeenCalledTimes(left === 'settings' ? 1 : 0)
    expect(listed()).toEqual(['mine', 'earlier'])
    expect(saved()).toEqual([`Log/${TODAY} earlier`, `Log/${TODAY} mine`])
  })

  test('a choice that could not be saved can still be made again, also with the other name', async () => {
    const { io, paths, plugin } = setup()
    io.settings = async () => {
      throw new Error('settings not saved')
    }
    await expect(paths.chooseFolderName('log', 'Log')).rejects.toThrow('settings not saved')
    io.settings = async () => undefined
    await expect(paths.chooseFolderName('log', 'Logs')).resolves.toBe('TaskChute/Logs')
    expect(plugin.settings.folderNames?.log).toBe('Logs')
    expect(notices).toEqual([])
  })

  /** Log and then Logs are chosen before either is saved. Only Log can be saved. */
  async function secondChoiceFails(): Promise<World> {
    const world = setup({ earlier: ['earlier'] })
    const endLog = chooseInSettings(world, 'Log')
    const endLogs = chooseInSettings(world, 'Logs')
    await endLog(true)
    await endLogs(false)
    expect(world.plugin.settings.folderNames?.log).toBe('Log')
    return world
  }

  test('back in the first folder after the second could not be saved: its comments are shown, and stay when one is added', async () => {
    const { toggle, write, add, reload, listed, saved } = await secondChoiceFails()
    expect(listed()).toEqual(['earlier'])
    await toggle('day')
    write('day', 'mine')
    await add('day')
    await reload()
    expect(saved()).toEqual([`Log/${TODAY} earlier`, `Log/${TODAY} mine`])
  })

  test('back in the first folder after the second could not be saved: the second is not taken any more', async () => {
    const { paths, plugin } = await secondChoiceFails()
    await paths.chooseFolderName('log', 'Logs')
    expect(plugin.settings.folderNames?.log).toBe('Log')
    expect(notices).toEqual([expect.stringMatching(/^TaskChute\/Log is already chosen and in use\./)])
  })

  test('the other folder holds only what Obsidian does not list: it is not taken either', async () => {
    const { paths, plugin } = setup({ other: '.heatmap/2026.json' })
    await paths.chooseFolderName('log', 'Log')
    await paths.chooseFolderName('log', 'Logs')
    expect(plugin.settings.folderNames?.log).toBe('Log')
    expect(notices).toEqual([expect.stringMatching(/^TaskChute\/Log is already chosen and in use\./)])
  })

  test('the same folder chosen again while a comment is being saved: the comment stays when something else is saved', async () => {
    const { io, paths, settled, store, toggle, write, add, reload, saved } = setup({ earlier: ['earlier'] })
    await paths.chooseFolderName('log', 'Log')
    await settled()
    await toggle('day')
    write('day', 'mine')
    io.writing = () => settle(20) as Promise<void>
    await add('day')
    await paths.chooseFolderName('log', 'Log')
    await settle()
    store.setHidden([{ path: 'a.md', instanceId: null }], TODAY)
    await settle(60)
    await reload()
    expect(saved()).toEqual([`Log/${TODAY} earlier`, `Log/${TODAY} mine`])
    expect(notices).toEqual([])
  })
})
