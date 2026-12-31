import { Notice, type CachedMetadata, type Plugin, type TFile } from 'obsidian'
import type DayStatePersistenceService from '@/services/DayStatePersistenceService'
import type { MonthlyDayStateFile, TaskInstance } from '@/types'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'
import { Obsidian, TASKS } from '@tests/features/ai-task/renamedNoteHarness'

const work = TASKS + '/Work.md'
const renamed = TASKS + '/Y.md'
const month = 'TaskChute/Log/2026-12-state.json'
const recipe = 'TaskChute/Recipes/R.md'
const note = '---\ntags: [task]\ntarget_date: "2026-12-16"\nrecipe: TaskChute/Recipes/R.md\n---\n## Prompt\n'
const plain = { [recipe]: '---\ntitle: R\n---\n- [ ] a\n- [ ] b\n- [ ] c\n', [work]: note }
const apps: Obsidian[] = []

afterEach(() => {
  for (const app of apps.splice(0)) app.closeViews()
  document.body.empty()
  jest.restoreAllMocks()
  jest.clearAllMocks()
  jest.useRealTimers()
})

async function launch(mode: string, files: Record<string, string>) {
  const app = new Obsidian()
  apps.push(app)
  if (files !== plain) app.wait(20)
  app.plugin.settings.recipeFeatureEnabled = true
  for (const [path, text] of Object.entries(files)) app.vault.put(path, text)
  const snapshot = () => Object.fromEntries([...app.vault.files].map(([path, entry]) => [path, entry.text]))
  expect(snapshot()).toEqual(files)

  const deleted: ((file: TFile, cache: CachedMetadata | null) => void)[] = []
  const cache = app.plugin.app.metadataCache
  if (files === plain) {
    cache.on = ((event: string, callback: (typeof deleted)[number]) => {
      if (event === 'deleted') deleted.push(callback)
      return {}
    }) as typeof cache.on
    const { watchNoteIds } = jest.requireActual<{ watchNoteIds(plugin: Plugin): void }>('@/services/observedRename')
    watchNoteIds(Object.assign(app.plugin, { registerEvent: () => undefined }) as unknown as Plugin)
  }
  const remove = () => {
    const file = app.vault.files.get(work)!.file
    const old = cache.getFileCache(file)
    app.vault.files.delete(work)
    for (const listener of deleted) listener(file, old)
  }
  const view = await app.openView()
  const reload = async () => {
    await view.reloadTasksAndRestore()
    await flush()
  }
  const row = (path: string, copy = false) => {
    const file = app.vault.files.get(path)!.file
    const rows = view.taskInstances.filter(r => r.task.file === file && !!r.isDuplicate === copy)
    expect(rows.map(r => r.instanceId)).toHaveLength(1)
    return rows[0]
  }
  const raw = () => app.vault.files.get(month)?.text
  const progress = () => (JSON.parse(raw() ?? '{"days":{}}') as MonthlyDayStateFile)
    .days[app.today]?.recipeProgress ?? {}
  const inputs = () => Array.from(document.querySelectorAll<HTMLInputElement>('.recipe-run-step input'))
  const label = (box: HTMLInputElement) => box.parentElement?.textContent
  const checked = () => inputs().filter(box => box.checked).map(label)
  const trace = (stage: string) => {
    if (!process.env.RECIPE_TRACE) return
    process.stdout.write('TRACE ' + JSON.stringify({
      mode, stage, time: Date.now(), files: snapshot(), checked: checked(),
      text: document.querySelector('.recipe-run-popover')?.textContent,
      disabled: inputs().map(box => box.disabled),
      rows: view.taskInstances.map(r => ({
        path: r.task.path, id: r.task.taskId, row: r.instanceId, state: r.state,
        copy: !!r.isDuplicate, live: r.task.file === app.vault.files.get(r.task.path)?.file,
      })),
      notice: jest.mocked(Notice).mock.calls.map(call => call[0]),
    }) + '\n')
    jest.mocked(Notice).mockClear()
  }
  const show = async (target: TaskInstance, stage: string) => {
    view['showRecipeRunPopover'](target, document.body.createEl('button'))
    await flush()
    trace(stage)
    expect(document.querySelector('.recipe-run-popover')).not.toBeNull()
    return checked()
  }
  const close = () => view['recipeRunPopover'].close()
  const tryStep = async (target: TaskInstance, stage: string, step: string) => {
    const before = await show(target, stage)
    const original = raw()
    const box = inputs().find(input => label(input) === step)
    if (box) {
      expect(box.isConnected).toBe(true)
      app.wait(1)
      box.click()
      await flush()
    } else {
      expect(document.querySelector('.recipe-run-hold')).not.toBeNull()
    }
    trace(stage + '-attempt')
    if (!box || box.disabled) expect(raw()).toBe(original)
    const after = raw()
    close()
    const reopened = await show(target, stage + '-reopen')
    expect(raw()).toBe(after)
    if (!box || box.disabled) expect(reopened).toEqual(before)
    close()
    return reopened
  }
  const start = async (target: TaskInstance) => {
    await view.startInstance(target)
    await flush()
  }
  trace('loaded')
  const restart = async () => {
    app.closeViews()
    document.body.empty()
    return launch(mode + '-fresh', snapshot())
  }
  return { app, view, restart, reload, row, raw, progress, trace, show, close, tryStep, start, remove }
}

