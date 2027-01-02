import { getLanguage, Notice } from 'obsidian'
import { initializeLocaleManager } from '@/i18n'
import { TaskChuteView } from '@/features/core/views/TaskChuteView'
import { RecipeDocumentCodec } from '@/features/recipe/services/RecipeDocumentCodec'
import type { MonthlyDayStateFile } from '@/types'
import { flush } from '@tests/features/ai-task/aiRunTurnsHarness'
import { Obsidian, TASKS } from '@tests/features/ai-task/renamedNoteHarness'

const original = TASKS + '/Work.md'
const renamed = TASKS + '/Renamed.md'
const month = 'TaskChute/Log/2026-12-state.json'
const recipe = 'TaskChute/Recipes/R.md'
const [a, b, c] = ['step-3t3a', 'step-3t3b', 'step-3t3c']

afterEach(() => {
  document.body.empty()
  jest.restoreAllMocks()
  initializeLocaleManager()
  jest.useRealTimers()
})

async function open(app: Obsidian, mode: string, renderOnLoad = false) {
  app.plugin.settings.recipeFeatureEnabled = true
  const view = await app.openView()
  Object.assign(view, {
    registerDomEvent: (node: HTMLElement, type: string, cb: EventListener) => node.addEventListener(type, cb),
  })
  view.taskList = document.body.createDiv()
  if (renderOnLoad) {
    view.renderTaskList = TaskChuteView.prototype.renderTaskList.bind(view)
  }
  const reload = async () => {
    await view.reloadTasksAndRestore()
    await flush()
    if (!renderOnLoad) view.taskListRenderer.render()
    await flush()
  }
  await reload()
  const row = (copy = false, path?: string) => view.taskInstances.find(i =>
    !!i.isDuplicate === copy && (!path || i.task.path === path))!
  const item = (copy = false, path?: string) => Array.from(view.taskList.querySelectorAll<HTMLElement>('.task-item'))
    .find(el => el.dataset.instanceId === row(copy, path).instanceId)!
  const files = () => Object.fromEntries([...app.vault.files].map(([path, entry]) => [path, entry.text]))
  const raw = () => app.vault.files.get(month)!.text
  const progress = () => (JSON.parse(raw()) as MonthlyDayStateFile).days[app.today].recipeProgress!
  const pop = async (copy = false, path?: string) => {
    const icon = item(copy, path).querySelector<HTMLElement>('.recipe-task-badge')!
    expect(icon.isConnected).toBe(true)
    icon.click()
    await flush()
  }
  const inputs = (root: ParentNode = document) =>
    Array.from(root.querySelectorAll<HTMLInputElement>('.recipe-run-step input'))
  const checked = (root: ParentNode = document) =>
    inputs(root).filter(input => input.checked).map(input => input.parentElement!.textContent)
  const trace = (stage: string) => {
    if (!process.env.RECIPE_TRACE) return
    const panel = document.querySelector('.recipe-run-popover')
    const notice = jest.mocked(Notice).mock.calls.map(call => call[0])
    process.stdout.write('TRACE ' + JSON.stringify({
      mode, stage, notice, text: panel?.textContent, checked: checked(),
      disabled: inputs().map(input => input.disabled), files: files(),
    }) + '\n')
    jest.mocked(Notice).mockClear()
  }
  const close = () => view['recipeRunPopover'].close()
  const show = async (stage: string, click?: string, copy = false, path?: string) => {
    await pop(copy, path)
    trace(stage)
    const before = checked()
    if (click) {
      expect(inputs()).toHaveLength(3)
      const input = inputs().find(el => el.parentElement!.textContent === click)!
      expect(input.isConnected && !input.disabled).toBe(true)
      app.wait(1)
      input.click()
      await flush()
      trace(stage + '-clicked')
    }
    close()
    return before
  }
  return { view, reload, pop, show, progress, raw, row, item, files, inputs, checked, trace, close }
}

async function restore(files: Record<string, string>, mode: string) {
  const app = new Obsidian()
  app.wait(20)
  for (const [path, text] of Object.entries(files)) app.vault.put(path, text)
  expect(Object.fromEntries([...app.vault.files].map(([path, entry]) => [path, entry.text]))).toEqual(files)
  return { app, ...await open(app, mode) }
}

