import { appendFileSync } from 'node:fs'
import type { Pane } from '../chatTabs/chatTabsWorld'
import { FakeAcpClient } from './fakeAcpClient'

export const words = ['first', 'before', 'after', 'half', 'other']
export const normalize = (text: string) => text.replace('Do the thing', 'first')
export type Delivery = { text: string; session: string }
export type Storage = Map<string, unknown>

export function note(at: string, seen: unknown): void {
  const file = process.env['SEEN_ROWS']
  const row = { version: process.env['VERSION'], test: expect.getState().currentTestName, at, seen }
  if (file) appendFileSync(file, JSON.stringify(row) + '\n')
}

export function saved(storage: Storage) {
  const hits: Record<string, string[]> = {}
  const runs: unknown[] = []
  function visit(path: string, value: unknown): void {
    if (typeof value === 'string') {
      const found = words.filter(word => normalize(value).split(/\W+/).includes(word))
      if (found.length) hits[path] = found
    } else if (value && typeof value === 'object') {
      if ('status' in value && 'events' in value) {
        const { status, sessionId, id } = value as Record<string, unknown>
        runs.push({ path, id, status, sessionId: sessionId ?? null })
      }
      for (const [key, part] of Object.entries(value)) visit(path + '.' + key, part)
    }
  }
  storage.forEach((value, key) => visit(key, value))
  return { hits, runs }
}

export function read(pane: Pane) {
  const texts = (selector: string) => Array.from(pane.el.querySelectorAll(selector), el => normalize(el.textContent ?? ''))
  const labels = texts('.ai-chat__queued-label')
  return {
    tab: pane.shown,
    said: texts('.ai-chat__user-text'),
    waits: texts('.ai-chat__queued-text').map((text, i) => ({ text, label: labels[i] })),
    box: pane.input?.value ?? '',
    card: texts('.ai-chat__card button').includes('Continue'),
  }
}

export function observeAgents() {
  const deliveries: Delivery[] = []
  const ids = new Map<FakeAcpClient, string>()
  const working = new Set<FakeAcpClient>()
  const original = FakeAcpClient.prototype
  const { newSession, resumeSession, prompt } = original
  let next = 0
  let stage = ''
  let release: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  let blocked = ''
  jest.spyOn(original, 'newSession').mockImplementation(async function (this: FakeAcpClient) {
    if (stage === 'A') {
      blocked = stage
      await barrier
      if (this.stopped) return new Promise<string>(() => undefined)
    }
    if (stage === 'B') this.configOptions = [{
      id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: 'small',
      options: [{ value: 'small', name: 'Small' }, { value: 'large', name: 'Large' }],
    }]
    await newSession.call(this)
    const id = 'id-' + ++next
    ids.set(this, id)
    return id
  })
  const option = original.setConfigOption
  jest.spyOn(original, 'setConfigOption').mockImplementation(async function (this: FakeAcpClient, key, value) {
    if (stage === 'B') {
      blocked = stage
      await barrier
    }
    await option.call(this, key, value)
  })
  jest.spyOn(original, 'resumeSession').mockImplementation(function (this: FakeAcpClient, id) {
    ids.set(this, id)
    return resumeSession.call(this, id)
  })
  jest.spyOn(original, 'prompt').mockImplementation(function (this: FakeAcpClient, blocks) {
    const session = (this as FakeAcpClient & { session?: { id: string } }).session?.id ?? ids.get(this) ?? '?'
    const text = normalize(blocks[0]?.type === 'text' ? blocks[0].text : '')
    deliveries.push({ text, session })
    working.add(this)
    return prompt.call(this, blocks)
  })
  return {
    deliveries,
    stall(at: string) { stage = at },
    get blocked() { return blocked },
    free() { stage = ''; release() },
    answer() {
      for (const agent of [...working]) {
        working.delete(agent)
        if (agent.stopped) continue
        if ('reply' in agent && typeof agent.reply === 'function') agent.reply()
        else {
          agent.say('Done')
          agent.finish()
        }
      }
    },
    counts() {
      return Object.fromEntries(words.map(word => [word, deliveries.filter(d => d.text.includes(word)).length]))
    },
  }
}
