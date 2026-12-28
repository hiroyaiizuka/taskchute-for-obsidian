import { Notice, TFile, TFolder } from 'obsidian'
import { GoalsView } from '@/features/goal/ui/GoalsView'
import type { GoalSectionKey } from '@/features/goal/GoalNoteSections'

function note(purpose = 'S', count = 30): string {
  return `## Purpose\n\n${purpose}\n\n## Success line\n\n${count} students\n\n## Notes\n\nFriday\n`
}

function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return { wait, release }
}

async function flush() {
  await jest.advanceTimersByTimeAsync(0)
}

async function editor() {
  jest.mocked(Notice).mockClear()
  const goal = (basename: string) => Object.assign(new TFile(), { path: 'Goals/' + basename + '.md', basename, extension: 'md' })
  const file = goal('Draft')
  const other = goal('Other')
  const folder = Object.assign(new TFolder(), { path: 'Goals', children: [file, other] })
  let body = note()
  const listeners: Array<(target: TFile) => void> = []
  const changed = (target: TFile) => listeners.forEach(listener => listener(target))
  let read: ReturnType<typeof gate> | undefined
  const writes: Array<() => void> = []
  let delay: 'before' | 'after' | 'fail' | undefined
  const vault = {
    getAbstractFileByPath: (path: string) => path === folder.path ? folder : folder.children.find(f => f.path === path),
    on: jest.fn(),
    cachedRead: async (target: TFile) => {
      if (target === other) return note('Other')
      const snapshot = body
      const pending = read
      read = undefined
      await pending?.wait
      return snapshot
    },
    process: async (target: TFile, edit: (content: string) => string) => {
      if (target !== file) throw new Error('Wrong goal')
      // A pending blur takes either the read or write path. Let the following redraw read freely.
      if (delay) read = undefined
      const before = body
      const stage = delay
      if (stage) {
        delay = 'before'
        const pause = gate()
        writes.push(pause.release)
        if (stage !== 'after') await pause.wait
        if (stage === 'fail') throw new Error('Write failed')
        const next = edit(body)
        if (stage === 'after') await pause.wait
        body = next
      } else {
        body = edit(body)
      }
      if (body !== before) changed(file)
    },
  }
  const app = {
    vault,
    metadataCache: { getFileCache: () => ({ frontmatter: {} }), on: (_: string, fn: typeof changed) => { listeners.push(fn) } },
    workspace: { onLayoutReady: jest.fn(), on: jest.fn() },
  }
  const host = {
    app, settings: { goalsFolder: 'Goals', goalFeatureEnabled: true, aiTaskEnabled: false },
    aiTaskManager: { onChange: jest.fn() },
    pathManager: { getTaskFolderPath: () => 'Tasks', getProjectFolderPath: () => 'Projects' },
  }
  async function mount() {
    const root = document.body.createDiv()
    const view = new GoalsView({ app } as never, host as never)
    Object.assign(view, {
      app, containerEl: root, contentEl: root.createDiv(), registerEvent: jest.fn(),
      registerDomEvent: (el: HTMLElement, name: string, listener: EventListener) => el.addEventListener(name, listener),
    })
    await GoalsView.prototype.onOpen.call(view)
    return view
  }
  const view = await mount()
  const area = (key: GoalSectionKey) => view.contentEl.querySelector<HTMLTextAreaElement>('[data-section="' + key + '"]')!
  const latest = () => view.contentEl.querySelector<HTMLButtonElement>('.taskchute-show-latest')
  const select = async (target: TFile) => { view.select(target.path); await flush() }
  await select(file)
  function check(purpose: string, count = 30, notices = 0, button = false, content = note(purpose, count)) {
    expect(body).toBe(content)
    expect(area('purpose').value).toBe(purpose)
    expect(area('successLine').value).toBe(count + ' students')
    expect(area('notes').value).toBe('Friday')
    expect(!!latest()).toBe(button)
    expect(Notice).toHaveBeenCalledTimes(notices)
  }
  check('S')
  return {
    check, area,
    rename: () => Object.assign(file, { path: 'Goals/Renamed.md', basename: 'Renamed' }),
    secondPanel: async () => {
      const panel = await mount()
      panel.select(file.path)
      await flush()
      const current = () => panel.contentEl.querySelector<HTMLTextAreaElement>('[data-section="successLine"]')!
      const button = () => panel.contentEl.querySelector<HTMLButtonElement>('.taskchute-show-latest')
      return {
        area: current(),
        latest: button,
        check: (count: number, draft = false) => {
          expect(current().value).toBe(count + ' students')
          expect(!!button()).toBe(draft)
        },
        close: () => GoalsView.prototype.onClose.call(panel),
      }
    },
    edit: async (value: string, key: GoalSectionKey = 'purpose') => {
      const input = area(key)
      input.focus()
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.blur()
      await flush()
    },
    revisit: async () => {
      await select(other)
      expect(area('purpose').value).toBe('Other')
      expect(area('successLine').value).toBe('30 students')
      expect(latest()).toBeNull()
      await select(file)
    },
    delay: (stage: typeof delay) => { delay = stage },
    finishFirst: async () => { writes.shift()?.(); await flush() },
    drain: async (newestFirst = false) => {
      while (writes.length) {
        const release = newestFirst ? writes.pop() : writes.shift()
        release!()
        await flush()
      }
      delay = undefined
    },
    discard: async () => { latest()!.click(); await flush() },
    sync: (count = 40) => { body = note('S', count) },
    pauseRead: () => {
      const pending = gate()
      read = pending
      return async () => { pending.release(); await flush() }
    },
    redraw: async () => { changed(file); await jest.advanceTimersByTimeAsync(300) },
    close: () => GoalsView.prototype.onClose.call(view),
  }
}

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => {
  jest.useRealTimers()
  document.body.replaceChildren()
})

