/* global document, expect, jest, test -- Jest supplies these in jsdom. */
const { a, b, month, oldPath, newPath, comment, deletion, setImmediate } = require('./day-state.harness.cjs')
const { checkImport, sorted } = require('./day-state.imports.cjs')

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

async function notifyDuringRename({ h, first, second, gate, deliver, prior }) {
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
      body.push({ index, key, afterWrites: h.writes.length, readIndex: h.reads.length })
      return read(key)
    })
    return {
      detect: jest.spyOn(service, 'consumeLocalStateWrite'),
      merge: jest.spyOn(service, 'mergeExternalChange'),
      count: handles.filter(item => item === service).length,
    }
  })
  const detectionRead = h.reads.length
  expect(h.writes).toHaveLength(0)
  // For prior, notify about the existing input without writing it again.
  if (prior) h.vault.vaultEvents.emit('modify', modify.mock.calls[0][0])
  const incoming = prior ? h.read() : deliver()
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
  const imports = observers.flatMap(({ merge, count }) => {
    expect(merge.mock.calls).toEqual(Array.from({ length: count }, () => [month]))
    return merge.mock.results.map(result => result.value)
  })
  await setImmediate()
  // On an unqueued service the peer can finish a separate write before release.
  const writesAtRelease = h.writes.length
  gate.resume()
  await Promise.all([changing, ...imports])
  await setImmediate()
  const initialReads = body.length
  await handles[0].mergeExternalChange(month)
  expect(h.writes.slice(writesAtRelease)).toContainEqual(payload)
  return { payload, incoming, detectionRead, selfWrite, started: imports.length, initialReads, body, writesAtRelease }
}

test.each(['renamePrior', 'renameArrival'])('%s', name => checkImport(name, undefined, notifyDuringRename))