async function checkHeld(ui: Awaited<ReturnType<typeof open>>, stage: string, path?: string) {
  const before = ui.raw()
  await ui.pop(false, path)
  ui.trace(stage)
  const records = Array.from(document.querySelectorAll('.recipe-run-record'))
  expect(records.map(record => ui.checked(record))).toEqual([['a'], ['b']])
  expect(records[0].textContent).toContain('Task record')
  expect(records[1].textContent).toContain('Row record')
  expect(document.querySelector('.recipe-run-hold')?.textContent).toContain('two')
  expect(ui.inputs()).toHaveLength(6)
  for (const input of ui.inputs()) {
    expect(input.disabled).toBe(true)
    input.click()
  }
  expect(document.querySelector('.recipe-step-drag-handle')).toBeNull()
  await flush()
  ui.trace(stage + '-attempt')
  ui.close()
  expect(ui.raw()).toBe(before)
}

test('split checks are shown separately and survive another row, a day comment and a fresh vault', async () => {
  const ui = await restore(seed, 'upgrade')
  expect(ui.row().state).toBe('running')
  expect(ui.raw()).toBe(seed[month])
  const saved = ui.progress()
  const idKey = 'task:tc-A::' + recipe
  const oldKey = ui.row().instanceId + '::' + recipe
  const copyKey = ui.row(true).instanceId + '::' + recipe
  await checkHeld(ui, 'both')
  expect(await ui.show('copy', 'b', true)).toEqual(['c'])
  await ui.reload()
  expect(await ui.show('copy-after', undefined, true)).toEqual(['b', 'c'])
  ui.app.plugin.settings.dayCommentsEnabled = true
  const area = document.body.createDiv()
  ui.view['mountComments'](area, area)
  area.querySelector<HTMLButtonElement>('.taskchute-day-comments-button')!.click()
  await flush()
  ui.view['commentsController']!.renderDay()
  const textarea = area.querySelector<HTMLTextAreaElement>('.taskchute-comment-input')!
  textarea.value = 'day note'
  textarea.dispatchEvent(new Event('input'))
  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await flush()
  await ui.reload()
  await checkHeld(ui, 'after-comment')
  const snapshot = ui.files()
  ui.app.closeViews()
  document.body.empty()
  const fresh = await restore(snapshot, 'restart')
  await checkHeld(fresh, 'both-again')
  expect(fresh.view.dayStateManager.getComments().map(comment => comment.text)).toContain('day note')
  expect(fresh.progress()[idKey]).toEqual(saved[idKey])
  expect(fresh.progress()[oldKey]).toEqual(saved[oldKey])
  expect(fresh.progress()[copyKey].checkedStepIds).toEqual([c, b])
  expect(await fresh.show('copy-again', undefined, true)).toEqual(['b', 'c'])
  fresh.app.closeViews()
})

test.each(['reset', 'rename back'])('split checks stay separate after %s on the same note', async action => {
  const ui = await restore(seed, action)
  const file = ui.row().task.file
  const saved = ui.progress()
  await checkHeld(ui, 'before')
  if (action === 'reset') await ui.app.reset(renamed)
  else await ui.app.vault.rename(renamed, original)
  await ui.reload()
  expect(ui.row().task.file).toBe(file)
  expect(ui.row().state).toBe(action === 'reset' ? 'idle' : 'running')
  expect(ui.row().task.path).toBe(action === 'reset' ? renamed : original)
  expect(ui.progress()).toEqual(saved)
  await checkHeld(ui, 'after')
  expect(await ui.show('copy', 'b', true)).toEqual(['c'])
  await ui.reload()
  await checkHeld(ui, 'after-copy')
  expect(await ui.show('copy-reread', undefined, true)).toEqual(['b', 'c'])
  ui.app.closeViews()
})