describe.each(['before', 'after'] as const)('A paused %s preparing its write', stage => {
  test.each(['ACB', 'ABC'])('the newest edit C wins in order %s', async order => {
    const s = await editor()
    s.delay(stage)
    await s.edit('A')
    await s.edit('B')
    await s.revisit()
    await s.edit('C')
    await s.finishFirst()
    // On separate panels C can reach the vault before the older queued B.
    await s.drain(order === 'ABC')
    await s.redraw()
    s.check('C')
    await s.revisit()
    s.check('C')
    await s.close()
  })

  test('discard on the reopened panel cancels B and allows D', async () => {
    const s = await editor()
    s.delay(stage)
    await s.edit('A')
    await s.edit('B')
    await s.revisit()
    await s.discard()
    await s.drain()
    await s.revisit()
    s.check(stage === 'after' ? 'A' : 'S')
    await s.edit('D')
    s.check('D')
    await s.close()
  })

  test('B is visible on return and saves without another edit', async () => {
    const s = await editor()
    s.delay(stage)
    await s.edit('A')
    await s.edit('B')
    await s.revisit()
    s.check('B', 30, 0, true, note())
    await s.drain()
    await s.redraw()
    s.check('B')
    await s.close()
  })
})

test.each(['ordered', 'reversed'])('restore the original text with %s reads', async order => {
  const s = await editor()
  s.sync()
  const edit = (count: number) => s.edit(count + ' students', 'successLine')
  await edit(50)
  s.check('S', 50, 1, true, note('S', 40))
  const finish = s.pauseRead()
  await edit(30)
  if (order === 'ordered') await finish()
  await s.redraw()
  if (order === 'reversed') {
    await finish()
    s.check('S', 30, 1, true, note('S', 40))
    await edit(35)
    s.check('S', 35, 2, true, note('S', 40))
    await edit(36)
    s.check('S', 36, 3, true, note('S', 40))
    await s.discard()
  }
  const notices = order === 'ordered' ? 1 : 3
  s.check('S', 40, notices)
  await edit(35)
  s.check('S', 35, notices)
  await s.close()
})

test.each(['same panel', 'after returning', 'before redraw'])('own save does not conflict: %s', async when => {
  const s = await editor()
  s.delay('after')
  await s.edit('A')
  if (when !== 'same panel') await s.revisit()
  if (when === 'before redraw') await s.finishFirst()
  await s.edit('B')
  await s.drain()
  await s.redraw()
  s.check('B')
  await s.close()
})

test('two fields survive a round trip and independent writes', async () => {
  const s = await editor()
  s.delay('before')
  await s.edit('A')
  await s.edit('45 students', 'successLine')
  await s.revisit()
  s.check('A', 45, 0, true, note())
  await s.drain(true)
  await s.redraw()
  s.check('A', 45)
  await s.close()
})

test('a failed A does not lose the newest C', async () => {
  const s = await editor()
  s.delay('fail')
  await s.edit('A')
  await s.edit('B')
  await s.revisit()
  await s.edit('C')
  await s.drain()
  await s.revisit()
  s.check('C', 30, 1)
  await s.close()
})

