import {Device,TASK_ID,taskFile} from '../aiRunTurnsHarness'
import {BotVault} from '@tests/features/bot/botVault'
import {ChatThreadStore} from '@/features/ai-task/chat/ChatThreadStore'
import {ChatLearner} from '@/features/ai-task/chat/ChatLearner'
import {AiTaskManager} from '@/features/ai-task/services/AiTaskManager'
import {ChatRecorder} from '@/features/ai-task/chat/chatRecorder'
import {SharedChatStore} from '@/features/ai-task/chat/SharedChatStore'
import type {Owner,AiRunRecord} from '@/features/ai-task/types'
import type {SpawnedProcessHandle} from '@/features/ai-task/services/NodeProcessGateway'
import {fakeConversation} from './fakeAcpClient'
jest.mock('obsidian', () => ({
  ...jest.requireActual<Record<string, unknown>>('obsidian'),
  stringifyYaml: (v: unknown) => jest.requireActual<{ stringify: (v: unknown) => string }>('yaml').stringify(v),
}))
beforeEach(()=>{jest.useFakeTimers()})
afterEach(()=>{jest.clearAllTimers();jest.restoreAllMocks();jest.useRealTimers()})
const tick=()=>jest.advanceTimersByTimeAsync(500)
const local = 'taskchute-plus.ai-chat-recovery.v1'
const path = 'TaskChute/Task/Test.md'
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
  return { prompts, inbox, handle, receive, input }
}

async function setup(task = false) {
  const device = new Device()
  const note = taskFile(path)
  device.mode = 'chat'
  device.frontmatter.set(path, { ai_task: true, taskId: TASK_ID })
  const storage = device.storage()
  const { saveLocalStorage } = storage
  let failure = ''
  storage.saveLocalStorage = (key, value) => {
    if (key === local && failure === 'quota') throw Error('quota')
    return saveLocalStorage(key, value)
  }
  jest.spyOn(device, 'storage').mockReturnValue(storage)
  const vault=new BotVault()
  const shared=new SharedChatStore(vault.app,()=>'TaskChute/AI/Chats',p=>vault.paths.ensureFolderExists(p))
  const talks: string[] = []
  const open = () => {
    const w = device.openWindow()
    const threads = w.deps.chatThreads = new ChatThreadStore(storage)
    // As in Obsidian: a note is one file, the notes of tasks can be listed, and the AI has a history of its own.
    const find = (at: string) => at === path ? note : null
    Object.assign(w.deps.app.vault, { getAbstractFileByPath: find, getFileByPath: find })
    w.deps.listTaskNotes = () => [note]
    Object.assign(w.deps, { sessionHistory: { refresh: async () => undefined, canResume: async () => true,
      page: async () => ({ items: [{ host: 'claude', id: 's', cwd: '/vault', path: '/history/s.jsonl' }] }) } })
    w.deps.chatOriginProvider = { getOrigin: () => ({ project: 'P.md' }), getInstructions: async () => null }
    w.deps.recordChat = (chat, thread) => {
      const recorder=new ChatRecorder(shared,chat,thread,p=>p)
      const learner=new ChatLearner(chat, thread, async (_,talk) => { talks.push(talk); return true },
      (t,n) => threads.learned(t.host,t.sessionId,n))
      return {look:()=>{recorder.look();learner.look()}}
    }
    const peer = endpoint()
    w.deps.chat!.createConversation = options => fakeConversation({ ...options,
      createClient: undefined, gateway: { spawnProcess: () => peer.handle } }).chat
    return { manager: new AiTaskManager(w.deps), threads, peer }
  }
  const first = open()
  const run = task ? await first.manager.startRun(note, {mode:'chat'}) :
    await first.manager.startAgentSession({ host:'claude', project:'P.md', cwd:'/vault', name:'', prompt:'' })
  const chat = first.manager.getConversation(run.id)!
  await tick()
  const owner = (): Owner => ({runId:run.id, tabId:run.id, surface:'right',
    taskId:run.taskId, taskPath:run.taskPath || undefined, host:'claude', project:'P.md', sessionId:chat.sessionId})
  const send = async (text: string) => {
    chat.send({text, attachments: []})
    await tick()
  }
  return { ...first, shared, open, chat, send, device, run, owner, talks,
    fault(code='') { failure = code } }
}