async function beforeRename(mode: string) {
  const app = new Obsidian()
  const file = app.vault.note(original, {
    tags: ['task'], target_date: app.today, recipe, ...(mode === 'late' ? {} : { taskId: 'tc-A' }),
  })
  app.vault.put(recipe, seed[recipe])
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  if (mode === 'late') {
    const manager = app.plugin.app.fileManager
    const write = manager.processFrontMatter.bind(manager)
    jest.spyOn(manager, 'processFrontMatter').mockImplementation(async (target, cb, options) => {
      if (target === file) await gate
      return write(target, cb, options)
    })
  }
  const ui = await open(app, mode)
  const play = ui.item().querySelector<HTMLButtonElement>('button.play-stop-button')!
  expect(play.isConnected && !play.disabled).toBe(true)
  play.click()
  await flush()
  await ui.reload()
  expect(ui.row().state).toBe('running')
  await app.duplicate(original)
  await ui.reload()
  await ui.show('copy-c', 'c', true)
  return { ...ui, app, file, release }
}

async function running(mode: string) {
  const ui = await beforeRename(mode)
  await ui.show('original-a', 'a')
  await ui.app.vault.rename(original, renamed)
  await ui.reload()
  expect(ui.row().task.file).toBe(ui.file)
  return ui
}

test.each(['same note', 'old name reused', 'replacement', 'late'])(
  'an open recipe follows a verified rename after reload: %s', async mode => {
    const ui = await beforeRename(mode)
    const opened = ui.row()
    expect(opened.task.taskId).toBe(mode === 'late' ? undefined : 'tc-A')
    await ui.pop()
    ui.app.wait(1)
    ui.inputs()[0].click()
    await flush()
    expect(ui.checked()).toEqual(['a'])
    const box = ui.inputs()[1]
    await ui.reload()
    await ui.app.vault.rename(original, renamed)
    expect(ui.row(false, renamed).task.file).toBe(ui.file)
    if (mode === 'old name reused') {
      ui.app.vault.note(original, { tags: ['task'], target_date: ui.app.today, recipe, taskId: 'tc-B' })
      await ui.reload()
    }
    if (mode === 'replacement') {
      const text = ui.files()[renamed]
      ui.app.vault.files.delete(renamed)
      expect(ui.app.vault.put(renamed, text)).not.toBe(ui.file)
    }
    expect(box.isConnected && !box.disabled).toBe(true)
    const before = ui.raw()
    ui.trace('before-b')
    ui.app.wait(1)
    box.click()
    await flush()
    ui.trace('after-b')
    ui.close()
    if (mode === 'replacement' || mode === 'late') {
      expect(ui.raw()).toBe(before)
      ui.release()
      await flush()
    } else {
      await ui.reload()
      expect(await ui.show('reread', undefined, false, renamed)).toEqual(['a', 'b'])
      expect(ui.progress()['task:tc-A::' + recipe].checkedStepIds).toEqual([a, b])
      expect(await ui.show('copy-reread', undefined, true)).toEqual(['c'])
      if (mode === 'old name reused') expect(await ui.show('other', undefined, false, original)).toEqual([])
      expect(Object.keys(ui.progress())).toHaveLength(2)
    }
    ui.app.closeViews()
  },
)

test.each(['id', 'late'])('a tracked rename keeps checks together, ID timing %s', async mode => {
  const ui = await running(mode)
  const [timer] = ui.app.timers()
  expect(timer.taskPath).toBe(renamed)
  if (mode === 'late') expect(ui.row().task.taskId).toBeUndefined()
  expect(await ui.show('renamed', 'b')).toEqual(['a'])
  await ui.reload()
  expect(await ui.show('before-id')).toEqual(['a', 'b'])
  ui.release()
  await flush()
  await ui.reload()
  expect(ui.row().task.file).toBe(ui.file)
  expect(ui.row().task.taskId).toEqual(expect.any(String))
  const key = 'task:' + String(ui.row().task.taskId) + '::' + recipe
  expect(ui.progress()[key].checkedStepIds).toEqual([a, b])
  expect(await ui.show('after-id', 'a')).toEqual(['a', 'b'])
  await ui.reload()
  expect(await ui.show('reread')).toEqual(['b'])
  expect(await ui.show('copy', undefined, true)).toEqual(['c'])
  expect(ui.progress()[key].checkedStepIds).toEqual([b])
  expect(Object.keys(ui.progress())).toHaveLength(2)
  expect(ui.app.timers()[0].instanceId).toBe(timer.instanceId)
  const snapshot = ui.files()
  ui.app.closeViews()
  document.body.empty()
  const fresh = await restore(snapshot, mode + '-unverified')
  await fresh.pop()
  fresh.trace('unverified')
  expect(fresh.checked()).toEqual(['b'])
  expect(fresh.inputs()[2].disabled).toBe(false)
  fresh.inputs()[2].click()
  await flush()
  fresh.close()
  await fresh.reload()
  expect(await fresh.show('restored-edit')).toEqual(['b', 'c'])
  expect(fresh.progress()[key].checkedStepIds).toEqual([b, c])
  fresh.app.closeViews()
})