test('a refresh cannot accept a revision hidden by typing in the same field', async () => {
  const s = await editor()
  s.sync()
  await s.edit('50 students', 'successLine')
  const finish = s.pauseRead()
  await s.edit('30 students', 'successLine')
  const area = s.area('successLine')
  area.focus()
  area.value = '35 students'
  area.dispatchEvent(new Event('input', { bubbles: true }))
  await finish()
  area.blur()
  await flush()
  s.check('S', 35, 2, true, note('S', 40))
  await s.close()
})

test('discard during a pending read lets the next edit use the newly visible value', async () => {
  const s = await editor()
  s.sync()
  await s.edit('50 students', 'successLine')
  const finish = s.pauseRead()
  await s.edit('30 students', 'successLine')
  await s.discard()
  s.check('S', 40, 1)
  await s.edit('35 students', 'successLine')
  await finish()
  s.check('S', 35, 1)
  await s.close()
})

describe.each(['before', 'after'])('editing %s discarded saves finish', when => {
  test.each([40, 45])('compare with the displayed 40 when the note contains %i', async count => {
    const s = await editor()
    s.sync()
    s.delay('before')
    await s.edit('50 students', 'successLine')
    await s.edit('60 students', 'successLine')
    await s.revisit()
    await s.discard()
    s.check('S', 40)
    if (when === 'after') await s.drain()
    if (count === 45) s.sync(45)
    expect(s.area('successLine').value).toBe('40 students')
    await s.edit('35 students', 'successLine')
    await s.drain()
    if (count === 45) s.check('S', 35, 1, true, note('S', 45))
    else s.check('S', 35)
    await s.close()
  })
})

describe.each(['before', 'after'])('editing %s the older save ends after seeing 40', when => {
  async function discardQueuedEdit() {
    const s = await editor()
    s.delay('after')
    await s.edit('50 students', 'successLine')
    await s.edit('60 students', 'successLine')
    await s.finishFirst()
    s.check('S', 60, 0, false, note('S', 50))
    s.sync(40)
    await s.revisit()
    await s.discard()
    s.check('S', 40)
    if (when === 'after') await s.drain()
    expect(s.area('successLine').value).toBe('40 students')
    return s
  }

  test.each([35, 50])('save %i in one edit', async typed => {
    const s = await discardQueuedEdit()
    await s.edit(typed + ' students', 'successLine')
    await s.drain()
    s.check('S', typed)
    await s.close()
  })

  test.each([45, 50])('keep the unseen %i and the new input', async synced => {
    const s = await discardQueuedEdit()
    s.sync(synced)
    await s.edit('35 students', 'successLine')
    await s.drain()
    s.check('S', 35, 1, true, note('S', synced))
    await s.close()
  })
})

test('follow a prepared 50 after reopening even when an earlier save also wrote 50', async () => {
  const s = await editor()
  await s.edit('50 students', 'successLine')
  s.check('S', 50)
  await s.edit('40 students', 'successLine')
  s.check('S', 40)
  s.delay('after')
  await s.edit('50 students', 'successLine')
  await s.revisit()
  s.check('S', 50, 0, true, note('S', 40))
  await s.edit('35 students', 'successLine')
  await s.drain()
  s.check('S', 35)
  await s.close()
})

test('an edit made immediately after discard follows an already prepared write', async () => {
  const s = await editor()
  s.delay('after')
  await s.edit('A')
  await s.edit('B')
  await s.revisit()
  await s.discard()
  s.check('S')
  await s.edit('D')
  await s.drain()
  s.check('D')
  await s.revisit()
  s.check('D')
  await s.close()
})

test('returning to the original value while A is being saved writes it back', async () => {
  const s = await editor()
  s.delay('after')
  await s.edit('A')
  await s.edit('S')
  await s.drain()
  await s.revisit()
  s.check('S')
  await s.close()
})

test('typing the same text again after an intervening edit keeps the final value visible', async () => {
  const s = await editor()
  s.delay('before')
  await s.edit('A')
  await s.edit('B')
  await s.edit('A')
  await s.drain()
  s.check('A')
  await s.close()
})

