
it('LEV-631 comparison when the second read returns after a cache clear', async () => {
  const { plugin, store, vault } = createPlugin()
  store.set(PATH, fullFile())
  const root: DayStatePersistenceService & { forView?(): DayStatePersistenceService } = new DayStatePersistenceService(plugin)
  const a = root.forView?.() ?? root
  const b = root.forView?.() ?? root
  const calls = holdVault(vault)
  const saves = Promise.all([a.saveDay(october(2), dayWith('A')), b.saveDay(october(5), dayWith('B'))])
  await settle()
  expect(calls.map(call => call.kind)).toEqual(['read', 'read'])
  const secondRead = calls.pop()!
  const firstWrite = await letReadsGoUntilWrite(calls)
  b.clearCache()
  secondRead.go()
  await settle()
  firstWrite.go()
  await letAllGo(calls, 'the earliest call first')
  await saves
  expectOtherDayKept(store)
  console.log('LEV-631 persisted comments after both saves resolved', JSON.stringify(commentsByDay(store)))
  expect(commentsByDay(store)['2026-10-05']).toEqual(['B'])
})