const key = (owner: string) => 'task:' + owner + '::' + recipe
const taskKey = (row: TaskInstance) => {
  expect(row.task.taskId).toEqual(expect.any(String))
  return key(String(row.task.taskId))
}

test.each(['before', 'after', 'during', 'failed', 'lost reply'])('9-10 overlap or failed save: %s', async when => {
  const ui = await launch('9-10-' + when, plain)
  const first = ui.row(work).task.file
  expect(await ui.tryStep(ui.row(work), 'A', 'a')).toEqual(['a'])
  const original = ui.progress()[key(work)]
  const manager = ui.view.dayStateManager
  const removed = manager.addComment({ text: 'removed' })!
  manager.deleteComment(removed.id)
  manager.addComment({ text: 'preserved' })
  await manager.persist()
  const savedDay = () => (JSON.parse(ui.raw()!) as MonthlyDayStateFile).days[ui.app.today]
  const comments = savedDay().comments
  expect(comments).toContainEqual(expect.objectContaining({ deletedAt: expect.any(Number) }))
  await ui.start(ui.row(work))
  const vault = ui.app.plugin.app.vault
  const store = ui.view.dayStateManager
  const pathKey = key(work)
  const day = ui.app.today
  const prior = ui.raw()
  const memory = () => store.snapshot(day)?.recipeProgress ?? {}
  const info = (event: string, extra: object = {}) => {
    if (process.env.RECIPE_TRACE) process.stdout.write('EVENT ' + JSON.stringify({when,event,barrier:store.isBarrierActive(),
      memory:memory(),raw:ui.raw(),...extra}) + '\n')
  }
  const input = (step: string) => {
    const box = Array.from(document.querySelectorAll<HTMLInputElement>('.recipe-run-step input')).find(i => i.parentElement?.textContent === step)
    expect(box?.isConnected).toBe(true)
    expect(box?.disabled).toBe(false)
    return box!
  }
  if (when === 'before' || when === 'after') {
    if (when === 'after') await ui.reload()
    expect(await ui.tryStep(ui.row(work), 'running', 'b')).toEqual(['a', 'b'])
    await ui.reload()
  } else if (when === 'during') {
    const logs = ui.view['executionLogService']
    const reconcile = logs.ensureReconciled.bind(logs)
    let releaseList!: () => void
    let releaseRead!: () => void
    const atList = new Promise<void>(resolve => {
      const wait = new Promise<void>(done => { releaseList = done })
      jest.spyOn(logs, 'ensureReconciled').mockImplementationOnce(async () => {
        await reconcile()
        resolve()
        await wait
      })
    })
    const beforeClick = memory()[pathKey]
    const read = vault.read.bind(vault)
    const atRead = new Promise<void>(resolve => {
      const wait = new Promise<void>(done => { releaseRead = done })
      jest.spyOn(vault, 'read').mockImplementation(async file => {
        if (file.path === work && store.isBarrierActive()) {
          resolve()
          await wait
        }
        return read(file)
      })
    })
    let finished = false
    const loading = ui.reload().then(() => { finished = true })
    await atList
    expect(finished).toBe(false)
    expect(await ui.show(ui.row(work), 'opening-during-load')).toEqual(['a'])
    const b = input('b')
    info('reload started, still showing old row',{finished})
    releaseList()
    await atRead
    expect(store.isBarrierActive()).toBe(true)
    expect(finished).toBe(false)
    expect(input('b')).toBe(b)
    info('reading task, before click',{finished,sameReference:beforeClick===memory()[pathKey]})
    ui.app.wait(1)
    b.click()
    await flush()
    expect(b.checked).toBe(true)
    ui.trace('during-click')
    info('clicked b during task read',{finished})
    releaseRead()
    await loading
    ui.trace('load-finished')
    info('reload resolved',{finished})
    ui.close()
  } else {
    const modify = vault.modify.bind(vault)
    const attempts: string[] = []
    const error = new Error('simulated single month write failure')
    let failed = 0
    const spy = jest.spyOn(vault,'modify').mockImplementation(async (file,text,options) => {
      if (file.path === month) {
        const next = JSON.parse(text).days[day].recipeProgress
        const idKey = Object.keys(next).find(k => k.startsWith('task:tc-task-'))
        if (idKey && !next[pathKey]) {
          info('write at ID', { idKey, next, payload: text })
          attempts.push(text)
          if (failed) return modify(file, text, options)
          failed++
          if (when === 'lost reply') await modify(file, text, options)
          throw error
        }
      }
      return modify(file,text,options)
    })
    await ui.reload()
    expect(failed).toBe(1)
    const attempted = (JSON.parse(attempts[0]) as MonthlyDayStateFile).days[day].recipeProgress!
    expect(Object.values(attempted)).toEqual([original])
    expect(ui.raw()).toBe(when === 'failed' ? prior : attempts[0])
    info('returned after failure', { failed })
    if (when === 'failed') {
      await ui.show(ui.row(work), 'held after failure')
      expect(document.querySelector('.recipe-run-hold')).not.toBeNull()
      ui.close()
      expect(ui.raw()).toBe(prior)
    }
    await ui.reload()
    spy.mockRestore()
    expect(attempts).toHaveLength(when === 'lost reply' ? 1 : 2)
    expect(ui.progress()).toEqual(attempted)
    if (when === 'lost reply') expect(ui.raw()).toBe(attempts[0])
    expect(await ui.tryStep(ui.row(work), 'after-failure', 'b')).toEqual(['a','b'])
    info('saved b after failure')
  }
  expect(await ui.show(ui.row(work), 'A-reload')).toEqual(['a', 'b'])
  ui.close()
  const a = taskKey(ui.row(work))
  const old = ui.progress()[a]
  expect(old.completedAtByStepId).toMatchObject(original.completedAtByStepId!)
  ui.remove()
  const file = ui.app.vault.put(work, note)
  expect(file).not.toBe(first)
  await ui.reload()
  ui.trace('replacement')
  const other = ui.row(work)
  expect(other.task.file).toBe(file)
  expect(other.state).toBe('idle')
  expect(other.task.taskId).toBeUndefined()
  const visible = await ui.show(other, 'B-before')
  expect(input('c').checked).toBe(false)
  ui.close()
  info('distinct idle B, before c',{a})
  const added = await ui.tryStep(other, 'B', 'c')
  const pending = ui.progress()[key(work)]
  await ui.start(other)
  await ui.reload()
  const b = taskKey(ui.row(work))
  expect(b).not.toBe(a)
  const started = await ui.show(ui.row(work), 'B-started')
  ui.close()
  const recorded = ui.progress()
  const fresh = await ui.restart()
  expect(taskKey(fresh.row(work))).toBe(b)
  const next = await fresh.tryStep(fresh.row(work), 'next', 'b')
  await fresh.reload()
  const reread = await fresh.show(fresh.row(work), 'next-reload')
  info('A and B after B started',{a,b,visible,added,started,next,reread})
  expect(savedDay().comments).toEqual(comments)
  expect(pending.checkedStepIds).toEqual(['step-3t3c'])
  expect(pending.completedAtByStepId).not.toHaveProperty('step-3t3a')
  expect(visible).toEqual([])
  expect(added).toEqual(['c'])
  expect(started).toEqual(['c'])
  expect(recorded).toEqual({ [a]: old, [b]: pending })
  expect(next.sort()).toEqual(['b', 'c'])
  expect(reread.sort()).toEqual(['b', 'c'])
  expect(fresh.progress()).toEqual({ [a]: old, [b]: expect.objectContaining({
    checkedStepIds: expect.arrayContaining(['step-3t3b', 'step-3t3c']),
    completedAtByStepId: expect.objectContaining(pending.completedAtByStepId!),
  }) })
})


