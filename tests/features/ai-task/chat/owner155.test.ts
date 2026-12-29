import { ChatDraftStore } from '@/features/ai-task/chat/ChatDraftStore'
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

async function stopped(close = false, draftOnly = false, attachments?: boolean) {
  const device = new Device()
  device.mode = 'chat'
  const { manager: first, deps } = device.openWindow()
  let manager = first
  const storage = device.storage()
  const app = Object.assign(deps.app, storage)
  let threads = deps.chatThreads = new ChatThreadStore(storage)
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
  const {id} = await manager.startAgentSession({host, name: '', cwd: '/vault', prompt: ''})
  await tick()
  const chat = manager.getConversation(id)!
  for (const text of draftOnly ? ['History'] : ['History', 'Original', 'Other']) {
    chat.send({text, attachments: []})
    await tick()
  }
  if (draftOnly) { peer.receive(); await tick() }
  if (close) expect(manager.prepareChatClose({runId:id, tabId:id, host, sessionId:sid, surface:'right'}, 'half', attachments)).toBe('saved')
  manager.stopRun(id)
  await tick()
  const item = manager.chatRecovery(id)!
  const row = item.rows.find(r => r.text === 'Original')!
  if (!draftOnly) expect(row).toBeDefined()
  manager.prepareForRendererReload()
  const reopen = () => {
    threads = deps.chatThreads = new ChatThreadStore(storage)
    deps.sessionState = new AiRunSessionStateStore(storage)
    manager = new AiTaskManager(deps)
    return manager
  }
  const resume = async (cwd = '/vault') => {
    peer = endpoint()
    const record = await manager.resumeAgentSession({host, name: '', sessionId: sid, cwd})
    await tick()
    const tab = {id, kind: 'chat', host: 'claude' as const, sessionId: sid, runId: record.id, record,
      conversation: manager.getConversation(record.id)!, origin: threads.find(host, sid)}
    const screen = {host:{app:deps.app, manager:()=>manager},chatTab:tab,paneTabs:[tab]}
    const surface = manager.registerDraftSurface(screen, () => tab)!
    expect(surface.select(tab, record)).toBeDefined()
    return {peer, surface, record, tab, choose: () => manager.prepareChatRecoveryResend(id, item.revision, row.id, row.attempt)}
  }
  return {id, app, deps, item, write, memory, history, storage, device, resume, reopen}
}

const local = 'taskchute-plus.258-local47'

test('stop or close then regenerate permits one selected row, preserving the rest and draft', async () => {
  for (const close of [false, true]) {
    const x = await stopped(close)
    const manager = x.reopen()
    expect(manager.getRun(x.id)).toBeUndefined()
    expect(await manager.checkRecoveryTarget(x.item)).toMatchObject({path, cwd:'/vault'})
    const { peer, choose } = await x.resume()
    const choice = choose()!
    expect(peer.prompts).toHaveLength(0)
    await Promise.all([choice.send!(), choice.send!()])
    await tick()
    expect(peer.prompts.map(p=>p.text)).toEqual(['Original'])
    peer.receive()
    await tick()
    expect(peer.inbox).toHaveLength(1)
    const next = manager.chatRecovery(x.id)!
    expect(next).toEqual({...x.item,revision:3,rows:x.item.rows.filter(r=>r.text !== 'Original')})
    expect(next.draft).toBe(close ? 'half' : undefined)
    expect(choose()).toBeUndefined()
    expect(await manager.checkRecoveryTarget(next)).toBeDefined()
    manager.dispose()
  }
})

test('missing or contradictory evidence does not authorize a read or handoff and preserves neighbors', async () => {
  for (const place of [undefined, {folder:'/vault'}, {cwd:'/vault'}, {folder:'/other',cwd:'/vault'}, {folder:'/vault',cwd:'/other'}]) {
    const x = await stopped(true)
    const neighbor = {...x.item, owner:{...x.item.owner,runId:'second',tabId:'second',sessionId:'other'}}
    const raw = JSON.parse(JSON.stringify([{...x.item,place},neighbor]))
    x.storage.saveLocalStorage(local,raw)
    const manager = x.reopen()
    const item = manager.chatRecovery(x.id)!
    expect(item.draft).toBe('half')
    expect(await manager.checkRecoveryTarget(item)).toBeUndefined()
    const {peer,choose} = await x.resume()
    await choose()?.send?.()
    expect(peer.prompts).toHaveLength(0)
    expect(new AiRunSessionStateStore(x.storage).readClosed()).toEqual(raw)
    manager.dispose()
  }
})

