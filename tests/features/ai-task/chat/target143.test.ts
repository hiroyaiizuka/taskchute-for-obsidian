import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { memorySessionFs } from '../sessions/memorySessionFs'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { Device } from '../aiRunTurnsHarness'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { fakeConversation } from './fakeAcpClient'

const sid = '11111111-1111-4111-8111-000000000001'
const host = 'claude'
const path = '/home/u/.claude/projects/-vault/' + sid + '.jsonl'
beforeEach(()=>{jest.useFakeTimers()})
afterEach(()=>{jest.clearAllTimers();jest.restoreAllMocks();jest.useRealTimers()})
const tick=()=>jest.advanceTimersByTimeAsync(500)
// The endpoint is local and synthetic. Prompt, inbox and correlated response are distinct.
function endpoint() {
  const prompts: { id: number; session: string; text: string }[] = []
  const inbox: number[] = []
  let write: (chunk: string) => void = () => undefined
  const input = (msg: object) => write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  const handle: SpawnedProcessHandle = {
    onStdout(cb) { write = cb }, onStderr() {}, onExit() {}, kill() {},
    writeStdin(line) {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize') input({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } })
      else if (method === 'session/new') input({ id, result: { sessionId: sid } })
      else if (method === 'session/load' || method === 'session/resume') {
        for(const role of ['user','agent'])input({method:'session/update',params:{sessionId:sid,
          update:{sessionUpdate:role+'_message_chunk',content:{type:'text',text:'REPLAY'}}}})
        input({ id, result: {} })
      }
      else if (method === 'session/prompt') {
        prompts.push({ id, session: params.sessionId, text: params.prompt[0].text })
      }
      else if (method !== 'session/cancel') throw Error(method)
    },
  }
  const receive = () => {
    const p = prompts[prompts.length - 1]
    expect(p.session).toBe(sid)
    expect(inbox).not.toContain(p.id)
    inbox.push(p.id)
    input({ id: p.id, result: { stopReason: 'end_turn' } })
  }
  return { prompts, inbox, handle, receive, input }
}

async function stopped(leave: boolean | 'copied' = false, project?: string) {
  const device = new Device()
  device.mode = 'chat'
  const { manager, deps } = device.openWindow()
  const storage = device.storage()
  Object.assign(deps.app, storage)
  const threads = deps.chatThreads = new ChatThreadStore(storage)
  const memory = memorySessionFs('/home/u', {}, ['/vault','/tmp/quiet'])
  const history = deps.sessionHistory = new AgentSessionHistory(memory.fs, new Map([[host, claudeSessions]]), new SessionArchiveStore({}))
  let stamp = 1
  function write(cwd: string, file = path) {
    memory.remove(file)
    memory.append(file, JSON.stringify({ type: 'user', uuid: 'a', parentUuid: null, cwd,
      message: { role: 'user', content: 'History' } }) + '\n', ++stamp)
  }
  write('/vault')
  let peer = endpoint()
  deps.chat!.createConversation = options => fakeConversation({...options, createClient: undefined,
    gateway:{ spawnProcess: () => peer.handle }}).chat
  const {id} = await manager.startAgentSession({host, project, name: '', cwd: '/vault', prompt: ''})
  await tick()
  const chat = manager.getConversation(id)!
  for (const text of ['History', 'Original', 'Other']) {
    chat.send({text, attachments: []})
    await tick()
  }
  // An earlier version made a copy of a chat of no task when Obsidian was closed.
  if (leave === 'copied') expect(manager.prepareChatClose(manager['ownerOf'](manager['runs'].get(id)!), undefined, 'closed')).toBe('saved')
  if (leave) manager.prepareForRendererReload()
  else manager.stopRun(id)
  await tick()
  const item = manager.chatRecovery(id)!
  const row = item?.rows.find(r => r.text === 'Original') as (typeof item)['rows'][number]
  if (leave !== true) expect(row).toBeDefined()
  const resume = async (cwd = '/vault') => {
    peer = endpoint()
    const record = await manager.resumeAgentSession({host, name: '', sessionId: sid, cwd})
    await tick()
    const tab = {id, kind: 'chat', host, sessionId: sid, runId: record.id, record,
      conversation: manager.getConversation(record.id)!, origin: threads.find(host, sid)}
    const surface = manager.registerDraftSurface({}, () => tab)!
    expect(surface.select(tab, record)).toBeDefined()
    return {peer, surface, choose: () => manager.prepareChatRecoveryResend(id, item.revision, row.id, row.attempt)}
  }
  return {id, manager, deps, item, write, memory, history, storage, device, resume}
}

test('a changed first folder cannot receive the queued text even with the same session id', async () => {
  const x = await stopped()
  x.write('/tmp/quiet')
  const { peer, choose } = await x.resume('/tmp/quiet')
  await choose()?.send?.()
  await tick()
  expect(peer.prompts).toHaveLength(0)
  expect(x.manager.chatRecovery(x.id)).toEqual(x.item)
  expect(await x.manager.checkRecoveryTarget(x.item)).toBeUndefined()
})