test('9-8 a rename into an occupied path preserves both checks before numbering', async () => {
  const ui = await launch('9-8', plain)
  expect(await ui.tryStep(ui.row(work), 'X', 'a')).toEqual(['a'])
  ui.remove()
  const file = ui.app.vault.put(renamed, note)
  await ui.reload()
  expect(await ui.tryStep(ui.row(renamed), 'Y', 'b')).toEqual(['b'])
  const old = ui.progress()
  expect(Object.keys(old).sort()).toEqual([key(work), key(renamed)])
  await ui.app.vault.rename(renamed, work)
  await ui.reload()
  expect(ui.row(work).task.file).toBe(file)
  ui.trace('rename')
  expect(ui.progress()).toEqual(old)
  await ui.show(ui.row(work), 'held')
  expect(document.querySelector('.recipe-run-hold')).not.toBeNull()
  expect(document.querySelectorAll('.recipe-run-step input:enabled')).toHaveLength(0)
  expect(ui.progress()).toEqual(old)
})

test('the old popover and a reopened row reject a new file with identical ID and contents', async () => {
  const ui = await launch('same ID', plain)
  await ui.start(ui.row(work))
  expect(await ui.tryStep(ui.row(work), 'A', 'a')).toEqual(['a'])
  const file = ui.row(work).task.file
  const raw = ui.raw()
  const text = ui.app.vault.files.get(work)!.text
  await ui.show(ui.row(work), 'before replacement')
  const button = document.querySelectorAll<HTMLInputElement>('.recipe-run-step input')[1]
  ui.remove()
  const replacement = ui.app.vault.put(work, text)
  expect(replacement).not.toBe(file)
  await ui.reload()
  expect(ui.row(work).task.file).toBe(replacement)
  expect(button.isConnected).toBe(true)
  jest.mocked(Notice).mockClear()
  button.click()
  await flush()
  const reason = jest.mocked(Notice).mock.calls.at(-1)?.[0]
  ui.trace('rejected')
  expect(button.checked).toBe(false)
  expect(reason).toContain('original note')
  expect(await ui.show(ui.row(work), 'replacement')).toEqual([])
  expect(document.querySelector('.recipe-run-hold')?.textContent).toContain('original note')
  expect((await ui.view['getRecipeProgressSummary'](ui.row(work)))?.checked).toBe(0)
  expect(ui.raw()).toBe(raw)
  ui.close()
  ui.app.vault.note(renamed, { tags: ['task'], target_date: ui.app.today, taskId: 'tc-B', recipe })
  await ui.reload()
  expect(await ui.tryStep(ui.row(renamed), 'other', 'c')).toEqual(['c'])
  expect(ui.progress()).toMatchObject((JSON.parse(raw!) as MonthlyDayStateFile).days[ui.app.today].recipeProgress!)
})


