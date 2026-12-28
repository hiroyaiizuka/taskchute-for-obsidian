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
  let changed!: (target: TFile) => void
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
      changed(file)
    },
  }
  const app = {
    vault,
    metadataCache: { getFileCache: () => ({ frontmatter: {} }), on: (_: string, fn: typeof changed) => { changed = fn } },
    workspace: { onLayoutReady: jest.fn(), on: jest.fn() },
  }
  const host = {
    app, settings: { goalsFolder: 'Goals', goalFeatureEnabled: true, aiTaskEnabled: false },
    aiTaskManager: { onChange: jest.fn() },
    pathManager: { getTaskFolderPath: () => 'Tasks', getProjectFolderPath: () => 'Projects' },
  }
  const root = document.body.createDiv()
  const view = new GoalsView({ app } as never, host as never)
  Object.assign(view, {
    app, containerEl: root, contentEl: root.createDiv(), registerEvent: jest.fn(),
    registerDomEvent: (el: HTMLElement, name: string, listener: EventListener) => el.addEventListener(name, listener),
  })
  await GoalsView.prototype.onOpen.call(view)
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
    sync: () => { body = note('S', 40) },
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

test('an edit made immediately after discard follows an already prepared write', async () => {
  const s = await editor()
  s.delay('after')
  await s.edit('A')
  await s.edit('B')
  await s.revisit()
  await s.discard()
  await s.edit('D')
  await s.drain()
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
