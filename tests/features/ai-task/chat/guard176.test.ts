import { AiTaskManager, type AiTaskManagerDeps } from '@/features/ai-task/services/AiTaskManager'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { AgentSessionHistory } from '@/features/ai-task/sessions/AgentSessionHistory'
import { SessionArchiveStore } from '@/features/ai-task/sessions/SessionArchiveStore'
import { claudeSessions } from '@/features/ai-task/sessions/claudeSessions'
import { memorySessionFs } from '../sessions/memorySessionFs'
import {ChatThreadStore} from '@/features/ai-task/chat/ChatThreadStore'
import type {SpawnedProcessHandle} from '@/features/ai-task/services/NodeProcessGateway'
import {fakeConversation} from './fakeAcpClient'
beforeEach(()=>{jest.useFakeTimers()})
afterEach(()=>{jest.clearAllTimers();jest.restoreAllMocks();jest.useRealTimers()})
const sid = '11111111-1111-4111-8111-000000000001'
const tick=()=>jest.advanceTimersByTimeAsync(500)
const local = 'taskchute-plus.ai-chat-recovery.v1'
// The endpoint is local and synthetic. Prompt, inbox and correlated response are distinct.
function endpoint(blockIssue:boolean) {
  const prompts: { id: number; session: string; text: string }[] = []
  const inbox: number[] = []
  let write: (chunk: string) => void = () => undefined
  const input = (msg: object) => write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  const handle: SpawnedProcessHandle = {
    onStdout(cb) { write = cb }, onStderr() {}, onExit() {}, kill() {},
    writeStdin(line) {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize') input({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } })
      else if (method === 'session/new') { if (!blockIssue) input({ id, result: { sessionId: sid, configOptions: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'auto', options: [{ value: 'auto', name: 'Auto' }] }] } }) }
      else if (method === 'session/resume' || method === 'session/load') {
        expect(params.sessionId).toBe(sid)
        expect(params.cwd==='/vault').toBe(true)
        for(const role of ['user','agent'])input({method:'session/update',params:{sessionId:sid,
          update:{sessionUpdate:role+'_message_chunk',content:{type:'text',text:'REPLAY'}}}})
        input({ id, result: {} })
      }
      else if (method === 'session/prompt') prompts.push({ id, session: params.sessionId, text: params.prompt[0].text })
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
import { Device } from '../aiRunTurnsHarness'
const host = 'claude'
const cwd = '/vault'
async function opening(block = false) {
  const device = new Device()
  device.mode = 'chat'
  const storage = device.storage()
  const { saveLocalStorage, loadLocalStorage } = storage
  let fault = ''
  let unreadable = false
  storage.saveLocalStorage = (key, value) => {
    if (key === local && fault === 'write') throw Error('quota')
    if (key === local + '.before' && fault === 'cleanup') throw Error('quota')
    if (key === local && fault === 'read') unreadable = true
    return saveLocalStorage(key,value)
  }
  storage.loadLocalStorage = key => {
    if (unreadable && key === local) { unreadable = false; throw Error('read') }
    return loadLocalStorage(key)
  }
  const store = new AiRunSessionStateStore(storage)
  const owner = {host,runId:'original',tabId:window.crypto.randomUUID(),surface:'right' as const}
  const rows = ['A','B','C'].map(text=>({text,id:window.crypto.randomUUID(),attempt:1,
    evidence:'notDelivered' as const,intent:'closed' as const,hasImage:false}))
  const draft = 'writing'
  expect(store.saveBeforeFirst({owner,rows,draft,revision:1,unissued:true})).toBe('saved')
  const base = device.openWindow().deps
  Object.assign(base.app.vault,{adapter:{getBasePath:()=>cwd}})
  const memory = memorySessionFs('/home/u', {}, [cwd])
  const open = (delay=false) => {
    const deps:AiTaskManagerDeps = {...base,chat:{...base.chat!},sessionState:new AiRunSessionStateStore(storage),
      sessionHistory:new AgentSessionHistory(memory.fs,new Map([[host,claudeSessions]]),new SessionArchiveStore({}))}
    const threads = deps.chatThreads = new ChatThreadStore(storage)
    const peer = endpoint(delay)
    deps.chat!.createConversation = options => fakeConversation({ ...options,createClient:undefined,
      gateway:{spawnProcess:()=>peer.handle} }).chat
    const m = new AiTaskManager(deps)
    let tab:object|undefined
    const view = {host:{app:deps.app,manager:()=>m,settings:()=>({aiTaskEnabledHosts:[host]})},
      get chatTab(){return tab},get paneTabs(){return [tab]}}
    Object.assign(deps.app,{workspace:{getLeavesOfType:()=>[{view}]}})
    const surface = m.registerDraftSurface(view,()=>tab)!
    return {m,surface,peer,threads,show:(t?:object)=>{tab=t}}
  }
  const x = open(block)
  const item = x.surface.pending({host})![0]
  const selected = x.surface.recover(item)!
  const tab = {kind:'chat',host,id:owner.runId,runId:owner.runId,recovery:selected}
  x.show(tab)
  const choice = x.surface.prepareFirst(selected,tab,selected.rows[0])!
  const sending = choice.send()
  expect(store.readBeforeFirst()?.[0].revision).toBe(2)
  await tick()
  const snapshot = store.readBeforeFirst()![0]
  const stop = () => {
    x.surface.release()
    x.show()
    x.m.stopRun(snapshot.targetRun!)
  }
  const reopen = async () => {
    x.m.prepareForRendererReload()
    memory.append('/home/u/.claude/projects/-vault/'+sid+'.jsonl',JSON.stringify({
      type:'user',uuid:'a',parentUuid:null,cwd,message:{role:'user',content:'REPLAY'}})+'\n',1)
    const z = open()
    const id = snapshot.targetRun!
    const saved = z.m.chatRecovery(id)!
    expect(await z.m.checkRecoveryTarget(saved)).toBeDefined()
    const record = await z.m.resumeAgentSession({host,sessionId:sid,name:'Chosen',cwd})
    await tick()
    const shown = {id:host+':'+sid,kind:'chat',host,sessionId:sid,runId:record.id,record,
      conversation:z.m.getConversation(record.id)!,origin:z.threads.find(host,sid)}
    z.show(shown)
    const select = ()=>z.surface.select(shown,record)
    const prepare = (i:number)=>z.m.prepareChatRecoveryResend(id,saved.revision,saved.rows[i].id,saved.rows[i].attempt)
    return {...z,select,prepare,saved}
  }
  return {...x,stop,rows,draft,store,sending,snapshot,choice,reopen,fail:(s:string)=>{fault=s}}
}

test('stop after handoff moves unknown A and unsent B to the issued owner before a fresh choice', async()=>{
  const x=await opening()
  await x.sending
  const id=x.snapshot.targetRun!
  expect(x.snapshot.revision).toBe(3)
  expect(x.peer.prompts.map(p=>p.text)).toEqual(['A'])
  expect(x.m.getConversation(id)?.deliveries[0]).toMatchObject({id:x.rows[0].id,attempt:2,handed:true,evidence:'unknown'})
  expect(x.store.readClosed()).toEqual([])
  x.stop()
  await tick()
  const saved=x.m.chatRecovery(id)
  expect(saved).toMatchObject({owner:{host,sessionId:sid,runId:id},revision:1,draft:x.draft,
    rows:[{...x.rows[0],attempt:2,evidence:'unknown',intent:'stopped'},...x.rows.slice(1)]})
  expect(x.store.readBeforeFirst()).toEqual([])
  x.peer.receive()
  await x.choice.send()
  await tick()
  expect(x.peer.prompts.length).toBe(1)
  expect(x.m.chatRecovery(id)).toEqual(saved)
  const z=await x.reopen()
  expect(z.prepare(1)).toBeUndefined()
  expect(z.select()).toBeDefined()
  const uncertain=z.prepare(0)!
  expect(uncertain.warning).toBeTruthy()
  expect(uncertain.send).toBeUndefined()
  const stale=z.prepare(1)!
  z.surface.release()
  expect(z.select()).toBeDefined()
  await uncertain.confirmDuplicate!()
  await stale.send!()
  expect(z.peer.prompts).toEqual([])
  const b=z.prepare(1)!
  await b.send!()
  await b.send!()
  await tick()
  expect(z.peer.prompts.map(p=>p.text)).toEqual(['B'])
  z.peer.receive()
  await tick()
  expect(z.m.chatRecovery(id)).toMatchObject({draft:x.draft,rows:[z.saved.rows[0],x.rows[2]]})
})

test('failed transfer keeps the original and never replays a stale selection', async()=>{
  for (const fault of ['write','read','cleanup']) {
    const x=await opening()
    await x.sending
    x.fail(fault)
    x.stop()
    await tick()
    expect(x.store.readBeforeFirst()).toEqual([x.snapshot])
    await x.choice.send()
    expect(x.peer.prompts.length).toBe(1)
    const copy = x.m.chatRecovery(x.snapshot.targetRun!)
    expect(copy).toMatchObject({draft:x.draft,rows:[{...x.rows[0],attempt:2,evidence:'unknown',intent:'stopped'},...x.rows.slice(1)]})
    if (fault === 'write') expect(x.store.readClosed()).toEqual([])
  }
})

test('closing while awaiting issuance or retiring the renderer gives no stop proof',async()=>{
  for (const delay of [true,false]) {
    const x=await opening(delay)
    expect(x.snapshot.revision).toBe(delay?2:3)
    x.surface.release()
    x.m.prepareForRendererReload()
    await x.sending
    await x.choice.send()
    const [a,...rest]=x.snapshot.rows
    if (delay) {
      expect(x.store.readBeforeFirst()).toEqual([{...x.snapshot,revision:3,rows:[{...a,evidence:'notDelivered',intent:'cancelled'},...rest]}])
      expect(x.store.readClosed()).toEqual([])
    } else {
      expect(x.store.readBeforeFirst()).toEqual([x.snapshot])
      expect(x.store.readClosed()).toEqual([])
    }
    expect(x.peer.prompts.length).toBe(delay?0:1)
  }
})
