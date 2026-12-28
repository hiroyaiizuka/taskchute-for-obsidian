import { TFolder } from 'obsidian'
import { PathService } from '@/services/PathService'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.useRealTimers() })

function pending() {
  const events = new Map<string, (ev: { isTrusted: boolean }) => void>()
  const folder = Object.assign(Object.create(TFolder.prototype), {children:[{}]})
  const save = jest.fn(async () => undefined)
  const plugin = {
    app: { workspace: { layoutReady: true }, vault: {
      getAbstractFileByPath: (path: string) => path === "TaskChute/Review" ? folder : null,
    }},
    settings: {}, saveSettings: save,
    registerDomEvent(target: Window, name: string, handler: (event: { isTrusted: boolean })=>void) {
      expect(target).toBe(window)
      events.set(name, handler)
    },
  }
  const paths = new PathService(plugin as unknown as ConstructorParameters<typeof PathService>[0])
  expect(paths.getReviewDataPath()).toBe("TaskChute/Review")
  expect(plugin.settings).toMatchObject({folderNames:{review:"Review"}})
  const send = (name: string, isTrusted = true) => {
    const fn = events.get(name)
    if (!fn) throw Error("handler missing: " + name)
    fn({isTrusted})
  }
  return {paths,save,send}
}

for (const route of ["direct","timer"]) {
  function held() {
    const {paths,save,send} = pending()
    let release!: () => void
    const direct = new Promise<void>(resolve => {release = resolve}).then(()=>paths.flushRememberedFolderNames())
    const run = async () => {
      if (route === "direct") {release(); await direct}
      else await jest.runOnlyPendingTimersAsync()
    }
    send("beforeunload")
    return {paths,save,send,run}
  }
  for(const key of ["keydown","pointerdown"]) {
    test(route+" deferred then resumed once by "+key, async () => {
      const {save,send,run}=held()
      await run()
      await jest.runOnlyPendingTimersAsync()
      send(key,false)
      await jest.runOnlyPendingTimersAsync()
      expect(save).toHaveBeenCalledTimes(0)
      send(key)
      send(key)
      await jest.runOnlyPendingTimersAsync()
      expect(save).toHaveBeenCalledTimes(1)
    })
    test(route+" forced input before disposal permits a write: "+key,async () => {
      const {save,send,run,paths}=held()
      send(key)
      await run()
      expect(save).toHaveBeenCalledTimes(1)
      paths.dispose()
    })
  }
  test(route+" no input or post-disposal save",async () => {
    const {save,send,run,paths}=held()
    if(route==="timer") await run()
    else await jest.runOnlyPendingTimersAsync()
    expect(save).toHaveBeenCalledTimes(0)
    paths.dispose()
    send("pointerdown")
    send("keydown")
    await run()
    await paths.flushRememberedFolderNames()
    await jest.runOnlyPendingTimersAsync()
    expect(save).toHaveBeenCalledTimes(0)
  })
}
