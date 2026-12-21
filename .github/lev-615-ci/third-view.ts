
const thirdView = (aFirst: boolean) => test(aFirst
  ? "C must merge even after A has merged"
  : "C merges the confirmed comment before saving another day", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const month = "2026-10"
  const second = "2026-10-02"
  const seventh = "2026-10-07"
  const initial = JSON.stringify({ days: { "2026-10-01": dayWith("kept comment", "i-a") }, metadata: { version: "1.0" } })
  await writeOutside(page, vaultDir, month, initial)
  await openTaskChute(page)
  const result = await page.evaluate(async ([id, key, next, path, synced, otherFirst]) => {
    type Files = { mergeExternalChange(month: string): Promise<{ affectedDateKeys: string[] }> }
    type View = {
      dayStateManager: ViewStore & { clear(day?: string): void }
      dayStateFiles?: Files
    }
    type Session = { view: View; close(): void }
    const c = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as unknown as View
    const plugin = window.app.plugins.plugins[id] as {
      dayStateService: Files
      viewController: { createBackgroundView(): Promise<Session | null> }
    }
    const a = await plugin.viewController.createBackgroundView()
    const b = await plugin.viewController.createBackgroundView()
    if (!a || !b) throw new Error("missing background view")
    const vault = window.app.vault
    const file = vault.getAbstractFileByPath(path)
    if (!file) throw new Error("missing state file")
    const own = Object.getOwnPropertyDescriptor(vault, "read")
    const read = vault.read.bind(vault)
    let fail = () => {}
    const held = new Promise<void>(resolve => { fail = resolve })
    const merge = async (view: View) => {
      const files = view.dayStateFiles ?? plugin.dayStateService
      const changes = await files.mergeExternalChange(key.slice(0, 7))
      for (const day of changes.affectedDateKeys) view.dayStateManager.clear(day)
    }
    const save = async (view: View, day: string, text: string) => {
      const state = await view.dayStateManager.ensure(day)
      state.comments = [{ id: text, at: 2000, text, updatedAt: 2000 }]
      return view.dayStateManager.persist(day).then(() => "saved", error => error.name)
    }
    try {
      for (const view of [a.view, b.view, c]) view.dayStateManager.clear()
      let waiting = false
      vault.read = async target => {
        if (!waiting && target.path === path) {
          waiting = true
          await held
          throw new Error("background read failed")
        }
        return read(target)
      }
      const loading = b.view.dayStateManager.ensure(key)
      if (!waiting) throw new Error("B did not start the first read")
      if (await save(a.view, key, "local") !== "saved" || !(await read(file)).includes('"local"')) {
        throw new Error("A did not commit the comment before B failed")
      }
      fail()
      await loading
      await vault.modify(file, synced)
      const first = await save(c, next, "next")
      const unchanged = await read(file) === synced
      const notice = Array.from(document.querySelectorAll(".notice")).some(el => el.textContent?.includes(path))
      let afterA: string | undefined
      if (otherFirst) {
        await merge(a.view)
        afterA = await save(c, next, "next")
      }
      await merge(c)
      c.dayStateManager.clear(next)
      const retry = await save(c, next, "next")
      return { first, unchanged, notice, afterA, retry }
    } finally {
      fail()
      if (own) Object.defineProperty(vault, "read", own)
      else Reflect.deleteProperty(vault, "read")
      b.close()
      a.close()
    }
  }, [PLUGIN_ID, second, seventh, `TaskChute/Logs/${month}-state.json`, syncedFile(second, "2026-10-01"), aFirst] as const)
  const file = statePath(vaultDir, month)
  const disk = () => {
    const days = readDays(file)
    return {
      comments: days?.[second]?.comments?.map(comment => comment.text).sort(),
      deleted: days?.[second]?.deletedInstances?.map(item => item.instanceId),
      seventh: days?.[seventh]?.comments?.map(comment => comment.text),
    }
  }
  console.log("third view", result.first, JSON.stringify(disk()), JSON.stringify(result))
  expect(result.first).toBe("DayStateUnreadableError")
  expect(result.unchanged).toBe(true)
  expect(result.notice).toBe(true)
  if (aFirst) expect(result.afterA).toBe("DayStateUnreadableError")
  expect(result.retry).toBe("saved")
  const expected = { comments: ["local", "other device today"], deleted: ["i-t"], seventh: ["next"] }
  expect(disk()).toEqual(expected)
  for (const day of [second, seventh]) {
    const deleted = await page.evaluate(async key => {
      const view = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as unknown as {
        currentDate: Date
        taskHeaderController: { refreshDateLabel(): void }
        ensureDayStateForCurrentDate(): Promise<SavedDay>
      }
      view.currentDate = new Date(key + "T00:00:00")
      view.taskHeaderController.refreshDateLabel()
      const state = await view.ensureDayStateForCurrentDate()
      return state.deletedInstances?.map(item => item.instanceId)
    }, day)
    if (day === second) expect(deleted).toEqual(["i-t"])
    if (!(await dayWindow(page).isVisible())) await dayButton(page).click()
    const texts = dayWindow(page).locator(".taskchute-comment-text")
    await expect(texts.first()).toBeVisible()
    await expect.poll(async () => (await texts.allTextContents()).sort()).toEqual(day === second ? expected.comments : expected.seventh)
    await page.screenshot({ path: path.join(process.env.OUT!, `${aFirst ? "A" : "C"}-first-${day}.png`) })
    await dayWindow(page).locator(".taskchute-day-comments-window__close").click()
  }
  expect(disk()).toEqual(expected)
  takeExpectedErrors(obsidian.errors)
})

thirdView(false)
