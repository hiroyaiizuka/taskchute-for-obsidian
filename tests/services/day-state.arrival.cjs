/* global document, expect, jest, test -- Jest supplies these in jsdom. */
const { a, b, month, oldPath, newPath, comment, deletion, setImmediate } = require('./day-state.harness.cjs')
const { checkImport } = require('./day-state.imports.cjs')

async function notifyDuringRename({ h, first, second, gate, deliver }) {
  jest.useFakeTimers()
  second.app = h.plugin.app
  second.containerEl = document.createElement('div')
  second.taskList = second.containerEl.createDiv()
  second.currentDate = new Date(b + 'T12:00:00')
  second.reloadTasksAndRestore = async () => {}
  second.setupEventListeners()

  const peer = second.dayStateManager.options.dayStateService
  const modify = jest.spyOn(h.plugin.app.vault, 'modify')
  const changing = first.dayStateManager.renameTaskPath(oldPath, newPath)
  await gate.at
  const payload = JSON.parse(modify.mock.calls[0][1]).days
  expect(payload[a].deletedInstances).toEqual([{ ...deletion, path: newPath }])
  expect(payload[a].hiddenRoutines.map(item => item.path)).toEqual([newPath])
  expect(payload[b].comments).toEqual([comment('second')])

  // The listener reads the bytes for self-write detection before the debounced import.
  const detect = jest.spyOn(peer, 'consumeLocalStateWrite')
  const merge = jest.spyOn(peer, 'mergeExternalChange')
  const read = peer.readMonthFile.bind(peer)
  const body = []
  jest.spyOn(peer, 'readMonthFile').mockImplementation(key => {
    body.push({ key, afterWrites: h.writes.length, readIndex: h.reads.length })
    return read(key)
  })
  const detectionRead = h.reads.length
  expect(h.writes).toHaveLength(0)
  const incoming = deliver()
  await setImmediate()
  expect(JSON.parse(detect.mock.calls[0][1]).days).toEqual(incoming)
  const selfWrite = detect.mock.results[0].value
  expect(selfWrite).toBe(false)
  expect(merge).not.toHaveBeenCalled()
  await jest.advanceTimersByTimeAsync(500)
  expect(merge.mock.calls).toEqual([[month]])
  // On an unqueued service the peer can finish a separate write before release.
  const writesAtRelease = h.writes.length
  gate.resume()
  await Promise.all([changing, merge.mock.results[0].value])
  await setImmediate()
  const initialReads = body.length
  await peer.mergeExternalChange(month)
  expect(h.writes.slice(writesAtRelease)).toContainEqual(payload)
  return { payload, incoming, detectionRead, selfWrite, initialReads, body, writesAtRelease }
}

test('renameArrival', () => checkImport('renameArrival', undefined, notifyDuringRename))