test('an open checklist cannot follow a change of log folder', async () => {
  const ui = await launch('folder', plain)
  expect(await ui.tryStep(ui.row(work), 'A', 'a')).toEqual(['a'])
  const raw = ui.raw()
  await ui.show(ui.row(work), 'before folder change')
  const box = document.querySelectorAll<HTMLInputElement>('.recipe-run-step input')[1]
  const paths = ui.app.plugin.pathManager
  const previous = paths.peekGroupFolderPath!.bind(paths)
  paths.getLogDataPath = () => 'Other'
  paths.peekGroupFolderPath = kind => kind === 'log' ? 'Other' : previous(kind)
  box.click()
  await flush()
  ui.trace('after folder change')
  expect(ui.app.vault.files.has('Other/2026-12-state.json')).toBe(false)
  expect(ui.raw()).toBe(raw)
  expect(box.checked).toBe(false)
})

function pause() {
  let resume!: () => void
  const wait = new Promise<void>(resolve => { resume = resolve })
  return { wait, resume }
}

async function editing(mode: string) {
  const ui = await launch(mode, plain)
  expect(await ui.tryStep(ui.row(work), 'initial', 'a')).toEqual(['a'])
  if (mode === 'metadata') {
    const service = ui.app.plugin.dayStateService as DayStatePersistenceService
    await service.mergeExternalChange('2026-12')
    ui.view.dayStateManager.clear(ui.app.today)
    await ui.view.dayStateManager.ensure(ui.app.today)
    const data = JSON.parse(ui.raw()!) as MonthlyDayStateFile
    data.metadata.lastUpdated = new Date(Date.now() + 1).toISOString()
    ui.app.vault.put(month, JSON.stringify(data))
    const { affectedDateKeys } = await service.mergeExternalChange('2026-12')
    expect(affectedDateKeys).toEqual([])
  }
  await ui.start(ui.row(work))
  const source = ui.progress()[key(work)]
  expect(source.checkedStepIds).toEqual(['step-3t3a'])
  const vault = ui.app.plugin.app.vault
  const modify = vault.modify.bind(vault)
  const writes: string[] = []
  const gate = pause()
  jest.spyOn(vault, 'modify').mockImplementation(async (file, text, options) => {
    if (file.path === month) {
      writes.push(text)
      if (process.env.RECIPE_TRACE) process.stdout.write('WRITE ' + JSON.stringify({ mode, path: file.path, text }) + '\n')
      if (mode === 'write') await gate.wait
      if (mode === 'lost reply' && writes.length === 1) {
        await modify(file, text, options)
        throw new Error('lost reply')
      }
      if (mode === 'error' && writes.length === 1) throw new Error('month write refused')
    }
    return modify(file, text, options)
  })
  const click = async (label: string) => {
    const box = Array.from(document.querySelectorAll<HTMLInputElement>('.recipe-run-step input'))
      .find(input => input.parentElement?.textContent === label)!
    expect(box?.disabled).toBe(false)
    ui.app.wait(1)
    const at = new Date().toISOString()
    box.click()
    await flush()
    return at
  }
  return { ...ui, vault, writes, gate, click, source }
}

