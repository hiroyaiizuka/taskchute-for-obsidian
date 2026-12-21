
type TestDay = {
  comments?: Array<{ id: string; at: number; text: string; updatedAt: number }>
  duplicatedInstances: Array<{ instanceId: string }>
}
type ViewStore = {
  ensure(key: string): Promise<TestDay>
  persist(key: string): Promise<void>
  mutateSnapshot(key: string, change: (state: TestDay) => void): Promise<TestDay>
}
type StoreView = { dayStateManager: ViewStore }

test("a failed background read protects the previously loaded day", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const today = await todayKey(page)
  const month = today.slice(0, 7)
  const other = otherDayOf(today)
  const synced = syncedFile(today, other)
  const initial = JSON.stringify({ days: { [other]: dayWith("kept comment", "i-a") }, metadata: { version: "1.0" } })
  await writeOutside(page, vaultDir, month, initial)
  await openTaskChute(page)
  await page.evaluate(async (key) => {
    const view = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as unknown as StoreView
    await view.dayStateManager.ensure(key)
  }, today)
  await writeOutside(page, vaultDir, month, halfOf(synced))
  await openBackgroundViewOnce(page, today)
  await writeOutside(page, vaultDir, month, synced)
  const result = await page.evaluate(async (key) => {
    const view = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as unknown as StoreView
    const day = await view.dayStateManager.ensure(key)
    if (day.comments?.length) throw new Error("the visible view merged before the save")
    day.comments = [{ id: "mine", at: 2000, text: "mine", updatedAt: 2000 }]
    try {
      await view.dayStateManager.persist(key)
      return "saved"
    } catch (error) {
      if (error instanceof Error && error.name === "DayStateUnreadableError") return "refused"
      throw error
    }
  }, today)
  const file = statePath(vaultDir, month)
  const written = fs.readFileSync(file, "utf8")
  console.log("reverse read", result, JSON.stringify(readDays(file)?.[today]))
  takeExpectedErrors(obsidian.errors)
  expect({ result, unchanged: written === synced }).toEqual({ result: "refused", unchanged: true })
  await page.waitForTimeout(3000)
  await addDayComment(page, "after merge")
  await expect.poll(() => readDays(file)?.[today]?.comments?.map(c => c.text).sort())
    .toEqual(["after merge", "other device today"])
  expect(readDays(file)?.[today]?.deletedInstances).toMatchObject([{ instanceId: "i-t", deletionType: "temporary" }])
})

test("duplicate cleanup keeps the comment saved in the same turn", async ({ obsidian }) => {
  const { page, vaultDir } = obsidian
  await enableDayComments(page)
  const today = await todayKey(page)
  const month = today.slice(0, 7)
  const day = {
    ...dayWith("kept comment", "i-a"),
    duplicatedInstances: [{ instanceId: "dup", originalPath: "TaskChute/Tasks/b.md", createdMillis: 1000 }],
  }
  await writeOutside(page, vaultDir, month, JSON.stringify({ days: { [today]: day }, metadata: { version: "1.0" } }))
  await openTaskChute(page)
  await page.evaluate(async ([id, key]) => {
    const view = window.app.workspace.getLeavesOfType("taskchute-view")[0].view as unknown as StoreView
    const plugin = window.app.plugins.plugins[id] as {
      viewController: { createBackgroundView(): Promise<{ view: StoreView; close(): void } | null> }
    }
    const session = await plugin.viewController.createBackgroundView()
    if (!session) throw new Error("no background view")
    try {
      const a = view.dayStateManager
      const b = session.view.dayStateManager
      const current = await a.ensure(key)
      await b.ensure(key)
      if (!current.duplicatedInstances.some(d => d.instanceId === "dup")) throw new Error("duplicate missing")
      current.comments = [...(current.comments ?? []), { id: "mine", at: 2000, text: "mine", updatedAt: 2000 }]
      await Promise.all([
        a.persist(key),
        b.mutateSnapshot(key, state => {
          state.duplicatedInstances = state.duplicatedInstances.filter(d => d.instanceId !== "dup")
        }),
      ])
    } finally {
      session.close()
    }
  }, [PLUGIN_ID, today] as const)
  const saved = readDays(statePath(vaultDir, month))?.[today] as TestDay
  console.log("same day after both saves", JSON.stringify(saved))
  expect(saved.duplicatedInstances).toEqual([])
  expect(saved.comments?.map(c => c.text).sort()).toEqual(["kept comment", "mine"])
})
