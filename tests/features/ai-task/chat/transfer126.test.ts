import { Device } from '../aiRunTurnsHarness'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { fakeConversation } from './fakeAcpClient'

beforeEach(()=>{jest.useFakeTimers()})
afterEach(()=>{jest.clearAllTimers();jest.restoreAllMocks();jest.useRealTimers()})
const tick=()=>jest.advanceTimersByTimeAsync(500)
const local = 'taskchute-plus.ai-chat-recovery.v1'
// The endpoint is local and synthetic. Prompt, inbox and correlated response are distinct.
function endpoint() {
  const prompts: { id: number; session: string; text: string }[] = []
  const inbox: number[] = []
  const images: string[] = []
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
        // As Claude Code does, it says which permission it is in.
        input({ id, result: { configOptions: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Manual' }] }] } })
      }
      else if (method === 'session/prompt') {
        prompts.push({ id, session: params.sessionId, text: params.prompt[0].text })
        for (const block of params.prompt) if (block.type === 'image') images.push(block.data)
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
  return { prompts, images, inbox, handle, receive, input }
}

async function transfer(same = false, draft?: string, stopReply = false, image = false) {
  const device = new Device()
  device.mode = 'chat'
  const disk = device.storage()
  const {saveLocalStorage, loadLocalStorage} = disk
  let fault = '', unreadable = false
  disk.saveLocalStorage = (key,value) => {
    if (key === local && fault === 'write') throw Error('quota')
    const saved = saveLocalStorage(key,value)
    if (key === local && fault === 'readback') unreadable = true
    return saved
  }
  disk.loadLocalStorage = key => {
    if (key === local && (unreadable || fault === 'read')) throw Error('offline')
    return loadLocalStorage(key)
  }
  jest.spyOn(device,'storage').mockReturnValue(disk)
  const {manager:m,deps} = device.openWindow()
  const threads = deps.chatThreads = new ChatThreadStore(disk)
  const old = endpoint(), peer = endpoint()
  let current = old
  deps.chat!.createConversation = options => fakeConversation({...options, createClient:undefined,
    gateway:{spawnProcess:()=>current.handle}}).chat
  const host = 'claude', sessionId = 's', cwd = '/vault'
  const original = await m.startAgentSession({host,cwd,name:'',prompt:''})
  await tick()
  const chat = m.getConversation(original.id)!
  for (const text of ['first', 'waits', same ? 'waits' : 'more']) {
    chat.send({text,attachments:image && text==='waits' ?
      [{kind:'image',name:'test.png',mimeType:'image/png',data:'AAAA'}] : []})
    await tick()
  }
  expect(old.prompts.map(p=>p.text)).toEqual(['first'])
  const key = original.id
  if (stopReply) {
    chat.stopReply()
    old.input({id:old.prompts[0].id,result:{stopReason:'cancelled'}})
    await tick()
  }
  if (draft) expect(m.prepareChatClose({runId:key,tabId:key,surface:'right',host,sessionId},draft)).toBe('saved')
  m.stopRun(key)
  await tick()
  const saved = m.chatRecovery(key)!
  expect(saved.rows).toHaveLength(3)
  current = peer
  const record = await m.resumeAgentSession({host,sessionId,cwd,name:'Original'})
  const target = m.getConversation(record.id)!
  target.takeQueue(chat)
  target.send({text:'two',attachments:[]})
  await tick()
  peer.receive()
  await tick()
  const tab = {id:key,kind:'chat',runId:record.id,record,host,sessionId,origin:threads.find(host,sessionId),conversation:target}
  const surface = m.registerDraftSurface({},()=>tab)!
  expect(surface.select(tab,record)).toBeDefined()
  const [first, waits, more] = saved.rows
  const row = target.deliveries.find(r=>r.id===waits.id)!
  expect(row).toMatchObject({attempt:1,evidence:'notDelivered'})
  let owner = true
  const pick = () => m.prepareTransferredResend(target,row,()=>owner)
  const reserve = () => deps.sessionState!.readClosed!()![0]
  const revise = () => expect(deps.sessionState!.writeClosed!({...saved,revision:2,draft:'new'})).toBe('saved')
  async function again() {
    target.send({text:'third',attachments:[]})
    target.send({text:'fourth',attachments:[]})
    await tick()
    surface.release()
    m.stopRun(record.id)
    await tick()
    current = endpoint()
    const next = await m.resumeAgentSession({host,sessionId,cwd,name:'Original'})
    const c = m.getConversation(next.id)!
    c.takeQueue(target)
    await tick()
    const nextTab = {...tab,record:next,runId:next.id,conversation:c}
    const nextSurface = m.registerDraftSurface({},()=>nextTab)!
    expect(nextSurface.select(nextTab,next)).toBeDefined()
    return c
  }
  return {m,peer,old,key,saved,first,waits,more,pick,target,reserve,revise,device,surface,again,
    revoke:()=>{owner=false}, fault:(kind='')=>{fault=kind;unreadable=false}}
}

test('stopping first then sending two and only waits reserves the original and removes that id after receipt',async()=>{
  for (const same of [false,true]) {
    const x = await transfer(same,same?'DRAFT':undefined)
    const cancel = x.pick()!
    cancel.cancel()
    await cancel.send!()
    expect(x.reserve()).toEqual(x.saved)
    const c=x.pick()!
    await Promise.all([c.send!(),c.send!()])
    await tick()
    expect(x.reserve()).toMatchObject({revision:2,rows:[x.first,
      {...x.waits,attempt:2,evidence:'unknown',intent:'unverified'},x.more]})
    expect(x.pick()).toBeUndefined()
    expect(x.m.prepareChatRecoveryResend(x.key,1,x.waits.id,1)).toBeUndefined()
    x.old.receive()
    await tick()
    expect(x.reserve()).toMatchObject({revision:2})
    x.peer.receive()
    await tick()
    expect(x.peer.inbox).toHaveLength(2)
    expect(x.peer.prompts.map(p=>p.text)).toEqual(['two','waits'])
    x.m.prepareForRendererReload()
    const w = x.device.openWindow()
    w.deps.chatThreads = new ChatThreadStore(x.device.storage())
    expect(w.manager.chatRecovery(x.key)).toEqual({...x.saved,revision:3,rows:[x.first,x.more]})
    expect(w.manager.prepareChatRecoveryResend(x.key,3,x.waits.id,1)).toBeUndefined()
    w.manager.prepareForRendererReload()
  }
})

test('a failed reservation, missing readback, changed grant or deleted copy cannot send a moved row',async()=>{
  for (const why of ['write','readback','read','revoke','release','discard']) {
    const x=await transfer()
    const c=x.pick()!
    if(why==='revoke') x.revoke()
    else if(why==='release') x.surface.release()
    else if(why==='discard') expect(x.m.discardChatRecovery(x.key,1)).toBe(true)
    else x.fault(why)
    await c.send!()
    await tick()
    expect(x.peer.prompts.map(p=>p.text)).toEqual(['two'])
    if (why==='read'||why==='readback'||why==='discard') expect(x.pick()).toBeUndefined()
    x.fault()
    if (why==='readback') expect(x.m.chatRecovery(x.key)?.rows[1]).toMatchObject({intent:'unverified',attempt:2})
    else if (why!=='discard') expect(x.reserve()).toEqual(x.saved)
    x.m.prepareForRendererReload()
  }
})

test('cleanup failure only retries storage and cannot revive a confirmed waits as not sent',async()=>{
  for (const why of ['write','readback']) {
    const x=await transfer(true,'DRAFT')
    await x.pick()!.send!()
    await tick()
    x.fault(why)
    x.peer.receive()
    await tick()
    expect(x.pick()).toBeUndefined()
    x.fault()
    if(why==='write') expect(x.reserve()).toMatchObject({revision:2,rows:[x.first,{intent:'unverified'},x.more]})
    expect(x.m.chatRecovery(x.key)).toEqual({...x.saved,revision:3,rows:[x.first,x.more]})
    expect(x.peer.prompts.map(p=>p.text)).toEqual(['two','waits'])
    x.m.prepareForRendererReload()
  }
})

test('the moved warning accepts only fresh duplicate consent for the current copy',async()=>{
  const x = await transfer(false,undefined,true)
  const first = x.target.deliveries.find(r=>r.id===x.first.id)!
  expect(first).toMatchObject({evidence:'unknown'})
  const choose = () => x.m.prepareTransferredResend(x.target,first,()=>true)!
  const previous = choose()
  expect(previous.send).toBeUndefined()
  expect(previous.warning).toMatch(/duplicate/i)
  const current = choose()
  await previous.confirmDuplicate!()
  expect(x.reserve()).toEqual(x.saved)
  expect(x.peer.inbox).toHaveLength(1)
  await current.confirmDuplicate!()
  await current.confirmDuplicate!()
  await tick()
  x.peer.receive()
  await tick()
  expect(x.peer.prompts.map(p=>p.text)).toEqual(['two','first'])
  expect(x.reserve()).toEqual({...x.saved,revision:3,rows:[x.waits,x.more]})
  x.m.prepareForRendererReload()
})

test('losing receipt cleanup through reload leaves the exact retry reserved and never ordinary not sent',async()=>{
  const x=await transfer()
  await x.pick()!.send!()
  await tick()
  x.fault('write')
  x.peer.receive()
  await tick()
  x.m.prepareForRendererReload()
  x.fault()
  const w = x.device.openWindow()
  w.deps.chatThreads = new ChatThreadStore(x.device.storage())
  const read=w.manager.chatRecovery(x.key)!
  expect(read.rows).toEqual([x.first,{...x.waits,attempt:2,intent:'unverified',evidence:'unknown'},x.more])
  expect(w.manager.prepareChatRecoveryResend(x.key,read.revision,x.waits.id,2)).toBeUndefined()
  expect(x.peer.inbox).toHaveLength(2)
  w.manager.prepareForRendererReload()
})

test('a different saved revision after selection invalidates the consent and preserves the new draft',async()=>{
  const x = await transfer(false,undefined,true)
  const first = x.target.deliveries.find(r=>r.id===x.first.id)!
  const c = x.m.prepareTransferredResend(x.target,first,()=>true)!
  expect(c.warning).toMatch(/duplicate/i)
  x.revise()
  await c.confirmDuplicate!()
  expect(x.peer.prompts.map(p=>p.text)).toEqual(['two'])
  expect(x.reserve()).toEqual({...x.saved,revision:2,draft:'new'})
  x.m.prepareForRendererReload()
})

test('a second transfer retains the initial reservation route without swallowing newly typed queue items',async()=>{
  const x = await transfer()
  const next = await x.again()
  const fresh = next.deliveries.find(r=>r.text==='fourth')!
  const existing = next.deliveries.find(r=>r.id===x.more.id)!
  expect(next.transferredFrom(fresh)).toBe(x.target)
  expect(x.m.prepareTransferredResend(next,existing,()=>true)?.send).toBeDefined()
  expect(x.m.prepareTransferredResend(next,fresh,()=>true)).toBeNull()
  x.m.prepareForRendererReload()
})

test('a second selection after a cleanup failure must not strand the first receipt',async()=>{
  const x = await transfer()
  await x.pick()!.send!()
  await tick()
  x.fault('write')
  x.peer.receive()
  await tick()
  x.fault()
  const other=x.target.deliveries.find(r=>r.id===x.more.id)!
  const pick=()=>x.m.prepareTransferredResend(x.target,other,()=>true)
  const c=pick()!
  expect(x.reserve()).toEqual({...x.saved,revision:3,rows:[x.first,x.more]})
  await c.send!()
  await tick()
  x.peer.receive()
  await tick()
  expect(x.peer.prompts.map(p=>p.text)).toEqual(['two','waits','more'])
  expect(x.m.chatRecovery(x.key)?.rows).toEqual([x.first])
  x.m.prepareForRendererReload()
})

test('a live transferred image keeps its attachment and the device stores no image data',async()=>{
  const x = await transfer(false,undefined,false,true)
  expect(x.waits.hasImage).toBe(true)
  await x.pick()!.send!()
  await tick()
  expect(x.peer.images).toEqual(['AAAA'])
  expect(JSON.stringify(x.reserve())).not.toContain('AAAA')
  x.peer.receive()
  await tick()
  expect(x.reserve()).toEqual({...x.saved,revision:3,rows:[x.first,x.more]})
  x.m.prepareForRendererReload()
})