test.each(['write', 'reload'])('late edit keeps both clicks across %s', async mode => {
  const ui = await editing(mode)
  let loading: Promise<void> | undefined
  if (mode === 'reload') {
    const store = ui.view.dayStateManager
    const end = store.endWriteBarrier.bind(store)
    const reading = pause()
    jest.spyOn(store, 'endWriteBarrier').mockImplementationOnce(async () => {
      reading.resume()
      await ui.gate.wait
      await end()
    })
    loading = ui.reload()
    await reading.wait
    expect(ui.view.dayStateManager.isBarrierActive()).toBe(true)
  }
  expect(await ui.show(ui.row(work), 'open')).toEqual(['a'])
  const b = await ui.click('b')
  ui.trace('before-c')
  expect(ui.writes).toHaveLength(mode === 'write' ? 1 : 0)
  let reopened
  if (loading) {
    ui.close()
    reopened = await ui.show(ui.row(work), 'reopened')
  }
  const c = await ui.click('c')
  ui.trace('after-c')
  ui.gate.resume()
  await loading
  await flush()
  ui.close()
  await ui.reload()
  const shown = await ui.show(ui.row(work), 'reread')
  if (loading) expect(reopened).toEqual(['a', 'b'])
  expect(shown).toEqual(['a', 'b', 'c'])
  expect(ui.writes).toHaveLength(loading ? 1 : 2)
  expect(ui.progress()).toEqual({ [taskKey(ui.row(work))]: expect.objectContaining({
    checkedStepIds: ['step-3t3a', 'step-3t3b', 'step-3t3c'],
    completedAtByStepId: { ...ui.source.completedAtByStepId, 'step-3t3b': b, 'step-3t3c': c },
    updatedAt: Date.parse(c),
  }) })
})