test('replacement thread or lost history invalidates the selected destination before reservation', async () => {
  for (const replace of [true,false]) {
    const x = await stopped(true)
    const manager = x.reopen()
    expect(await manager.checkRecoveryTarget(x.item)).toBeDefined()
    const {peer,choose} = await x.resume()
    const choice = choose()!
    if (replace) x.deps.chatThreads = new ChatThreadStore(x.storage)
    else x.memory.remove(path)
    await choice.send!()
    expect(await manager.checkRecoveryTarget(x.item)).toBeUndefined()
    expect(peer.prompts).toHaveLength(0)
    expect(manager.chatRecovery(x.id)).toEqual(x.item)
    manager.dispose()
  }
})

test('failed reservation preserves both owners and deletion removes only the matching pair', async () => {
  const x = await stopped(true)
  const neighbor = {...x.item,owner:{...x.item.owner,runId:'second',tabId:'second',sessionId:'other'}}
  x.storage.saveLocalStorage(local,[x.item,neighbor])
  const manager = x.reopen()
  const {peer,choose} = await x.resume()
  const save = x.storage.saveLocalStorage
  x.storage.saveLocalStorage = (key,value) => { if(key === local) throw Error('full'); return save(key,value) }
  await choose()!.send!()
  expect(peer.prompts).toHaveLength(0)
  x.storage.saveLocalStorage = save
  const store = new AiRunSessionStateStore(x.storage)
  expect(store.readClosed()).toEqual([x.item,neighbor])
  expect(store.writeClosed({...x.item,revision:2,place:{folder:'/vault',cwd:'/other'}})).toBe('unavailable')
  manager.dispose()
  const next = x.reopen()
  expect(await next.checkRecoveryTarget(x.item)).toBeDefined()
  expect(next.discardChatRecovery(x.id,1)).toBe(true)
  expect(store.readClosed()).toEqual([{runId:x.id,revision:2},neighbor])
  next.dispose()
})

async function editor(only = true, attachments?: boolean) {
  const x = await stopped(true,only,attachments)
  const manager = x.reopen()
  const {tab,record,surface,peer} = await x.resume()
  const open = (owns = () => true) => surface.openRecoveryDraft(x.item,tab,record,owns)
  return {...x,manager,peer,open,tab,record,surface}
}

test('personal reselection edits the original version with or without rows and hands off once', async () => {
  for (const only of [true,false]) {
    const x = await editor(only,false)
    const grant = (await x.open())!
    expect(grant.read()).toBe('half')
    expect(x.item.draftHadAttachments).toBe(false)
    expect(await grant.save('')).toBe(false)
    expect(await grant.save('half edited')).toBe(true)
    expect(grant.read()).toBe('half edited')
    expect(x.peer.prompts).toHaveLength(0)
    const saved = x.manager.chatRecovery(x.id)!
    expect(saved).toEqual({...x.item,draft:'half edited',revision:2})
    expect(await x.open()).toBeUndefined()
    expect(await Promise.all([grant.send('final'),grant.send('final')])).toEqual([true,false])
    await tick()
    expect(x.peer.prompts.map(p=>p.text)).toEqual(['final'])
    const reserved = x.manager.chatRecovery(x.id)!
    expect(reserved.rows).toHaveLength(saved.rows.length+1)
    expect(reserved.rows.at(-1)).toMatchObject({text:'final',intent:'unverified',evidence:'unknown'})
    expect(reserved.draft).toBeUndefined()
    expect(reserved.draftHadAttachments).toBeUndefined()
    x.peer.receive()
    await tick()
    expect(x.peer.inbox).toHaveLength(1)
    expect(grant.read()).toBeUndefined()
    const after = x.manager.chatRecovery(x.id)
    if (only) expect(after).toBeUndefined()
    else expect(after).toEqual({...saved,draft:undefined,draftHadAttachments:undefined,revision:4})
    x.manager.dispose()
  }
})

test('dropped and unknown attachments need a fresh text-only decision, cancellation never sends', async () => {
  for (const had of [true,undefined]) {
    const x = await editor(true,had)
    expect(x.item.draftHadAttachments).toBe(had)
    const first = (await x.open())!
    expect(await first.send('half')).toBe(false)
    first.cancel()
    expect(await first.send('half',true)).toBe(false)
    expect(x.manager.chatRecovery(x.id)).toEqual(x.item)
    expect(x.peer.prompts).toHaveLength(0)
    expect(x.surface.select(x.tab,x.record)).toBeDefined()
    const second = (await x.open())!
    expect(await second.send('half',true)).toBe(true)
    await tick()
    x.peer.receive()
    await tick()
    expect(x.peer.inbox).toHaveLength(1)
    expect(x.manager.chatRecovery(x.id)).toBeUndefined()
    x.manager.dispose()
  }
})

