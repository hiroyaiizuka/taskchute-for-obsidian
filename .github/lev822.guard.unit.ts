import { TFolder } from 'obsidian'
import { PathService } from '@/services/PathService'

const cleanups: (() => void)[] = []
beforeEach(() => { jest.useFakeTimers() })
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean()
  jest.useRealTimers()
})

function open() {
  const settings = { defaultReminderMinutes: 37, dayCommentsEnabled: true, projectCommentsEnabled: false } as {
    defaultReminderMinutes: number; folderNames?: { review?: string }
  }
  const save = jest.fn(async () => { /* record call */ })
  const folder = Object.assign(Object.create(TFolder.prototype) as TFolder, { children: [{}] })
  const plugin = {
    app: { workspace: { layoutReady: true }, vault: {
      getAbstractFileByPath: (p: string) => p === 'TaskChute/Review' ? folder : null,
    } },
    settings, saveSettings: save,
    registerDomEvent(target: Window, type: string, listener: EventListener, options: boolean) {
      target.addEventListener(type, listener, options)
      cleanups.push(() => target.removeEventListener(type, listener, options))
    },
  }
  const paths = new PathService(plugin as unknown as ConstructorParameters<typeof PathService>[0])
  cleanups.push(() => paths.dispose())
  expect(paths.getReviewDataPath()).toBe('TaskChute/Review')
  expect(settings.folderNames?.review).toBe('Review')
  expect(save).not.toHaveBeenCalled()
  return { paths, save, settings }
}

test('folder check resuming after beforeunload must not start a write', async () => {
  const { paths, save } = open()
  const pending = Promise.resolve().then(() => paths.flushRememberedFolderNames())
  window.dispatchEvent(new Event('beforeunload'))
  await pending
  expect(save).toHaveBeenCalledTimes(0)
})

test('a pending folder timer during exit must not write', async () => {
  const { save } = open()
  window.dispatchEvent(new Event('beforeunload'))
  await jest.runOnlyPendingTimersAsync()
  expect(save).not.toHaveBeenCalled()
})

test('a save already started can finish', async () => {
  const { paths, save } = open()
  let release!: () => void
  let completed = false
  save.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }).then(() => { completed = true }))
  const running = paths.flushRememberedFolderNames()
  expect(save).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new Event('beforeunload'))
  release()
  await running
  expect(completed).toBe(true)
  expect(save).toHaveBeenCalledTimes(1)
})

test('a returning page can persist the deferred name', async () => {
  const { paths, save } = open()
  const exit = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(exit)
  exit.preventDefault()
  await jest.runOnlyPendingTimersAsync()
  expect(save).not.toHaveBeenCalled()
  window.dispatchEvent(new Event('pageshow'))
  await jest.runOnlyPendingTimersAsync()
  expect(save).toHaveBeenCalledTimes(1)
  expect(paths.canSaveSettingsNow()).toBe(true)
})

test('closing another window leaves the main folder save enabled', async () => {
  const { paths, save } = open()
  const iframe = document.createElement('iframe')
  document.body.append(iframe)
  iframe.contentWindow!.dispatchEvent(new Event('beforeunload'))
  iframe.remove()
  await paths.flushRememberedFolderNames()
  expect(save).toHaveBeenCalledTimes(1)
})

test('manual save remains independent and a fresh instance can rediscover the name', async () => {
  const first = open()
  window.dispatchEvent(new Event('beforeunload'))
  first.settings.defaultReminderMinutes = 42
  await first.save()
  expect(first.save).toHaveBeenCalledTimes(1)
  first.paths.dispose()
  const next = open()
  await next.paths.flushRememberedFolderNames()
  expect(next.save).toHaveBeenCalledTimes(1)
})