type Env=Awaited<ReturnType<typeof setup>>
function say(peer:Env['peer'],text:string){
  peer.input({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
}
function tabOf(w: Pick<Awaited<ReturnType<typeof setup>>, 'manager'|'threads'>, record: AiRunRecord) {
  return { id: 'claude:s', kind:'chat', host:record.host, sessionId:'s', runId:record.id, record,
    conversation:w.manager.getConversation(record.id)!, origin:w.threads.find('claude','s')! }
}

async function resumed(x:Awaited<ReturnType<typeof setup>>){
  const z=x.open()
  await tick()
  const run=await z.manager.resumeAgentSession({host:'claude',sessionId:'s',name:'Chosen',cwd:'/vault'})
  await tick()
  const tab=tabOf(z,run)
  const s=z.manager.registerDraftSurface({},()=>tab)!
  expect(s.select(tab,run)).toBeDefined()
  return {...z,tab,s}
}
test('fresh confirmed turns after resume only, no history, cancelled partial or repeated learning', async()=>{
  const x=await setup()
  await x.send('FIRST')
  say(x.peer,'ANSWER')
  x.peer.receive()
  await tick()
  x.manager.stopRun(x.run.id)
  await tick()
  expect(x.shared.list()[0].name).toBe('FIRST')
  expect(x.talks).toEqual(['User: FIRST\n\nAI: ANSWER'])
  x.manager.prepareForRendererReload()
  const z=await resumed(x)
  const c=z.tab.conversation
  c.send({text:'CASE-STOP',attachments:[]})
  await tick()
  say(z.peer,'PARTIAL')
  c.stopReply()
  z.peer.receive()
  await tick()
  c.send({text:'CASE-NEW',attachments:[]})
  await tick()
  say(z.peer,'NEW REPLY')
  z.peer.receive()
  await tick()
  z.manager.stopRun(z.tab.record.id)
  await tick()
  c.end()
  expect(x.talks).toEqual(['User: FIRST\n\nAI: ANSWER','User: CASE-NEW\n\nAI: NEW REPLY'])
  expect(new ChatThreadStore(x.device.storage()).find('claude','s')?.learned).toBe(2)
})
test('a configuration notification is no answer; a partial reply that was stopped is in the log, and not learned',async()=>{
  const x=await setup(true)
  say(x.peer,'FIRST')
  x.peer.receive()
  await tick()
  await x.send('CONFIG')
  x.peer.input({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'config_option_update',configOptions:[]}}})
  await tick()
  expect(x.chat.deliveries[1].evidence).toBe('unknown')
  x.peer.receive()
  await tick()
  expect(x.chat.deliveries[1].evidence).toBe('received')
  await x.send('EARLY')
  say(x.peer,'PARTIAL')
  x.chat.stopReply()
  x.peer.receive()
  await tick()
  await x.send('OK')
  say(x.peer,'FINAL')
  x.peer.receive()
  await tick()
  x.manager.stopRun(x.run.id)
  await tick()
  const body=x.device.notes.all()[0].body
  for(const text of [body,x.talks[0]]){
    expect(text).toContain('CONFIG')
    expect(text).toContain('OK')
  }
  expect(body).toMatch(/EARLY[\s\S]*PARTIAL/)
  expect(x.talks[0]).not.toMatch(/EARLY|PARTIAL/)
})
test('receipt after close snapshot removes just the exact row before reload in project and task',async()=>{
  for(const task of [true,false]){
    const x=await setup(task)
    if(!task)await x.send('SAME')
    await x.send('SAME')
    expect(x.manager.prepareChatClose(x.owner(),'DRAFT')).toBe('saved')
    const r=x.manager.chatRecovery(x.run.id)!
    expect(r.rows).toHaveLength(2)
    say(x.peer,'ACK')
    x.peer.receive()
    await tick()
    x.manager.stopRun(x.run.id)
    await tick()
    x.manager.prepareForRendererReload()
    const z=await resumed(x)
    const cur=z.manager.chatRecovery(x.run.id)!
    expect(cur).toMatchObject({revision:2,draft:'DRAFT',rows:[r.rows[1]]})
    expect(z.manager.prepareChatRecoveryResend(x.run.id,1,r.rows[0].id,1)).toBeUndefined()
    expect(z.peer.prompts).toHaveLength(0)
  }
})
test('prior failed close cleanup plus exact confirmed output vetoes retry only for that attempt',async()=>{
  for(const task of [true,false]){
    const x=await setup(task)
    if(!task)await x.send('LATE')
    expect(x.manager.prepareChatClose(x.owner())).toBe('saved')
    const r=x.manager.chatRecovery(x.run.id)!
    const row=r.rows[0]
    x.fault('quota')
    say(x.peer,'ACK')
    x.peer.receive()
    await tick()
    x.manager.stopRun(x.run.id)
    await tick()
    x.manager.prepareForRendererReload()
    x.fault()
    const z=await resumed(x)
    const choose=()=>z.manager.prepareChatRecoveryResend(x.run.id,1,row.id,1)
    const key=local+(task?'.log.':'.learn.')+x.run.id
    expect(x.device.stored.get(key)).toEqual({receipts:[{id:row.id,attempt:1}],state:'done'})
    expect(z.manager.chatRecovery(x.run.id)).toEqual(r)
    expect(choose()).toBeUndefined()
    expect(z.peer.prompts).toHaveLength(0)
    const claims=[...x.device.stored.keys()].filter(k=>k===local+'.learn.'+x.run.id||k===local+'.log.'+x.run.id)
    for(const k of claims){
      expect(x.device.stored.get(k)).toEqual({receipts:[{id:row.id,attempt:1}],state:'done'})
      x.device.stored.set(k,{receipts:[{id:row.id,attempt:2}],state:'done'})
    }
    if(task) {
      expect(row.taskPrompt).toBe(true)
      expect(choose()).toBeUndefined()
    } else expect(choose()?.warning).toBeTruthy()
    expect(z.peer.prompts).toHaveLength(0)
  }
})
test('another active manager blocks ordinary unknown until stop, then renewed warning submits one',async()=>{
  const x=await setup()
  await x.send('OLD')
  expect(x.manager.prepareChatClose(x.owner())).toBe('saved')
  const row=x.manager.chatRecovery(x.run.id)!.rows[0]
  const z=await resumed(x)
  const choose=()=>z.manager.prepareChatRecoveryResend(x.run.id,1,row.id,1)
  expect(choose()).toBeUndefined()
  expect(z.manager.discardChatRecovery(x.run.id,1)).toBe(false)
  x.manager.stopRun(x.run.id)
  await tick()
  const stale=choose()!
  z.manager.chatRecoveries()
  await stale.confirmDuplicate!()
  const choice=choose()!
  expect(choice.warning).toBeTruthy()
  expect(z.peer.prompts).toHaveLength(0)
  await Promise.all([choice.confirmDuplicate!(),choice.confirmDuplicate!()])
  await tick()
  expect(z.peer.prompts).toHaveLength(1)
  expect(z.manager.discardChatRecovery(x.run.id,2)).toBe(false)
  z.peer.receive()
  await tick()
  expect(z.manager.chatRecovery(x.run.id)).toBeUndefined()
  expect(z.manager.discardChatRecovery(x.run.id,2)).toBe(false)
})
test('nonbusy explicit discard rejects stale consent and failed writes preserve the target',async()=>{
  const x=await setup()
  await x.send('DROP')
  expect(x.manager.prepareChatClose(x.owner(),'INCLUDED')).toBe('saved')
  x.manager.stopRun(x.run.id)
  await tick()
  x.manager.prepareForRendererReload()
  const z=await resumed(x)
  const row=z.manager.chatRecovery(x.run.id)!.rows[0]
  const old=z.manager.prepareChatRecoveryResend(x.run.id,1,row.id,1)!
  x.fault('quota')
  expect(z.manager.discardChatRecovery(x.run.id,1)).toBe(false)
  x.fault()
  expect(z.manager.chatRecovery(x.run.id)?.draft).toBe('INCLUDED')
  expect(z.manager.discardChatRecovery(x.run.id,2)).toBe(false)
  expect(z.manager.discardChatRecovery(x.run.id,1)).toBe(true)
  await old.confirmDuplicate!()
  expect(z.peer.prompts).toHaveLength(0)
  expect(x.open().manager.chatRecovery(x.run.id)).toBeUndefined()
})
test('ordinary Stop then matching late completion cannot override stop and explicit consent stays single-use',async()=>{
  const x=await setup()
  await x.send('STOP')
  x.manager.stopRun(x.run.id)
  x.peer.receive()
  await tick()
  const row=x.manager.chatRecovery(x.run.id)!.rows[0]
  expect(row).toMatchObject({evidence:'unknown',intent:'stopped'})
  expect(x.talks).toEqual([])
  x.manager.prepareForRendererReload()
  const z=await resumed(x)
  const choice=()=>z.manager.prepareChatRecoveryResend(x.run.id,1,row.id,row.attempt)
  const old=choice()!
  z.s.release()
  await old.confirmDuplicate!()
  expect(z.peer.prompts).toHaveLength(0)
  expect(z.s.select(z.tab,z.tab.record)).toBeDefined()
  const renewed=choice()!
  expect(renewed.warning).toBeTruthy()
  await renewed.confirmDuplicate!()
  await renewed.confirmDuplicate!()
  await tick()
  expect(z.peer.prompts.map(p=>p.text)).toEqual(['STOP'])
})

