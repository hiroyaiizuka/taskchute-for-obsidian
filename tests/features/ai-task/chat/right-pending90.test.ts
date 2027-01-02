import { Notice } from 'obsidian'
import type { BeforeFirst } from '@/features/ai-task/types'
import { World } from '../chatTabs/chatTabsWorld'

jest.mock('obsidian', () => jest.requireActual('../chatTabs/fakeObsidian').fakeObsidian(jest.requireActual('obsidian')))
jest.mock('@xterm/xterm', () => ({ Terminal: jest.requireActual('../chatTabs/fakeShells').FakeXterm }))
jest.mock('@xterm/addon-fit', () => ({ FitAddon: jest.requireActual('../chatTabs/fakeShells').FakeFitAddon }))

const key = 'taskchute-plus.ai-chat-recovery.v1.before'
const entry: BeforeFirst = {
  owner: { host: 'claude', surface: 'right', runId: 'pre74', tabId: '00000000-0000-4000-8000-000000000001' },
  revision: 1, unissued: true, draft: 'draft74',
  rows: [{ id: 'msg74', attempt: 1, text: 'words74', hasImage: false, evidence: 'notDelivered', intent: 'closed' }],
}
let w: World
beforeEach(async () => {
  jest.useFakeTimers()
  w = new World()
  const deps = w.manager!['deps']
  Object.assign(w['app'].vault, deps.app.vault)
  Object.assign(deps, { app: w['app'] })
  expect(deps.sessionState?.saveBeforeFirst?.(entry)).toBe('saved')
  w.openPane()
  await w.pass(500)
})
afterEach(() => {
  jest.restoreAllMocks()
  while (w.pane) w.closePane()
  w.manager?.dispose()
  jest.useRealTimers()
})

const matches = () => w.pane!.el.querySelectorAll<HTMLElement>('[data-run="pre74"] .ai-chat__row-self')
function interrupt(scope: number) {
  const view = w.pane!.view
  const disk = w['storage']
  const read = disk.get.bind(disk)
  const pending = jest.spyOn(view['surface']!, 'pending')
  const write = jest.spyOn(disk, 'set')
  const fault = jest.spyOn(disk, 'get').mockImplementation(k => {
    if (k === key && pending.mock.calls.length >= scope) throw Error('test storage unavailable')
    return read(k)
  })
  expect(() => view['list']!.render()).not.toThrow()
  expect(pending).toHaveBeenCalledTimes(scope)
  expect(pending).toHaveLastReturnedWith(undefined)
  expect(matches()).toHaveLength(0)
  expect(write).not.toHaveBeenCalledWith(key, expect.anything())
  expect(read(key)).toEqual([entry])
  fault.mockRestore()
}

test('first scope unreadable revokes confirmation and leaves the original text intact', async () => {
  const start = jest.spyOn(w.manager!, 'startAgentSession')
  expect(matches()).toHaveLength(1)
  matches()[0].click()
  await w.pass(500)
  const pane = w.pane!
  pane.el.querySelector<HTMLButtonElement>('.ai-chat__queued button')!.click()
  await w.pass(500)
  expect(w.confirm?.textContent).toContain('words74')
  interrupt(1)
  expect(pane.el.querySelector('.ai-chat__queued-text')?.textContent).toBe('words74')
  expect(pane.input?.value).toBe('draft74')
  Array.from(w.confirm!.querySelectorAll('button')).find(b => b.textContent === 'Send')!.click()
  await w.pass(500)
  expect(start).not.toHaveBeenCalled()
  expect(w['storage'].get(key)).toEqual([entry])
})

test('later scope unreadable suppresses partial results until the next successful read', () => {
  expect(matches()).toHaveLength(1)
  interrupt(2)
  w.pane!.view['list']!.render()
  expect(matches()).toHaveLength(1)
  expect(w['storage'].get(key)).toEqual([entry])
})

test('unreadable saved conversations warn once and never overwrite existing text', () => {
  const storage = w['storage']
  const read = storage.get.bind(storage)
  const write = jest.spyOn(storage, 'set')
  const fault = jest.spyOn(storage, 'get').mockImplementation(k => {
    if (k === 'taskchute-plus.ai-chat-recovery.v1') throw Error('test disk error')
    return read(k)
  })
  jest.mocked(Notice).mockClear()
  const list = w.pane!.view['list']!
  list.render()
  list.render()
  expect(matches()).toHaveLength(0)
  expect(Notice).toHaveBeenCalledTimes(1)
  expect(Notice).toHaveBeenCalledWith('Could not read saved messages.')
  expect(write).not.toHaveBeenCalledWith(key, expect.anything())
  expect(read(key)).toEqual([entry])
  fault.mockRestore()
  list.render()
  expect(matches()).toHaveLength(1)
})
