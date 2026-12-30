import {Device} from '../aiRunTurnsHarness'
import {ChatThreadStore} from '@/features/ai-task/chat/ChatThreadStore'
import type {Owner} from '@/features/ai-task/types'
import type {SpawnedProcessHandle} from '@/features/ai-task/services/NodeProcessGateway'
import {fakeConversation} from './fakeAcpClient'
beforeEach(()=>{jest.useFakeTimers()})
afterEach(()=>{jest.clearAllTimers();jest.restoreAllMocks();jest.useRealTimers()})
const tick=()=>jest.advanceTimersByTimeAsync(500)
const local = 'taskchute-plus.ai-chat-recovery.v1'
// The endpoint is local and synthetic. Prompt, inbox and correlated response are distinct.
function endpoint() {
  let steer = -1
  const prompts: { id: number; session: string; text: string }[] = []
  const inbox: number[] = []
  let write: (chunk: string) => void = () => undefined
  const input = (msg: object) => write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  const handle: SpawnedProcessHandle = {
    onStdout(cb) { write = cb }, onStderr() {}, onExit() {}, kill() {},
    writeStdin(line) {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize') input({ id, result: { protocolVersion: 1, _meta:{steering:{supported:true}}, agentCapabilities: { promptCapabilities: { image: true } } } })
      else if (method === 'session/new') return
      else if (method === '_session/steering') steer = id
      else if (method === 'session/resume') {
        for(const role of ['user','agent'])input({method:'session/update',params:{sessionId:'s',
          update:{sessionUpdate:role+'_message_chunk',content:{type:'text',text:'REPLAY'}}}})
        input({ id, result: {} })
      }
      else if (method === 'session/prompt') prompts.push({ id, session: params.sessionId, text: params.prompt[0].text })
      else if (method !== 'session/cancel') throw Error(method)
    },
  }
  const receive = () => {
    const p = prompts[prompts.length - 1]
    expect(p.session).toBe('s')
    expect(inbox).not.toContain(p.id)
    inbox.push(p.id)
    input({ id: p.id, result: { stopReason: 'end_turn' } })
  }
  return { prompts, inbox, handle, receive, input, get steer(){return steer} }
}

async function opened() {
  const device = new Device()
  device.mode = 'chat'
  const disk = device.storage()
  const save = disk.saveLocalStorage
  let full = false
  disk.saveLocalStorage = (k,v) => {
    if (full && k === local) throw Error('quota')
    return save(k,v)
  }
  jest.spyOn(device,'storage').mockReturnValue(disk)
  const {manager,deps} = device.openWindow()
  const threads = deps.chatThreads = new ChatThreadStore(disk)
  const peer = endpoint()
  deps.chat!.createConversation = options => fakeConversation({ ...options, createClient: undefined,
    gateway: { spawnProcess: () => peer.handle } }).chat
  const host = 'claude', sessionId = 's', project = 'P.md'
  const thread = {id:'original', name:'past', host, sessionId, project} as const
  threads.keep(thread)
  const record = await manager.resumeAgentSession({host,sessionId,cwd:'/vault',name:'past'})
  await tick()
  const chat = manager.getConversation(record.id)!
  const tab = {kind:'chat', id:'claude:s', runId:record.id, record, conversation:chat, origin:thread, host,sessionId}
  const surface = manager.registerDraftSurface({},()=>tab)!
  const input:Owner = {runId:record.id,tabId:tab.id,host,project,sessionId,surface:'right'}
  const select = () => expect(surface.select(tab,record)).toBeDefined()
  const close = () => manager.prepareChatClose(input,'DRAFT')
  const send = async () => {
    for (const text of ['same\nline','same\nline']) {
      chat.send({text,attachments:[]})
      await tick()
    }
  }
  return {device,deps,peer,record,thread,chat,manager,tab,input,surface,select,close,send,quota:(on:boolean)=>{full=on}}
}

test('selected reopened conversation closes under its original thread, preserving both attempts and draft',async()=>{
  const x=await opened()
  await x.send()
  expect(x.close()).toBe('saved')
  expect(x.manager.chatRecovery(x.record.id)).toBeUndefined()
  const item=x.manager.chatRecovery(x.thread.id)!
  expect(item.owner).toEqual({...x.input,runId:x.thread.id,tabId:x.thread.id})
  expect(item.rows.map(r=>r.id)).toEqual(x.chat.deliveries.map(d=>d.id))
  expect(item.rows.map(r=>r.evidence)).toEqual(['unknown','queued'])
  expect(item.draft).toBe('DRAFT')
  x.manager.stopRun(x.record.id)
  x.peer.receive()
  await tick()
  x.manager.prepareForRendererReload()
  const y=x.device.openWindow()
  y.deps.chatThreads=new ChatThreadStore(x.device.storage())
  expect(y.manager.chatRecovery(x.thread.id)).toEqual(item)
  expect(x.peer.prompts).toHaveLength(1)
})

