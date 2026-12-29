/* global document, expect, jest -- Jest supplies these in jsdom. */
const { a, b, month, oldPath, newPath, comment, deletion, setImmediate } = require('./day-state.harness.cjs')
const { isDeepStrictEqual } = require('node:util')
const { sorted } = require('./day-state.imports.cjs')

function listen(h, view, day) {
  view.app = h.plugin.app
  view.containerEl = document.createElement('div')
  view.taskList = view.containerEl.createDiv()
  view.currentDate = new Date(day + 'T12:00:00')
  view.reloadTasksAndRestore = async () => {}
  const scheduled = jest.spyOn(view, 'scheduleExternalStateChangeProcessing')
  view.setupEventListeners()
  return scheduled
}

async function notifyDuringRename({ h, first, second, gate, deliver, prior, updates }) {
  jest.useFakeTimers()
  const scheduled = [listen(h, first, a), listen(h, second, b)]
  const modify = jest.spyOn(h.plugin.app.vault, 'modify')
  const changing = first.dayStateManager.renameTaskPath(oldPath, newPath)
  await gate.at
  const payload = JSON.parse(modify.mock.calls[0][1]).days
  expect(payload[a].deletedInstances).toEqual([{ ...deletion, path: newPath }])
  expect(payload[a].hiddenRoutines.map(item => item.path)).toEqual([newPath])
  const expected = prior ? [comment('second'), comment('incoming')] : [comment('second')]
  expect(sorted(payload[b].comments)).toEqual(sorted(expected))

  // The listener reads the bytes for self-write detection before the debounced import.
  const body = []
  const handles = [first, second].map(view => view.dayStateManager.options.dayStateService)
  // Earlier versions used one service for both views.
  const observers = [...new Set(handles)].map((service, index) => {
    const read = service.readMonthFile.bind(service)
    jest.spyOn(service, 'readMonthFile').mockImplementation(key => {
      const row = { index, key, afterWrites: h.writes.length, readIndex: h.reads.length }
      body.push(row)
      const result = read(key)
      // Keep the original promise. Snapshot the parsed value before later merges mutate it.
      if (updates) void result.then(value => {
        if (value.kind === 'parsed') row.received = sorted(value.month.days[b]?.comments)?.map(item => ({ ...item }))
      })
      return result
    })
    return {
      detect: jest.spyOn(service, 'consumeLocalStateWrite'),
      merge: jest.spyOn(service, 'mergeExternalChange'),
      count: handles.filter(item => item === service).length,
    }
  })
  const imports = []
  const notices = []
  expect(h.writes).toHaveLength(0)
  for (const item of updates ?? [comment('incoming')]) {
    const start = body.length
    for (const schedule of scheduled) schedule.mockClear()
    for (const { detect, merge } of observers) {
      detect.mockClear()
      merge.mockClear()
    }
    const detectionRead = h.reads.length
    // For prior, notify about the existing input without writing it again.
    if (prior) h.vault.vaultEvents.emit('modify', modify.mock.calls[0][0])
    const incoming = prior ? h.read() : deliver(item)
    await setImmediate()
    for (const schedule of scheduled) expect(schedule).toHaveBeenCalledTimes(1)
    const selfWrite = []
    for (const { detect, merge, count } of observers) {
      expect(detect).toHaveBeenCalledTimes(count)
      for (const [, bytes] of detect.mock.calls) expect(JSON.parse(bytes).days).toEqual(incoming)
      selfWrite.push(...detect.mock.results.map(result => result.value))
      expect(merge).not.toHaveBeenCalled()
    }
    expect(selfWrite).toEqual([false, false])
    // Start both debounce callbacks in the same turn. Yielding between them lets
    // an unqueued peer write and reschedule the second callback before it starts.
    jest.advanceTimersByTime(500)
    const batch = observers.flatMap(({ merge, count }) => {
      expect(merge.mock.calls).toEqual(Array.from({ length: count }, () => [month]))
      return merge.mock.results.map(result => result.value)
    })
    await setImmediate()
    imports.push(...batch)
    const completed = body.slice(start).filter(row => row.key === month &&
      isDeepStrictEqual(row.received, sorted(incoming[b].comments))).map(row => row.index)
    notices.push({ incoming, detectionRead, selfWrite, started: batch.length, completed })
  }
  // On an unqueued service the peer can finish a separate write before release.
  const writesAtRelease = h.writes.length
  gate.resume()
  await Promise.all([changing, ...imports])
  await setImmediate()
  const initialReads = body.length
  await handles[0].mergeExternalChange(month)
  expect(h.writes.slice(writesAtRelease)).toContainEqual(payload)
  const trace = { payload, initialReads, body, writesAtRelease }
  if (!updates) {
    const { incoming, detectionRead, selfWrite, started } = notices[0]
    return { ...trace, incoming, detectionRead, selfWrite, started }
  }
  const reached = notices.every(notice => observers.every(({ count }, index) =>
    notice.completed.filter(id => id === index).length >= count))
  return { ...trace, notices, reached }
}

module.exports = { notifyDuringRename }