async function taskPair(image=false) {
  const x=await setup(true)
  const auto=x.chat.deliveries.find(r=>x.chat.isTaskPrompt(r.message))!
  x.chat.send({text:auto.text, attachments:image ? [{kind:'image',name:'x.png',mimeType:'image/png',data:'AAAA'}] : []})
  await tick()
  const person=x.chat.deliveries.find(r=>!x.chat.isTaskPrompt(r.message))!
  expect(person.text).toBe(auto.text)
  expect(person.id).not.toBe(auto.id)
  expect(x.peer.prompts).toHaveLength(1)
  x.manager.stopRun(x.run.id)
  await tick()
  x.manager.prepareForRendererReload()
  return {x,auto,person}
}

test('a task prompt and identical queued text keep separate rights through cancellation and failed reservation',async()=>{
  const {x,auto,person}=await taskPair()
  const z=await resumed(x)
  const read=()=>z.manager.chatRecovery(x.run.id)!
  const original=read()
  const choose=(id:string)=>z.manager.prepareChatRecoveryResend(x.run.id,original.revision,id,1)
  expect(choose(auto.id)).toBeUndefined()
  expect(original.rows.find(r=>r.id===auto.id)).toMatchObject({taskPrompt:true,evidence:'unknown'})
  expect(original.rows.find(r=>r.id===person.id)).toMatchObject({taskPrompt:false})
  const cancelled=choose(person.id)!
  cancelled.cancel()
  await cancelled.send!()
  x.fault('quota')
  await choose(person.id)!.send!()
  expect(z.peer.prompts).toHaveLength(0)
  expect(read()).toEqual(original)
  x.fault()
  const selected=choose(person.id)!
  await selected.send!()
  await selected.send!()
  await tick()
  expect(z.peer.prompts.map(p=>p.session)).toEqual(['s'])
  expect(z.tab.conversation.deliveries.map(r=>r.id)).toEqual([person.id])
  expect(read().rows.find(r=>r.id===person.id)).toMatchObject({taskPrompt:false,attempt:2,intent:'unverified'})
  x.fault('quota')
  say(z.peer,'PERSONAL REPLY')
  z.peer.receive()
  await tick()
  expect(read().rows.find(r=>r.id===person.id)?.intent).toBe('unverified')
  x.fault()
  expect(read().rows).toEqual(original.rows.filter(r=>r.id===auto.id))
  expect(choose(person.id)).toBeUndefined()
  expect(z.peer.inbox).toHaveLength(1)
  z.manager.stopRun(z.tab.record.id)
  await tick()
  // As in guard168: what the person sent again is learned, the prompt of the task is not.
  expect(x.talks).toEqual([`User: ${person.text}\n\nAI: PERSONAL REPLY`])
  expect(x.device.notes.all().map(n=>n.body).join('')).not.toContain(auto.text)
  z.manager.prepareForRendererReload()
})