test('a done row renamed while running stays summarized and editable after restart', async () => {
  const ui = await beforeRename('done-restart')
  const key = 'task:tc-A::' + recipe
  await ui.app.vault.rename(original, renamed)
  await ui.reload()
  expect(ui.row().task.file).toBe(ui.file)
  expect(await ui.show('renamed-check-b', 'b')).toEqual([])
  const stop = ui.item().querySelector<HTMLButtonElement>('button.play-stop-button')!
  expect(stop.isConnected && !stop.disabled).toBe(true)
  stop.click()
  await flush()
  await ui.reload()
  expect(ui.row().state).toBe('done')
  expect(ui.progress()[key].checkedStepIds).toEqual([b])
  const snapshot = ui.files()
  ui.app.closeViews()
  document.body.empty()
  const fresh = await restore(snapshot, 'done-after-restart')
  expect(fresh.row().state).toBe('done')
  expect(await fresh.view['getRecipeProgressSummary'](fresh.row())).toEqual({ total: 3, checked: 1 })
  await fresh.pop()
  fresh.trace('done-reopened')
  expect(document.querySelector('.recipe-run-hold')).toBeNull()
  expect(fresh.checked()).toEqual(['b'])
  expect(fresh.inputs()[2].disabled).toBe(false)
  fresh.inputs()[2].click()
  await flush()
  fresh.close()
  await fresh.reload()
  expect(await fresh.show('done-restored-edit')).toEqual(['b', 'c'])
  expect(fresh.progress()[key].checkedStepIds).toEqual([b, c])
  fresh.app.closeViews()
})

test('a known replacement cannot edit either row or reuse an already open checkbox', async () => {
  const ui = await running('replacement')
  const before = ui.raw()
  await ui.pop()
  const box = ui.inputs()[1]
  ui.app.vault.files.delete(renamed)
  const other = ui.app.vault.note(renamed, { tags: ['task'], target_date: ui.app.today, recipe, taskId: 'tc-A', marker: 'B' })
  expect(other).not.toBe(ui.file)
  box.click()
  await flush()
  ui.trace('stale-click')
  expect(box.checked).toBe(false)
  ui.close()
  await ui.reload()
  for (const copy of [false, true]) {
    expect(ui.row(copy).task.file).toBe(other)
    await ui.pop(copy)
    ui.trace(copy ? 'new-copy' : 'new-base')
    expect(document.querySelector('.recipe-run-hold')).not.toBeNull()
    expect(ui.inputs()).toHaveLength(0)
    ui.close()
  }
  expect(ui.raw()).toBe(before)
  ui.app.closeViews()
})

