
const runCacheClear = (barrier: boolean, refresh = false) => test(refresh
  ? "a concurrent reload cannot free the barrier snapshot for a retry"
  : barrier
  ? "a barrier retry after a cache clear keeps the synced day"
  : "a pending save survives a cache clear and a failed background read without overwriting sync", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const today = await todayKey(page)
  const month = today.slice(0, 7)
  const other = otherDayOf(today)
  const synced = syncedFile(today, other)
  const initial = JSON.stringify({ days: { [other]: dayWith("kept comment", "i-a") }, metadata: { version: "1.0" } })
  await writeOutside(page, vaultDir, month, initial)
  await openTaskChute(page)
  const result = await page.evaluate(async ([id, key, filePath, content, flush, reload]) => {
    type View = { dayStateManager: ViewStore & {
      clear(): void
      beginWriteBarrier(): void
      endWriteBarrier(): Promise<void>
    } }
    const visible = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as unknown as View
    const plugin = window.app.plugins.plugins[id] as {
      viewController: { createBackgroundView(): Promise<{ view: View; close(): void } | null> }
    }
    const vault = window.app.vault
    const file = vault.getAbstractFileByPath(filePath)
    if (!file) throw new Error("state file missing")
    const a = visible.dayStateManager
    const day = await a.ensure(key)
    const session = await plugin.viewController.createBackgroundView()
    if (!session) throw new Error("no background view")
    const own = Object.getOwnPropertyDescriptor(vault, "read")
    const read = vault.read.bind(vault)
    let count = 0
    let fail = () => {}
    let resume = () => {}
    const background = new Promise<void>(resolve => { fail = resolve })
    const pending = new Promise<void>(resolve => { resume = resolve })
    try {
      const b = session.view.dayStateManager
      await b.ensure(key)
      vault.read = async target => {
        if (target.path === filePath) {
          const order = ++count
          if (order === 1) {
            await background
            throw new Error("background read failed")
          }
          if (order === 2) await pending
        }
        return read(target)
      }
      b.clear()
      const loading = b.ensure(key)
      if (count !== 1) throw new Error("background view did not start the first read")
      day.comments = [{ id: "mine", at: 2000, text: "mine", updatedAt: 2000 }]
      if (flush) {
        a.beginWriteBarrier()
        await a.persist(key)
      }
      const saving = (flush ? a.endWriteBarrier() : a.persist(key)).then(
        () => "saved", error => flush ? error.message : error.name,
      )
      for (let i = 0; i < 100 && count < 2; i++) await new Promise(resolve => window.setTimeout(resolve, 5))
      if (count !== 2) throw new Error("expected two pending reads")
      a.clear()
      fail()
      await loading
      await vault.modify(file, content)
      const refreshing = reload ? a.ensure(key) : undefined
      resume()
      if (refreshing) await refreshing
      return await saving
    } finally {
      fail()
      resume()
      if (own) Object.defineProperty(vault, "read", own)
      else Reflect.deleteProperty(vault, "read")
      session.close()
    }
  }, [PLUGIN_ID, today, `TaskChute/Logs/${month}-state.json`, synced, barrier, refresh] as const)
  const file = statePath(vaultDir, month)
  const written = fs.readFileSync(file, "utf8")
  console.log(refresh ? "concurrent reload" : barrier ? "barrier retry" : "cache clear", result, JSON.stringify(readDays(file)?.[today]))
  if (barrier) {
    expect({ result, unchanged: written === synced }).toEqual({
      result: `[DayStateStoreService] Failed to flush pending day states: ${today}`, unchanged: true,
    })
    const fallback = obsidian.errors.findIndex(line => line.startsWith("[error] [DayStateStoreService] saveDay fallback failed:"))
    expect(fallback).toBeGreaterThanOrEqual(0)
    obsidian.errors.splice(fallback, 1)
  } else {
    expect({ result, unchanged: written === synced }).toEqual({ result: "DayStateUnreadableError", unchanged: true })
  }
  takeExpectedErrors(obsidian.errors)
})

runCacheClear(false)