test('missing provenance or a lost image blocks just that task row without dropping either original',async()=>{
  for(const legacy of [true,false]){
    const {x,person}=await taskPair(!legacy)
    const entries=x.device.stored.get(local) as {rows:{taskPrompt?:boolean}[]}[]
    if(legacy)for(const row of entries[0].rows)delete row.taskPrompt
    const before=JSON.stringify(entries)
    const z=await resumed(x)
    const saved=z.manager.chatRecovery(x.run.id)!
    expect(saved.rows).toHaveLength(2)
    expect(z.manager.prepareChatRecoveryResend(x.run.id,saved.revision,person.id,1)).toBeUndefined()
    expect(JSON.stringify(x.device.stored.get(local))).toBe(before)
    expect(z.peer.prompts).toHaveLength(0)
    z.manager.prepareForRendererReload()
  }
})

test('a confirmed personal task turn vetoes only the exact receipt after a failed cleanup',async()=>{
  const x=await setup(true)
  say(x.peer,'INITIAL')
  x.peer.receive()
  await tick()
  await x.send('PERSONAL')
  expect(x.manager.prepareChatClose(x.owner())).toBe('saved')
  const r=x.manager.chatRecovery(x.run.id)!
  const [row]=r.rows
  expect(row.text).toBe('PERSONAL')
  x.fault('quota')
  say(x.peer,'ACK')
  x.peer.receive()
  await tick()
  x.manager.stopRun(x.run.id)
  await tick()
  x.manager.prepareForRendererReload()
  x.fault()
  const z=await resumed(x)
  const choose=()=>z.manager.prepareChatRecoveryResend(x.run.id,r.revision,row.id,row.attempt)
  expect(choose()).toBeUndefined()
  for(const sink of ['log','learn']){
    const key=local+'.'+sink+'.'+x.run.id
    const claim=x.device.stored.get(key) as {receipts:{id:string;attempt:number}[]}
    expect(claim.receipts).toContainEqual({id:row.id,attempt:1})
    x.device.stored.set(key,{receipts:[{id:row.id,attempt:2}],state:'done'})
  }
  expect(choose()?.warning).toBeTruthy()
  expect(z.peer.prompts).toHaveLength(0)
  expect(x.talks).toEqual(['User: Do the thing\n\nAI: INITIAL\n\nUser: PERSONAL\n\nAI: ACK'])
  expect(x.device.notes.countOf('PERSONAL')).toEqual([1])
  z.manager.prepareForRendererReload()
})