test('a replacement explains the hold in Japanese and keeps recipe instructions readable', async () => {
  const ui = await running('instructions')
  const codec = new RecipeDocumentCodec()
  ui.app.vault.put(recipe, codec.stringify(undefined, {
    title: 'R', goal: '', steps: codec.parse(seed[recipe]).steps,
    qualityChecks: [{ id: 'quality-review', text: 'Review' }], constraints: ['Keep private'],
  }))
  jest.mocked(getLanguage).mockReturnValueOnce('ja')
  initializeLocaleManager()
  await ui.pop()
  const before = ui.raw()
  const text = ui.files()[renamed]
  ui.app.vault.files.delete(renamed)
  ui.app.vault.put(renamed, text)
  jest.mocked(Notice).mockClear()
  ui.inputs()[1].click()
  await flush()
  const notice = jest.mocked(Notice).mock.calls.at(-1)?.[0]
  ui.trace('old')
  await ui.reload()
  await ui.pop()
  ui.trace('reopened')
  expect(ui.raw()).toBe(before)
  expect((await ui.view['getRecipeProgressSummary'](ui.row()))?.checked).toBe(0)
  expect(notice).toContain('元のノート')
  expect(document.querySelector('.recipe-run-hold')?.textContent).toContain('元のノート')
  expect(ui.inputs()).toHaveLength(0)
  expect(document.querySelector('.recipe-run-steps')?.textContent).toContain('abc')
  expect(document.querySelector('.recipe-run-quality-checks')?.textContent).toContain('Review')
  expect(document.querySelector('.recipe-run-constraints')?.textContent).toContain('Keep private')
  ui.close()
  ui.app.closeViews()
})

async function reuseName(app: Obsidian, ui: Awaited<ReturnType<typeof open>>) {
  const file = app.vault.note(original, { tags: ['task'], target_date: app.today, recipe, taskId: 'tc-B' })
  await ui.reload()
  const row = ui.row(false, original)
  expect(row.task.file).toBe(file)
  expect(row.task.taskId).toBe('tc-B')
  expect(row.instanceId).toBe(original + '_' + app.today + '_base')
  const before = await ui.show('B', 'a', false, original)
  await ui.reload()
  const after = await ui.show('B-reread', undefined, false, original)
  expect(before).toEqual([])
  expect(after).toEqual(['a'])
  expect(ui.progress()['task:tc-B::' + recipe].checkedStepIds).toEqual([a])
}

test('a new ID at the old name after an idle rename can check its own steps', async () => {
  const app = new Obsidian()
  const file = app.vault.note(original, { tags: ['task'], target_date: app.today, recipe, taskId: 'tc-A' })
  app.vault.put(recipe, seed[recipe])
  const ui = await open(app, 'idle')
  expect(ui.item().querySelector('.recipe-task-badge')).not.toBeNull()
  expect(ui.row().task.taskId).toBe('tc-A')
  await app.vault.rename(original, renamed)
  await ui.reload()
  expect(ui.row().task.file).toBe(file)
  ui.trace('renamed-idle')
  await reuseName(app, ui)
  expect(Object.keys(ui.progress())).toEqual(['task:tc-B::' + recipe])
  app.closeViews()
})

test('a new ID at the old name after reset and restart leaves the former row untouched', async () => {
  const ui = await restore(seed, 'reset')
  expect(ui.app.row(renamed).state).toBe('running')
  const old = ui.progress()
  await ui.app.reset(renamed)
  await ui.reload()
  expect(ui.app.timers()).toEqual([])
  expect(ui.progress()).toEqual(old)
  ui.trace('after-reset')
  const snapshot = ui.files()
  ui.app.closeViews()
  document.body.empty()
  const fresh = await restore(snapshot, 'reuse')
  expect(fresh.row().instanceId).toBe(renamed + '_' + fresh.app.today + '_base')
  await reuseName(fresh.app, fresh)
  expect(fresh.progress()).toMatchObject(old)
  const withB = fresh.files()
  fresh.app.closeViews()
  document.body.empty()
  const again = await restore(withB, 'own')
  expect(await again.show('B-clear', 'a', false, original)).toEqual(['a'])
  await again.reload()
  expect(await again.show('B-cleared', undefined, false, original)).toEqual([])
  expect(again.progress()).toMatchObject(old)
  expect(again.progress()['task:tc-B::' + recipe]?.checkedStepIds ?? []).toEqual([])
  again.app.closeViews()
})

