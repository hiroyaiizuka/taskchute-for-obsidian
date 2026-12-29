import { ChatDraftStore } from '@/features/ai-task/chat/ChatDraftStore'
import { AiTaskManager } from '@/features/ai-task/services/AiTaskManager'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import { Device, STATE_KEY } from '../aiRunTurnsHarness'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { fakeConversation } from './fakeAcpClient'

beforeEach(()=>{jest.useFakeTimers()})
afterEach(()=>{jest.clearAllTimers();jest.restoreAllMocks();jest.useRealTimers()})
const tick=()=>jest.advanceTimersByTimeAsync(500)
const local = 'taskchute-plus.258-local47'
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
      else if (method === 'session/new') input({ id, result: { sessionId: 's' } })
      else if (method === 'session/resume') {
        for(const role of ['user','agent'])input({method:'session/update',params:{sessionId:'s',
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
    expect(p.session).toBe('s')
    expect(inbox).not.toContain(p.id)
    inbox.push(p.id)
    input({ id: p.id, result: { stopReason: 'end_turn' } })
  }
  return { prompts, inbox, handle, receive, input }
}


const draftKey = 'taskchute-plus.ai-chat-drafts.v1'
const slot = (id: string) => JSON.stringify([null, null, null, 'claude', id])

async function savedDraft(collision?: 'run' | 'thread') {
  const device = new Device()
  device.mode = 'chat'
  const disk = device.storage()
  const {manager, deps} = device.openWindow()
  const app = Object.assign(deps.app,disk)
  const threads = deps.chatThreads = new ChatThreadStore(disk)
  const old = endpoint(), peer = endpoint()
  let current = old
  deps.chat!.createConversation = options => fakeConversation({...options, createClient:undefined,
    gateway:{spawnProcess:()=>current.handle}}).chat
  const host = 'claude', sessionId = 's', cwd = '/vault'
  const {id} = await manager.startAgentSession({host,cwd,name:'',prompt:''})
  await tick()
  const chat = manager.getConversation(id)!
  for (const text of ['first','waits','more']) {
    chat.send({text,attachments:[]})
    await tick()
  }
  expect(manager.prepareChatClose({runId:id,tabId:id,surface:'right',host,sessionId},'earlier','stopped')).toBe('saved')
  manager.stopRun(id)
  await tick()
  current = peer
  const record = await manager.resumeAgentSession({host,sessionId,cwd,name:'Original'})
  const target = manager.getConversation(record.id)!
  target.takeQueue(chat)
  target.send({text:'two',attachments:[]})
  await tick()
  peer.receive()
  await tick()
  const tab = {id,kind:'chat',runId:record.id,record,host,sessionId,origin:threads.find(host,sessionId),conversation:target} as const
  const surface = manager.registerDraftSurface({},()=>tab)!
  const open = () => new ChatDraftStore(app,undefined,manager).open(tab,surface.select(tab,record))
  if (collision) {
    const prior = { [slot(collision === 'run' ? 'run:' + record.id : 'claude:s')]: 'prior' }
    device.stored.set(draftKey, prior)
    expect(open().status).toBe('invalid')
    expect(device.stored.get(draftKey)).toEqual(prior)
    device.stored.delete(draftKey)
  }
  const edit = open()
  if(edit.status!=='ok') throw Error('no live editor')
  expect(edit.save('half')).toMatchObject({status:'ok'})
  expect(device.stored.get(draftKey)).toEqual({[slot('run:' + record.id)]: 'half'})
  const waits=target.deliveries.find(r=>r.text==='waits')!
  await manager.prepareTransferredResend(target,waits,()=>true)!.send!()
  await tick()
  peer.receive()
  await tick()
  const copy=manager.chatRecovery(id)!
  expect(copy.draft).toBe('earlier')
  expect(copy.rows.map(r=>r.text)).toEqual(['first','more'])
  expect(peer.prompts.map(p=>p.text)).toEqual(['two','waits'])
  manager.prepareForRendererReload()
  function reopen(selected = record.id) {
    const chatThreads = new ChatThreadStore(disk)
    const sessionState = new AiRunSessionStateStore(disk)
    const m = new AiTaskManager({...deps,chatThreads,sessionState})
    const run = m.getRun(selected)!
    const conversation = m.getConversation(run.id)!
    const active = {kind:'chat',id:run.id,runId:run.id,host,sessionId,record:run,conversation,origin:chatThreads.find(host,sessionId)!} as const
    const view = {host:{app,manager:()=>m}, chatTab:active,paneTabs:[active]}
    Object.assign(app,{workspace:{getLeavesOfType:()=>[{view}]}})
    const registration = m.registerDraftSurface(view,()=>view.chatTab)!
    const store = new ChatDraftStore(app,undefined,m)
    const select = () => registration.select(active,run)
    expect(run.status).toBe('interrupted')
    expect(m.isResumedChat(run.id)).toBe(false)
    return {m,active,run,registration,view,select,store,sessionState,app}
  }
  return {reopen,copy,id,device,peer,old,record}
}

test('selecting the restored continuation opens only its thread draft with no new delivery',async()=>{
  const x=await savedDraft()
  const a=x.reopen()
  expect(a.store.open(a.active).status).toBe('invalid')
  const grant=a.select()
  expect(grant).toBeDefined()
  const edit=a.store.open(a.active,grant)
  if(edit.status!=='ok') throw Error('no restored editor')
  expect(edit.text).toBe('half')
  expect(a.m.prepareChatRecoveryResend(x.id,x.copy.revision,x.copy.rows[1].id,1)).toBeUndefined()
  expect(edit.save('half edited')).toMatchObject({status:'ok'})
  a.m.prepareForRendererReload()
  expect(edit.clear().status).toBe('conflict')
  const b=x.reopen()
  expect(b.store.open(b.active,b.select())).toMatchObject({status:'ok',text:'half edited'})
  expect(b.m.chatRecovery(x.id)).toEqual(x.copy)
  expect(x.peer.inbox).toHaveLength(2)
  expect(x.old.prompts).toHaveLength(1)
  b.m.prepareForRendererReload()
})

test('a copy, another pane or a different stored owner cannot read the continuation draft',async()=>{
  for (const why of ['copied tab','record','same name','thread','host','session','ambiguous','removed','vault','other screen']) {
    const x=await savedDraft()
    const a=x.reopen()
    const state=x.device.stored.get(STATE_KEY) as {runs:{record:typeof a.run}[]}
    const saved=state.runs.find(s=>s.record.id===a.run.id)!
    const {active,view}=a
    if(why==='copied tab') view.chatTab={...active}
    if(why==='record') Object.assign(active,{record:{...a.run}})
    if(why==='same name') saved.record.id='different'
    if(why==='thread') Object.assign(active,{origin:{...active.origin}})
    if(why==='host') saved.record.host='codex'
    if(why==='session') saved.record.sessionId='elsewhere'
    if(why==='ambiguous') state.runs.push({...saved,record:{...saved.record,id:'another continuation'}})
    if(why==='removed') x.device.stored.delete(local)
    if(why==='vault') Object.assign(a.app.vault,{adapter:{getBasePath:()=>'/other'}})
    if(why==='other screen') Object.assign(a.app,{workspace:{getLeavesOfType:()=>[{view:{...view}}]}})
    const grant=a.registration.select(view.chatTab,a.run)
    expect({why,grant}).toEqual({why,grant:undefined})
    expect(a.store.open(view.chatTab,grant).status).toBe('invalid')
    expect(x.peer.prompts).toHaveLength(2)
    a.m.prepareForRendererReload()
  }
})

test('after a change of screen, copy revision or edit version the old editor can neither write nor clear',async()=>{
  for (const why of ['released','screen','revision','edit']) {
    const x=await savedDraft()
    const a=x.reopen()
    const grant=a.select()!
    const edit=a.store.open(a.active,grant)
    if(edit.status!=='ok') throw Error('no restored editor')
    expect(a.store.open(a.active,grant).status).toBe('invalid')
    if(why==='released') a.registration.release()
    if(why==='screen') a.view.paneTabs=[]
    if(why==='revision') expect(a.sessionState.writeClosed({...x.copy,revision:x.copy.revision+1})).toBe('saved')
    if(why==='edit') {
      const fresh=a.store.open(a.active,a.select())
      if(fresh.status!=='ok') throw Error('no new editor')
      expect(fresh.save('newer').status).toBe('ok')
    }
    expect(edit.save('old').status).toBe('conflict')
    expect(edit.clear().status).toBe('conflict')
    expect(Object.values(x.device.stored.get('taskchute-plus.ai-chat-drafts.v1') as object)).toEqual([why==='edit'?'newer':'half'])
    expect(a.m.chatRecovery(x.id)?.rows).toEqual(x.copy.rows)
    expect(x.peer.prompts).toHaveLength(2)
    a.m.prepareForRendererReload()
  }
})

test('only the writer can reopen even when the replacement preserves its session initialization',async()=>{
  for (const why of ['different run','missing','old thread','both','between','during edit']) {
    const x=await savedDraft()
    const entries=x.device.stored.get(draftKey) as Record<string,string>
    const writer=slot('run:' + x.record.id)
    const thread=slot('claude:s')
    let selected=x.record.id
    if (why==='different run') {
      const state=x.device.stored.get(STATE_KEY) as {runs:{record:typeof x.record}[]}
      const replaced=state.runs.find(s=>s.record.id===selected)!
      expect(replaced.record.events).toContainEqual(expect.objectContaining({kind:'init',sessionId:'s'}))
      selected='another-run'
      state.runs=[{...replaced,record:{...replaced.record,id:selected,startedAt:x.record.startedAt+1,status:'interrupted'}}]
    }
    if (why==='old thread' || why==='missing') delete entries[writer]
    if (why==='old thread' || why==='both') entries[thread]='prior'
    const a=x.reopen(selected)
    const grant=a.select()
    if (why==='between') entries[writer]='newer'
    const edit=a.store.open(a.active,grant)
    if (why==='during edit') {
      if (edit.status!=='ok') throw Error('no editor')
      entries[thread]='prior'
      expect(edit.save('overwrite').status).toBe('conflict')
      expect(edit.clear().status).toBe('conflict')
      expect(entries[writer]).toBe('half')
    } else {
      expect(edit.status).toBe('invalid')
      if (why!=='between') expect(grant).toBeUndefined()
    }
    expect(x.device.stored.get(draftKey)).toEqual(entries)
    expect(a.m.chatRecovery(x.id)).toEqual(x.copy)
    expect(x.peer.inbox).toHaveLength(2)
    a.m.prepareForRendererReload()
  }
})

test('first edit never adopts a thread draft or an occupied unissued run slot',async()=>{
  for(const collision of ['run','thread'] as const) await savedDraft(collision)
})