test('a stale pane, a replaced tab, a newer revision or a failed write never grants a second handoff', async () => {
  for (const reason of ['released','tab','save','revision','history','owns']) {
    const x = await editor(false,false)
    let owns = true
    expect(await x.surface.openRecoveryDraft(x.item,{...x.tab},x.record,()=>true)).toBeUndefined()
    const grant = (await x.open(()=>owns))!
    const before = x.manager.chatRecovery(x.id)!
    if (reason === 'released') x.surface.release()
    if (reason === 'tab') x.surface.select(x.tab,x.record)
    if (reason === 'history') x.write('/tmp/quiet')
    if (reason === 'owns') owns = false
    if (reason === 'save') {
      const save = x.storage.saveLocalStorage
      x.storage.saveLocalStorage = (key,value)=>{ if (key === local) throw Error('full'); return save(key,value) }
    }
    if (reason === 'revision') {
      before.revision++
      before.draft = 'newer'
      expect(new AiRunSessionStateStore(x.storage).writeClosed(before)).toBe('saved')
    }
    if (reason !== 'save' && reason !== 'history') expect(grant.read()).toBeUndefined()
    expect(await grant.save('stale')).toBe(false)
    expect(await grant.send('stale',true)).toBe(false)
    expect(x.peer.prompts).toHaveLength(0)
    expect(x.manager.chatRecovery(x.id)).toEqual(before)
    x.manager.dispose()
  }
})

const draftKey = 'taskchute-plus.ai-chat-drafts.v1'
const slot = (id:string) => JSON.stringify([null,null,null,host,id])

test('a separate ordinary draft stays untouched and bars the recovery editor', async () => {
  const x = await editor(false,false)
  const store = new ChatDraftStore(x.app, undefined, x.manager)
  const normal = store.open(x.tab,x.surface.select(x.tab,x.record))
  if (normal.status !== 'ok') throw Error('no regular editor')
  expect(normal.save('separate').status).toBe('ok')
  const saved = x.storage.loadLocalStorage(draftKey)
  expect(saved).toEqual({[slot(host + ':' + sid)]:'separate'})
  expect(x.surface.select(x.tab,x.record)).toBeDefined()
  expect(await x.open()).toBeUndefined()
  expect(x.storage.loadLocalStorage(draftKey)).toEqual(saved)
  expect(x.manager.chatRecovery(x.id)).toEqual(x.item)
  expect(x.peer.prompts).toHaveLength(0)
  x.manager.dispose()
})

test('a matching run draft or unreadable store blocks, a different chat does not', async () => {
  for (const key of ['source','target','unreadable','other']) {
    const x = await editor(true,false)
    const id = key==='source' ? 'run:'+x.id : key==='target' ? 'run:'+x.record.id : host+':other'
    const other = key === 'unreadable' ? {bad:true} : {[slot(id)]:'other'}
    x.storage.saveLocalStorage(draftKey,other)
    const grant = await x.open()
    if (key==='other') expect(grant?.read()).toBe('half')
    else expect(grant).toBeUndefined()
    expect(x.storage.loadLocalStorage(draftKey)).toEqual(other)
    expect(x.manager.chatRecovery(x.id)).toEqual(x.item)
    expect(x.peer.prompts).toHaveLength(0)
    x.manager.dispose()
  }
})

test('a concurrent draft before save or reservation invalidates even a confirmed selection', async () => {
  for (const action of ['read','save','send']) {
    const x = await editor(false,true)
    const grant = (await x.open())!
    expect(grant.read()).toBe('half')
    const other = {[slot(host + ':' + sid)]:'other'}
    const arrive = () => x.storage.saveLocalStorage(draftKey,other)
    if (action==='read') arrive()
    else jest.spyOn(x.history,'canResume').mockImplementationOnce(async()=>{arrive();return true})
    if (action==='save') expect(await grant.save('changed')).toBe(false)
    if (action==='send') expect(await grant.send('changed',true)).toBe(false)
    expect(grant.read()).toBeUndefined()
    expect(x.manager.chatRecovery(x.id)).toEqual(x.item)
    expect(x.storage.loadLocalStorage(draftKey)).toEqual(other)
    x.storage.saveLocalStorage(draftKey,null)
    expect(await grant.send('changed',true)).toBe(false)
    expect(x.peer.prompts).toHaveLength(0)
    x.manager.dispose()
  }
})