test('shared row keeps a running rename editable when another ID uses its old name', async () => {
  const app = new Obsidian()
  const file = app.vault.note(original, { tags: ['task'], target_date: app.today, recipe, taskId: 'tc-A' })
  app.vault.put(recipe, seed[recipe])
  const ui = await open(app, 'running-reuse', true)
  ui.item().querySelector<HTMLButtonElement>('button.play-stop-button')!.click()
  await flush()
  await ui.reload()
  const rowId = ui.row().instanceId
  await ui.show('A', 'a')
  await app.vault.rename(original, renamed)
  await ui.reload()
  expect(await ui.show('A-renamed')).toEqual(['a'])
  app.vault.note(original, { tags: ['task'], target_date: app.today, recipe, taskId: 'tc-B' })
  await ui.reload()
  expect(ui.row(false, renamed)).toMatchObject({ instanceId: rowId, state: 'running' })
  expect(ui.row(false, renamed).task.file).toBe(file)
  expect(await ui.show('B', 'c', false, original)).toEqual([])
  await ui.reload()
  expect(await ui.show('A-after-B', 'b', false, renamed)).toEqual(['a'])
  await ui.reload()
  expect(await ui.show('B-reread', undefined, false, original)).toEqual(['c'])
  expect(await ui.show('A-reread', undefined, false, renamed)).toEqual(['a', 'b'])
  expect(ui.progress()['task:tc-A::' + recipe].checkedStepIds).toEqual([a, b])
  expect(ui.progress()['task:tc-B::' + recipe].checkedStepIds).toEqual([c])
  expect(Object.keys(ui.progress())).toHaveLength(2)
  app.closeViews()
})

test('shared row keeps both legacy records visible on restore alongside another ID', async () => {
  const app = new Obsidian()
  app.wait(20)
  for (const [path, text] of Object.entries(seed)) app.vault.put(path, text)
  app.vault.note(original, { tags: ['task'], target_date: app.today, recipe, taskId: 'tc-B' })
  const ui = await open(app, 'split-reuse', true)
  expect(ui.row(false, renamed).state).toBe('running')
  const old = ui.progress()
  await checkHeld(ui, 'A-restore', renamed)
  expect(await ui.show('B', 'c', false, original)).toEqual([])
  await ui.reload()
  await checkHeld(ui, 'A-after-B', renamed)
  expect(ui.progress()).toMatchObject(old)
  expect(ui.progress()['task:tc-B::' + recipe].checkedStepIds).toEqual([c])
  app.closeViews()
})

test('shared row lets a different ID use its own checks after an idle note disappears', async () => {
  const app = new Obsidian()
  app.vault.note(original, { tags: ['task'], target_date: app.today, recipe, taskId: 'tc-A' })
  app.vault.put(recipe, seed[recipe])
  const ui = await open(app, 'deleted-reuse', true)
  await ui.show('A', 'b')
  const old = ui.progress()
  app.vault.files.delete(original)
  await reuseName(app, ui)
  expect(ui.progress()).toMatchObject(old)
  expect(ui.progress()['task:tc-A::' + recipe].checkedStepIds).toEqual([b])
  app.closeViews()
})