test.each(['redraw', 'typing'])('whitespace cannot accept a hidden revision during %s', async route => {
  const s = await editor()
  s.sync()
  s.delay('before')
  const finishRead = s.pauseRead()
  await s.edit('30 students\n', 'successLine')
  if (route === 'redraw') await s.redraw()
  const area = s.area('successLine')
  const visible = area.value
  if (route === 'typing') {
    area.focus()
    area.value = '35 students'
  }
  await finishRead()
  await s.drain()
  expect(visible.trim()).toBe('30 students')
  if (route === 'typing') {
    area.blur()
    await flush()
  } else {
    await s.edit('35 students', 'successLine')
  }
  s.check('S', 35, 1, true, note('S', 40))
  await s.close()
})

test('a visible reread after an external rename is the new baseline', async () => {
  const s = await editor()
  s.rename()
  s.sync()
  await s.edit('50 students', 'successLine')
  s.check('S', 50, 1, true, note('S', 40))
  await s.edit('30 students', 'successLine')
  s.check('S', 40, 1)
  await s.edit('35 students', 'successLine')
  s.check('S', 35, 1)
  await s.close()
})

test.each(['reread', 'write'])('another panel cannot accept an unseen %s', async route => {
  const s = await editor()
  if (route === 'reread') s.sync()
  s.delay('before')
  await s.edit('50 students', 'successLine')
  const second = await s.secondPanel()
  expect(second.area.value).toBe('50 students')
  await s.drain()
  await s.edit(route === 'reread' ? '30 students' : '40 students', 'successLine')
  const notices = route === 'reread' ? 1 : 0
  s.check('S', 40, notices)
  second.area.focus()
  await jest.advanceTimersByTimeAsync(300)
  expect(second.area.isConnected).toBe(true)
  expect(second.area.value).toBe('50 students')
  second.area.value = '55 students'
  second.area.blur()
  await flush()
  s.check('S', 40, notices + 1)
  expect(second.area.value).toBe('55 students')
  expect(second.latest()).toBeTruthy()
  await second.close()
  await s.close()
})

describe('two panels during a pending save', () => {
  test.each([[30, 45], [40, 40], [40, 45]])('after discard the editor sees %i and the other panel sees %i', async (shown, synced) => {
    const s = await editor()
    const second = await s.secondPanel()
    second.check(30)
    s.delay('before')
    await s.edit('50 students', 'successLine')
    await s.revisit()
    s.check('S', 50, 0, true, note())
    second.check(30)
    s.sync(shown)
    await s.discard()
    s.check('S', shown)
    second.check(30)

    const input = s.area('successLine')
    input.focus()
    input.value = '35 students'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    s.sync(synced)
    await s.redraw()
    expect(document.activeElement).toBe(input)
    s.check('S', 35, 0, false, note('S', synced))
    second.check(synced)
    input.blur()
    await flush()
    await s.drain()
    if (synced !== shown) {
      s.check('S', 35, 1, true, note('S', synced))
      second.check(synced)
    } else {
      await s.redraw()
      s.check('S', 35)
      second.check(35)
    }
    await second.close()
    await s.close()
  })

  test('discard from the second panel cancels the first edit in both panels', async () => {
    const s = await editor()
    s.delay('before')
    await s.edit('50 students', 'successLine')
    const second = await s.secondPanel()
    second.check(50, true)
    second.latest()!.click()
    await flush()
    second.check(30)
    await s.redraw()
    s.check('S')
    await s.drain()
    await s.redraw()
    s.check('S')
    second.check(30)
    await second.close()
    await s.close()
  })

  test('a reread shown only in the first panel cannot advance the second editor', async () => {
    const s = await editor()
    s.sync(40)
    const finish = s.pauseRead()
    await s.edit('30 students\n', 'successLine')
    const second = await s.secondPanel()
    second.area.focus()
    expect(second.area.value.trim()).toBe('30 students')
    await finish()
    s.check('S', 40)
    expect(second.area.value.trim()).toBe('30 students')
    second.area.value = '35 students'
    second.area.blur()
    await flush()
    s.check('S', 40, 1)
    second.check(35, true)
    await second.close()
    await s.close()
  })

  test('the editor follows its own prepared save across a redraw of both panels', async () => {
    const s = await editor()
    const second = await s.secondPanel()
    s.delay('after')
    await s.edit('50 students', 'successLine')
    await s.redraw()
    s.check('S', 50, 0, true, note())
    second.check(50, true)
    await s.edit('35 students', 'successLine')
    await s.drain()
    await s.redraw()
    s.check('S', 35)
    second.check(35)
    await second.close()
    await s.close()
  })
})