test.each(['external', 'error', 'unselected'])('late edit makes an unconfirmed click visible: %s', async mode => {
  const ui = await editing(mode)
  expect(await ui.show(ui.row(work), 'open')).toEqual(['a'])
  if (mode === 'external') {
    const changed = JSON.parse(ui.raw()!) as MonthlyDayStateFile
    changed.days[ui.app.today].recipeProgress![key(work)].checkedStepIds.push('step-3t3c')
    ui.app.vault.put(month, JSON.stringify(changed))
  }
  if (mode === 'unselected') {
    const paths = ui.app.plugin.pathManager
    const previous = paths.peekGroupFolderPath!.bind(paths)
    paths.peekGroupFolderPath = kind => kind === 'log' ? null : previous(kind)
    expect(ui.view.dayStateManager.isFolderHeld()).toBe(true)
  }
  const before = ui.raw()
  jest.mocked(Notice).mockClear()
  await ui.click('b')
  const notices = jest.mocked(Notice).mock.calls.map(call => call[0])
  ui.trace('not confirmed')
  expect(ui.writes).toHaveLength(mode === 'error' ? 1 : 0)
  expect(ui.raw()).toBe(before)
  expect(document.querySelectorAll('.recipe-run-step input:checked')).toHaveLength(0)
  expect(notices).toHaveLength(1)
  expect(notices[0]).toMatch(/sav|folder/i)
  ui.close()
  await ui.show(ui.row(work), 'held')
  expect(document.querySelector('.recipe-run-hold')).not.toBeNull()
  expect(document.querySelectorAll('.recipe-run-step input:enabled')).toHaveLength(0)
})

test.each(['restore', 'assign'])('first check on a renamed timer after %s', async mode => {
  const text = note.replace('---\n##', 'taskId: tc-A\n---\n##')
  let ui = await launch(mode, { ...plain, [work]: mode === 'restore' ? text : text.replace('recipe: ' + recipe + '\n', '') })
  await ui.start(ui.row(work))
  const original = ui.row(work)
  expect(original.task.taskId).toBe('tc-A')
  await ui.app.vault.rename(work, renamed)
  if (mode === 'assign') {
    expect(ui.app.vault.put(renamed, text)).toBe(original.task.file)
  }
  await ui.reload()
  if (mode === 'restore') ui = await ui.restart()
  const row = ui.row(renamed)
  expect(row.instanceId).toBe(original.instanceId)
  expect(row.state).toBe('running')
  expect(row.task.taskId).toBe('tc-A')
  expect(row.task.recipePath).toBe(recipe)
  expect(ui.progress()).toEqual({})
  const shown = await ui.tryStep(row, 'first', 'b')
  expect(shown).toEqual(['b'])
  expect(ui.progress()).toEqual({ [key('tc-A')]: expect.objectContaining({ checkedStepIds: ['step-3t3b'] }) })
})