// Synthetic Vault captured from ac4c1e1b, base.log, mode id, stage reread.
const seed: Record<string, string> = {
  "TaskChute/Recipes/R.md": "---\ntitle: R\n---\n- [ ] a\n- [ ] b\n- [ ] c\n",
  "TaskChute/Log/inbox/tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06/2026-12.jsonl": "{\"schemaVersion\":1,\"op\":\"summary\",\"entryId\":\"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06:mxpd62o1:81q3pvw4\",\"deviceId\":\"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06\",\"monthKey\":\"2026-12\",\"dateKey\":\"2026-12-16\",\"recordedAt\":\"2026-12-16T00:00:00.000Z\",\"payload\":{\"summary\":{\"totalTasks\":1}}}\n{\"schemaVersion\":1,\"op\":\"summary\",\"entryId\":\"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06:mxpd62o3:ueuvcdt1\",\"deviceId\":\"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06\",\"monthKey\":\"2026-12\",\"dateKey\":\"2026-12-16\",\"recordedAt\":\"2026-12-16T00:00:00.003Z\",\"payload\":{\"summary\":{\"totalTasks\":2}}}\n",
  "TaskChute/Log/2026-12-tasks.json": "{\n  \"taskExecutions\": {},\n  \"dailySummary\": {\n    \"2026-12-16\": {\n      \"totalTasks\": 2,\n      \"totalTasksRecordedAt\": \"2026-12-16T00:00:00.003Z\",\n      \"totalTasksDeviceId\": \"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06\",\n      \"totalTasksEntryId\": \"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06:mxpd62o3:ueuvcdt1\",\n      \"totalMinutes\": 0,\n      \"completedTasks\": 0,\n      \"procrastinatedTasks\": 2,\n      \"completionRate\": 0\n    }\n  },\n  \"meta\": {\n    \"revision\": 1,\n    \"lastProcessedAt\": \"2026-12-16T00:00:00.004Z\",\n    \"processedCursor\": {\n      \"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06\": 2\n    },\n    \"cursorSnapshotRevision\": {\n      \"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06\": 1\n    },\n    \"lastBackupAt\": \"2026-12-16T00:00:00.004Z\"\n  }\n}",
  "TaskChute/Log/records/2026/record-2026-12-16.md": "---\nrecordsVersion: 1\ndate: \"2026-12-16\"\ncanonicalRevision: 1\ngeneratedAt: \"2026-12-16T00:00:00.006Z\"\nentries: 0\nhash: \"811c9dc5\"\ndailySummary:\n  totalTasks: 2\n  totalTasksRecordedAt: \"2026-12-16T00:00:00.003Z\"\n  totalTasksDeviceId: \"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06\"\n  totalTasksEntryId: \"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06:mxpd62o3:ueuvcdt1\"\n  totalMinutes: 0\n  completedTasks: 0\n  procrastinatedTasks: 2\n  completionRate: 0\nsnapshotMeta:\n  revision: 1\n  lastProcessedAt: \"2026-12-16T00:00:00.004Z\"\n  processedCursor:\n    tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06: 2\n  cursorSnapshotRevision:\n    tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06: 1\n  lastBackupAt: \"2026-12-16T00:00:00.004Z\"\n---\n\n| Start | Stop | Duration | Slot | Title | Device |\n| ----- | ---- | -------- | ---- | ----- | ------ |\n| - | - | - | - | (no entries) | - |\n",
  "TaskChute/Log/running-task.json": "[\n  {\n    \"date\": \"2026-12-16\",\n    \"taskTitle\": \"Renamed\",\n    \"taskPath\": \"TaskChute/Task/Renamed.md\",\n    \"startTime\": \"2026-12-16T00:00:00.002Z\",\n    \"slotKey\": \"8:00-12:00\",\n    \"originalSlotKey\": \"none\",\n    \"instanceId\": \"TaskChute/Task/Work.md_2026-12-16_base\",\n    \"isRoutine\": false,\n    \"taskId\": \"tc-A\"\n  }\n]",
  "TaskChute/Log/2026-12-state.json": "{\n  \"days\": {\n    \"2026-12-16\": {\n      \"hiddenRoutines\": [],\n      \"deletedInstances\": [],\n      \"duplicatedInstances\": [\n        {\n          \"instanceId\": \"TaskChute/Task/Work.md_2026-12-16_1797379200003_6cg478fwp\",\n          \"originalPath\": \"TaskChute/Task/Renamed.md\",\n          \"slotKey\": \"8:00-12:00\",\n          \"originalSlotKey\": \"8:00-12:00\",\n          \"timestamp\": 1797379200003,\n          \"createdMillis\": 1797379200003,\n          \"originalTaskId\": \"tc-A\"\n        }\n      ],\n      \"slotOverrides\": {},\n      \"orders\": {},\n      \"recipeProgress\": {\n        \"TaskChute/Task/Work.md_2026-12-16_1797379200003_6cg478fwp::TaskChute/Recipes/R.md\": {\n          \"recipePath\": \"TaskChute/Recipes/R.md\",\n          \"checkedStepIds\": [\n            \"step-3t3c\"\n          ],\n          \"stepsUpdatedAt\": 1797379260006,\n          \"stepOrder\": [\n            \"step-3t3a\",\n            \"step-3t3b\",\n            \"step-3t3c\"\n          ],\n          \"completedAtByStepId\": {\n            \"step-3t3c\": \"2026-12-16T00:01:00.006Z\"\n          },\n          \"checkedQualityCheckIds\": [],\n          \"qualityCheckOrder\": [],\n          \"completedAtByQualityCheckId\": {},\n          \"updatedAt\": 1797379260006\n        },\n        \"task:tc-A::TaskChute/Recipes/R.md\": {\n          \"recipePath\": \"TaskChute/Recipes/R.md\",\n          \"checkedStepIds\": [\n            \"step-3t3a\"\n          ],\n          \"stepsUpdatedAt\": 1797379320006,\n          \"stepOrder\": [\n            \"step-3t3a\",\n            \"step-3t3b\",\n            \"step-3t3c\"\n          ],\n          \"completedAtByStepId\": {\n            \"step-3t3a\": \"2026-12-16T00:02:00.006Z\"\n          },\n          \"checkedQualityCheckIds\": [],\n          \"qualityCheckOrder\": [],\n          \"completedAtByQualityCheckId\": {},\n          \"updatedAt\": 1797379320006\n        },\n        \"TaskChute/Task/Work.md_2026-12-16_base::TaskChute/Recipes/R.md\": {\n          \"recipePath\": \"TaskChute/Recipes/R.md\",\n          \"checkedStepIds\": [\n            \"step-3t3b\"\n          ],\n          \"stepsUpdatedAt\": 1797379380007,\n          \"stepOrder\": [\n            \"step-3t3a\",\n            \"step-3t3b\",\n            \"step-3t3c\"\n          ],\n          \"completedAtByStepId\": {\n            \"step-3t3b\": \"2026-12-16T00:03:00.007Z\"\n          },\n          \"checkedQualityCheckIds\": [],\n          \"qualityCheckOrder\": [],\n          \"completedAtByQualityCheckId\": {},\n          \"updatedAt\": 1797379380007\n        }\n      }\n    }\n  },\n  \"metadata\": {\n    \"version\": \"1.0\",\n    \"lastUpdated\": \"2026-12-16T00:03:00.007Z\"\n  }\n}",
  "TaskChute/Log/backups/2026-12/2026-12-16T00-00-00-004Z.json": "{\n  \"taskExecutions\": {},\n  \"dailySummary\": {\n    \"2026-12-16\": {\n      \"totalTasks\": 1,\n      \"totalTasksRecordedAt\": \"2026-12-16T00:00:00.000Z\",\n      \"totalTasksDeviceId\": \"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06\",\n      \"totalTasksEntryId\": \"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06:mxpd62o1:81q3pvw4\",\n      \"totalMinutes\": 0,\n      \"completedTasks\": 0,\n      \"procrastinatedTasks\": 1,\n      \"completionRate\": 0\n    }\n  },\n  \"meta\": {\n    \"revision\": 0,\n    \"processedCursor\": {\n      \"tc-dev-ec435774-a4ba-4e76-b28f-fd898ddedb06\": 1\n    }\n  }\n}",
  "TaskChute/Log/backups/2026-12/2026-12-16T00-00-00-004Z.state.json": "{\n  \"days\": {\n    \"2026-12-16\": {\n      \"hiddenRoutines\": [],\n      \"deletedInstances\": [],\n      \"duplicatedInstances\": [\n        {\n          \"instanceId\": \"TaskChute/Task/Work.md_2026-12-16_1797379200003_6cg478fwp\",\n          \"originalPath\": \"TaskChute/Task/Work.md\",\n          \"slotKey\": \"8:00-12:00\",\n          \"originalSlotKey\": \"8:00-12:00\",\n          \"timestamp\": 1797379200003,\n          \"createdMillis\": 1797379200003,\n          \"originalTaskId\": \"tc-A\"\n        }\n      ],\n      \"slotOverrides\": {},\n      \"orders\": {}\n    }\n  },\n  \"metadata\": {\n    \"version\": \"1.0\",\n    \"lastUpdated\": \"2026-12-16T00:00:00.003Z\"\n  }\n}",
  "TaskChute/Task/Renamed.md": "---\ntags: [\"task\"]\ntarget_date: \"2026-12-16\"\nrecipe: \"TaskChute/Recipes/R.md\"\nmarker: \"A\"\ntaskId: \"tc-A\"\n---\n## Prompt\n\nDo the thing\n"
}