test('matching receipt before stop removes just the handed message from the original key',async()=>{
  const x=await opened()
  await x.send()
  x.select()
  expect(x.close()).toBe('saved')
  const second=x.chat.deliveries[1].id
  x.peer.receive()
  await tick()
  expect(x.manager.chatRecovery(x.thread.id)).toMatchObject({revision:2,draft:'DRAFT',rows:[{id:second}]})
  x.manager.stopRun(x.record.id)
})

test.each([
  ['a deleted copy', () => [], undefined, ['DRAFT', 3]],
  ['an earlier draft', () => [], 'OLD', ['OLD\nDRAFT', 3]],
  ['a reserved message', () => [{ id: 'held', text: 'OLD', attempt: 2, intent: 'unverified', evidence: 'unknown', hasImage: false }], undefined, ['DRAFT', 3]],
] as const)('what an earlier close left stays beside what this one leaves: %s', async (what, rows, draft, expected) => {
  const x = await opened()
  const key = x.thread.id
  const owner = { ...x.input, runId: key, tabId: key }
  const earlier = what === 'a deleted copy' ? { runId: key, revision: 2 } : { owner, revision: 2, rows: rows(), draft }
  x.device.stored.set(local, [JSON.parse(JSON.stringify(earlier))])
  expect(x.close()).toBe('saved')
  const copy = x.manager.chatRecovery(key)!
  expect([copy.draft, copy.revision]).toEqual(expected)
  expect(copy.rows).toEqual(rows())
})

test('a wrong owner cannot leave a copy in the name of the chat', async () => {
  const x = await opened()
  for (const change of [{ project: 'other' }, { sessionId: 'other' }, { surface: 'bot' as const }, { taskPath: 'other' }]) {
    expect(x.manager.prepareChatClose({ ...x.input, ...change }, 'DRAFT')).toBe('unavailable')
  }
  // Neither can one whose chat was put down again as another.
  jest.spyOn(x.deps.chatThreads!, 'find').mockReturnValue({ ...x.thread, id: 'replaced' })
  expect(x.close()).toBe('unavailable')
  expect(x.device.stored.has(local)).toBe(false)
})

test('failed local write can retry only the frozen original after stop',async()=>{
  const x=await opened()
  await x.send()
  x.select()
  x.quota(true)
  expect(x.close()).toBe('unsaved')
  x.manager.stopRun(x.record.id)
  await tick()
  x.quota(false)
  expect(x.manager.prepareChatClose({...x.input},'OTHER')).toBe('unavailable')
  expect(x.close()).toBe('saved')
  expect(x.manager.chatRecovery(x.thread.id)?.draft).toBe('DRAFT')
  expect(x.peer.prompts).toHaveLength(1)
})

test('only corresponding promptRequired can preserve a refused steer when the turn stops',async()=>{
  for (const response of ['refused','wrongRequest','taken','notStopped']) {
    const x=await opened()
    await x.send()
    const peer=x.peer
    const pending=x.chat.sendNow(x.chat.queue[0].id)
    await tick()
    expect(peer.steer).toBeGreaterThanOrEqual(0)
    if(response!=='notStopped') x.chat.stopReply()
    peer.input({id:peer.steer+(response==='wrongRequest'?99:0),result:{
      outcome:response==='taken'?'accepted':'promptRequired'}})
    await tick()
    if(response!=='wrongRequest') await pending
    const expected=response==='refused'?'notDelivered':response==='notStopped'?'queued':'unknown'
    expect(x.chat.deliveries[1]).toMatchObject({evidence:expected,handed:true})
    x.select()
    expect(x.close()).toBe('saved')
    x.manager.stopRun(x.record.id)
    await tick()
    x.manager.prepareForRendererReload()
    const y=x.device.openWindow()
    y.deps.chatThreads=new ChatThreadStore(x.device.storage())
    const rows=y.manager.chatRecovery(x.thread.id)!.rows
    expect(rows.map(r=>r.evidence)).toEqual(['unknown',expected])
    expect(rows.map(r=>r.id)).toEqual(x.chat.deliveries.map(r=>r.id))
    expect(peer.prompts).toHaveLength(1)
  }
})

test('stop without an issued session or initial ticket cannot create an ordinary copy',async()=>{
  for(const direct of [false,true]){
    const d=new Device()
    d.mode='chat'
    const w=d.openWindow()
    const peer=endpoint()
    w.deps.chatThreads=new ChatThreadStore(d.storage())
    w.deps.chat!.createConversation = options => fakeConversation({ ...options, createClient: undefined,
      gateway: { spawnProcess: () => peer.handle } }).chat
    const r=await w.manager.startAgentSession({host:'claude',cwd:'/vault',name:'new',prompt:''})
    const chat=w.manager.getConversation(r.id)!
    chat.send({text:'UNISSUED',attachments:[]})
    await tick()
    expect(chat.sessionId).toBeUndefined()
    const input:Owner={runId:r.id,tabId:r.id,host:r.host,surface:'right'}
    if(direct)expect(w.manager.prepareChatClose(input,'DRAFT')).toBe('unavailable')
    w.manager.stopRun(r.id)
    await tick()
    expect(w.manager.chatRecoveries()).toEqual([])
    expect(chat.deliveries.map(row=>row.text)).toEqual(['UNISSUED'])
    expect(peer.prompts).toEqual([])
  }
})