test('the original run leaves the run store on stop and the new manager cannot invent its folder', async () => {
  const x = await stopped()
  expect(x.manager.getRun(x.id)).toBeUndefined()
  expect(new AiRunSessionStateStore(x.storage).load().some(s => s.record.id === x.id)).toBe(false)
  x.manager.prepareForRendererReload()
  const next = x.device.openWindow()
  next.deps.chatThreads = new ChatThreadStore(x.storage)
  next.deps.sessionHistory = x.history
  expect(next.manager.chatRecovery(x.id)).toEqual(x.item)
  expect(await next.manager.checkRecoveryTarget(x.item)).toBeUndefined()
})

test('only the first trusted folder and original file may be used without losing a prepared selection', async () => {
  const x = await stopped()
  x.memory.append(path, JSON.stringify({ type: 'user', cwd: '/tmp/quiet', message: { role: 'user', content: 'Later' } }) + '\n', 7)
  expect(await x.manager.checkRecoveryTarget(x.item)).toMatchObject({host, path, id: sid, cwd: '/vault'})
  const { peer, choose } = await x.resume()
  const choice = choose()!
  expect(await x.manager.checkRecoveryTarget(x.item)).toBeDefined()
  await choice.send!()
  await tick()
  expect(peer.prompts.map(p => p.text)).toEqual(['Original'])
  peer.receive()
  await tick()
  expect(peer.inbox).toHaveLength(1)
  expect(await x.manager.checkRecoveryTarget(x.item)).toBeUndefined()
  const next = x.manager.chatRecovery(x.id)!
  expect(next.rows.map(r => r.text)).toContain('Other')
  expect(next.rows.map(r => r.text)).not.toContain('Original')
  x.memory.remove(path)
  x.write('/vault', path.replace('-vault','-other'))
  expect(await x.manager.checkRecoveryTarget(next)).toBeUndefined()
})

test('history or selection changing after display cannot authorize a reservation', async () => {
  for (const changed of ['folder', 'pane']) {
    const x = await stopped()
    expect(await x.manager.checkRecoveryTarget(x.item)).toBeDefined()
    const { peer, choose, surface } = await x.resume()
    const choice = choose()!
    if (changed === 'folder') x.write('/tmp/quiet')
    else jest.spyOn(x.history, 'canResume').mockImplementationOnce(async () => { surface.release(); return true })
    await choice.send!()
    await tick()
    expect(peer.prompts).toHaveLength(0)
    expect(x.manager.chatRecovery(x.id)).toEqual(x.item)
  }
})

test('renderer reload keeps the actual interrupted run and its project bound to the original folder', async () => {
  for (const project of [undefined, 'P.md']) {
    const plain = await stopped(true, project)
    const own = new AiTaskManager({...plain.deps, chatThreads: new ChatThreadStore(plain.storage),
      sessionState: new AiRunSessionStateStore(plain.storage)})
    expect(own.getRun(plain.id)).toMatchObject({id: plain.id, status: 'interrupted', cwd: '/vault', sessionId: sid})
    // Its AI had not said a word: all of it is in the copy of that chat.
    expect(own.chatRecoveries()).toMatchObject([{ owner: { runId: plain.id, sessionId: sid, ...(project ? { project } : {}) }, place: { folder: '/vault', cwd: '/vault' },
      rows: [{ text: 'History', evidence: 'unknown' }, { text: 'Original' }, { text: 'Other' }] }])
    own.dispose()
    const x = await stopped('copied', project)
    const next = new AiTaskManager({...x.deps, chatThreads: new ChatThreadStore(x.storage),
      sessionState: new AiRunSessionStateStore(x.storage)})
    expect(next.getRun(x.id)).toMatchObject({id: x.id, status: 'interrupted', cwd: '/vault', sessionId: sid})
    expect(next.chatRecovery(x.id)).toEqual(x.item)
    expect(await next.checkRecoveryTarget(x.item)).toMatchObject({path, cwd: '/vault'})
    x.write('/tmp/quiet')
    expect(await next.checkRecoveryTarget(x.item)).toBeUndefined()
    expect(next.chatRecovery(x.id)).toEqual(x.item)
    next.dispose()
  }
})

test('a failed history lookup after the reservation cannot send and leaves only the selected row unverified', async () => {
  const x = await stopped()
  const { peer, choose } = await x.resume()
  jest.spyOn(x.history, 'canResume').mockResolvedValueOnce(true).mockRejectedValueOnce(Error('missing'))
  await choose()!.send!()
  await tick()
  expect(peer.prompts).toHaveLength(0)
  const saved = x.manager.chatRecovery(x.id)!
  expect(saved.revision).toBe(x.item.revision + 1)
  expect(saved.rows).toEqual(x.item.rows.map(r => r.text === 'Original'
    ? {...r, attempt: r.attempt + 1, evidence: 'unknown', intent: 'unverified'} : r))
})