test('late edit stays on its day when the header advances during reload', async () => {
  const ui = await editing('next day')
  const store = ui.view.dayStateManager
  const day = ui.app.today
  const tomorrow = '2026-12-17'
  const removed = store.addComment({ text: 'removed' })!
  store.deleteComment(removed.id)
  store.addComment({ text: 'kept' })
  store.setRecipeProgress(key('tc-other'), { ...ui.source, checkedStepIds: ['step-3t3c'],
    completedAtByStepId: { 'step-3t3c': new Date().toISOString() } }, day)
  await store.persist()
  await store.ensure(tomorrow, false)
  await store.addCommentAndPersist({ text: 'tomorrow' }, tomorrow)
  await flush()
  const days = () => (JSON.parse(ui.raw()!) as MonthlyDayStateFile).days
  const before = days()
  expect(before[tomorrow].comments).toHaveLength(1)
  expect(before[day].comments).toHaveLength(2)
  expect(before[day].recipeProgress![key('tc-other')]).toBeDefined()
  ui.writes.length = 0
  Object.assign(ui.view, {
    registerDomEvent: (node: HTMLElement, type: string, cb: EventListener) => node.addEventListener(type, cb),
  })
  const header = document.body.createDiv()
  ui.view.taskHeaderController.render(header)
  const reloads = jest.spyOn(ui.view, 'reloadTasksAndRestore')
  const end = store.endWriteBarrier.bind(store)
  const reading = pause()
  jest.spyOn(store, 'endWriteBarrier').mockImplementationOnce(async () => {
    reading.resume()
    await ui.gate.wait
    await end()
  })
  const loading = ui.reload()
  await reading.wait
  const id = taskKey(ui.row(work))
  expect(await ui.show(ui.row(work), 'during reload')).toEqual(['a'])
  const b = await ui.click('b')
  ui.trace('before next day')
  expect(store.isBarrierActive()).toBe(true)
  expect(ui.writes).toHaveLength(0)
  header.querySelectorAll<HTMLButtonElement>('.date-nav-arrow')[1].click()
  await flush()
  expect(ui.view.getCurrentDateString()).toBe(tomorrow)
  expect(reloads).toHaveBeenCalledWith({ runBoundaryCheck: true })
  expect(store.isBarrierActive()).toBe(true)
  ui.gate.resume()
  await loading
  await Promise.all(reloads.mock.results.map(result => result.value))
  await flush()
  ui.close()
  ui.trace('on tomorrow')
  expect(ui.view.getCurrentDateString()).toBe(tomorrow)
  ui.app.closeViews()
  expect(days()[tomorrow]).toEqual(before[tomorrow])
  expect(days()[day].comments).toEqual(before[day].comments)
  expect(ui.progress()).toEqual({
    [key('tc-other')]: before[day].recipeProgress![key('tc-other')],
    [id]: expect.objectContaining({
      checkedStepIds: ['step-3t3a', 'step-3t3b'],
      completedAtByStepId: { ...ui.source.completedAtByStepId, 'step-3t3b': b },
      updatedAt: Date.parse(b),
    }),
  })
  expect(ui.writes).toHaveLength(1)
})

test.each(['error', 'lost reply', 'write', 'metadata'])('late check and a later comment after %s', async mode => {
  const ui = await editing(mode)
  const service = ui.app.plugin.dayStateService as DayStatePersistenceService
  const date = service.getDateFromKey(ui.app.today)
  const initial = ui.progress()
  expect(await ui.show(ui.row(work), 'open')).toEqual(['a'])
  jest.mocked(Notice).mockClear()
  await ui.click('b')
  if (mode === 'write') {
    expect(ui.writes).toHaveLength(1)
    service.clearCacheForDate(ui.app.today)
    expect((await service.loadDay(date)).recipeProgress).toEqual(initial)
    ui.gate.resume()
    await flush()
  }
  const after = ui.progress()
  const cached = (await service.loadDay(date)).recipeProgress
  const notices = jest.mocked(Notice).mock.calls.length
  const store = ui.view.dayStateManager
  await store.addCommentAndPersist({ text: 'later' }, '2026-12-15')
  const later = (JSON.parse(ui.raw()!) as MonthlyDayStateFile).days['2026-12-15']
  expect(later.comments?.map(c => c.text)).toEqual(['later'])
  const id = ui.app.plugin.app.metadataCache.getFileCache(ui.row(work).task.file!)?.frontmatter?.taskId as string
  expect(id).toEqual(expect.any(String))
  const expected = mode === 'error' ? initial : {
    [key(id)]: expect.objectContaining({ checkedStepIds: ['step-3t3a', 'step-3t3b'] }),
  }
  expect({ after, cached, later: ui.progress(), notices }).toEqual({
    after: expected, cached: expected, later: expected, notices: mode === 'error' ? 1 : 0,
  })
})
