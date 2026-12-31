import { Device, taskFile } from '../aiRunTurnsHarness'
import { ChatThreadStore } from '@/features/ai-task/chat/ChatThreadStore'
import { AiRunSessionStateStore } from '@/features/ai-task/services/AiRunSessionStateStore'
import type { SpawnedProcessHandle } from '@/features/ai-task/services/NodeProcessGateway'
import { fakeConversation } from './fakeAcpClient'

beforeEach(()=>{jest.useFakeTimers()})
afterEach(()=>{jest.clearAllTimers();jest.restoreAllMocks();jest.useRealTimers()})
const tick=()=>jest.advanceTimersByTimeAsync(500)
const host='claude'
const project='P.md'
const path='Tasks/T.md'
const taskId='00000000-0000-4000-8000-000000000001'
async function card(same=false){
  const d=new Device()
  d.mode='chat'
  let file=taskFile(path), duplicate=false, base='/vault'
  const config={ai_task:true,ai_task_host:host,taskId}
  const sent:string[]=[]
  let launches=0
  let issue=()=>{},answer=()=>{}
  function screen(){
    const w=d.openWindow(), m=w.manager, app=w.deps.app
    let current:object|undefined
    const view={host:{app,manager:()=>m,settings:()=>({aiTaskEnabledHosts:[host]})},
      get chatTab(){return current},get paneTabs(){return [current]}}
    Object.assign(app.vault,{getAbstractFileByPath:(p:string)=>p===path?file:null,
      adapter:{getBasePath:()=>base},
      cachedRead:async()=>'## Prompt\nfirst75'})
    Object.assign(app,{workspace:{getLeavesOfType:()=>[{view}]}})
    Object.assign(app.metadataCache,{getFileCache:()=>({frontmatter:config})})
    w.deps.listTaskNotes=()=>duplicate?[file,taskFile('other.md')]:[file]
    w.deps.chatThreads=new ChatThreadStore(d.storage())
    w.deps.chatOriginProvider={getOrigin:()=>({project}),getInstructions:async()=>{throw Error('duplicate instructions')}}
    w.deps.chat!.createConversation=options=>fakeConversation({...options,createClient:undefined,gateway:{spawnProcess:()=>{
      const n=++launches
      let input:(line:string)=>void=()=>{}
      const reply=(id:number,result:object)=>input(JSON.stringify({jsonrpc:'2.0',id,result})+'\n')
      const handle:SpawnedProcessHandle={onStdout(f){input=f},onStderr(){},onExit(){},kill(){},writeStdin(line){
        const {method,id,params}=JSON.parse(line)
        if(method==='initialize')queueMicrotask(()=>reply(id,{protocolVersion:1,agentCapabilities:{}}))
        if(method==='session/new'){
          issue=()=>reply(id,{sessionId:'session-'+n})
          if(n>1)queueMicrotask(issue)
        }
        if(method==='session/prompt'){sent.push(...params.prompt.map((p:{text:string})=>p.text));answer=()=>reply(id,{stopReason:'end_turn'})}
      }}
      return handle
    }}}).chat
    const surface=m.registerDraftSurface(view,()=>current)!
    const show=(tab?:object)=>{current=tab}
    return {surface,m,show,view,storage:w.deps.sessionState!}
  }
  const v=screen()
  const run=await v.m.startPreparedRun(await v.m.prepareRun(file,{mode:'chat'}),{instanceId:'today'})
  await tick()
  const chat=v.m.getConversation(run.id)!
  const tab={kind:'chat',id:run.id,runId:run.id,record:run,origin:run.origin,host,conversation:chat}
  v.show(tab)
  expect(chat.deliveries[0]).toMatchObject({evidence:'queued',handed:false})
  expect(chat.deliveries[0].text).toContain('first75')
  const bind=()=>v.surface.bindTask(tab,run)
  const store=new AiRunSessionStateStore(d.storage())
  const stage=()=>{
    const ticket=bind()!
    expect(ticket).toBeDefined()
    chat.send({text:same?chat.deliveries.find(r=>chat.isTaskPrompt(r.message))!.text:'next75',attachments:[]})
    const draft=chat.queue[0]
    const id=chat.deliveries[1].id
    expect(ticket.stage({...draft},id)).toBeUndefined()
    expect(ticket.stage(draft,id)?.id).toBe(id)
    return ()=>ticket.hold([draft],'draft75')
  }
  async function reload(){
    const hold=stage()
    expect(hold()).toBe('saved')
    const [value]=store.readBeforeFirst()!
    expect(value.rows.map(r=>r.id)).toEqual(chat.deliveries.map(r=>r.id))
    expect(value).toMatchObject({owner:{taskId,taskPath:path,project},draft:'draft75'})
    v.m.stopRun(run.id)
    await tick()
    v.m.prepareForRendererReload()
    const z=screen()
    await tick()
    const list=()=>z.surface.pending({host,project})!
    expect(z.surface.pending({host})).toEqual([])
    const [item]=list()
    expect(JSON.stringify(item)).not.toContain('next75')
    const selected=z.surface.recover(item)!
    expect(selected).toEqual(value)
    const recovered={id:run.id,kind:'chat',host,runId:run.id,recovery:selected}
    z.show(recovered)
    const prepare=(i=1)=>z.surface.prepareFirst(selected,recovered,selected.rows[i])
    expect(sent).toEqual([])
    expect(launches).toBe(1)
    return {z,list,prepare,selected,recovered}
  }
  return {d,screen,v,chat,run,tab,bind,stage,reload,store,config,sent,get launches(){return launches},answer:()=>answer(),
    issue:()=>issue(),replace:()=>{file=taskFile(path)},duplicate:()=>{duplicate=true},move:()=>{base='/other'}}
}
test('card before init holds automatic and queue separately and sends only a confirmed selection',async()=>{
  const x=await card()
  const {prepare,selected,z,recovered}=await x.reload()
  expect(z.surface.prepareFirst({...selected},recovered,selected.rows[1])).toBeUndefined()
  const old=prepare()!
  const fresh=prepare()!
  await old.send()
  expect(x.launches).toBe(1)
  const sent=fresh.send()
  await tick()
  await sent
  await fresh.send()
  expect(x.sent).toEqual(['next75'])
  expect(x.launches).toBe(2)
  x.answer()
  await tick()
  const closed=x.store.readClosed()
  expect(closed).toMatchObject([{owner:{taskId,taskPath:path,project},rows:[selected.rows[0]],draft:'draft75'}])
  expect(x.store.readBeforeFirst()).toEqual([])
})
test('card refuses a copied tab and another surface then binds the real tab only once',async()=>{
  const x=await card()
  expect(x.v.surface.bindTask({...x.tab},x.run)).toBeUndefined()
  const other=x.v.m.registerDraftSurface({...x.v.view},()=>x.tab)!
  expect(other.bindTask(x.tab,x.run)).toBeUndefined()
  expect(x.bind()).toBeDefined()
  expect(x.bind()).toBeUndefined()
})
test('card refuses missing duplicate changed task ID or recreated file before hold',async()=>{
  for (const cause of ['missing','duplicate','changed','recreated','vault']){
    const x=await card()
    const hold=x.stage()
    if(cause==='missing')x.config.taskId=''
    if(cause==='duplicate')x.duplicate()
    if(cause==='changed')x.config.taskId='other'
    if(cause==='recreated')x.replace()
    if(cause==='vault')x.move()
    expect(hold()).toBe('unavailable')
    expect(x.store.readBeforeFirst()).toEqual([])
  }
})
test('card is of the AI that its chat was started with, whatever the note says by then',async()=>{
  const x=await card()
  const hold=x.stage()
  x.config.ai_task_host='codex'
  expect(hold()).toBe('saved')
  expect(x.store.readBeforeFirst()).toEqual([expect.objectContaining({owner:expect.objectContaining({host:'claude'})})])
})
test('card rejects late session and never classifies a handed message as not delivered',async()=>{
  const x=await card()
  const hold=x.stage()
  x.issue()
  await tick()
  expect(x.chat.sessionId).toBeDefined()
  expect(hold()).toBe('unavailable')
  expect(x.store.readBeforeFirst()).toEqual([])
})
test('card loses permission on task replacement cancellation or screen departure',async()=>{
  for(const cause of ['replaced','cancel','screen']){
    const x=await card()
    const {prepare,z,list}=await x.reload()
    const send=prepare()!
    if(cause==='replaced')x.replace()
    if(cause==='screen')z.surface.release()
    if(cause==='cancel')send.cancel()
    await send.send()
    expect(x.sent).toEqual([])
    expect(x.launches).toBe(1)
    expect(x.store.readBeforeFirst()![0].revision).toBe(1)
    // It alone is left out: the copies of other chats are still offered.
    if(cause==='replaced')expect(list()).toEqual([])
  }
})

test('unreadable recovery state invalidates offered items and blocks the whole list',async()=>{
  const x=await card()
  const {z,list,selected}=await x.reload()
  z.show()
  const [offered]=list()
  const fault=jest.spyOn(z.storage,'readClosed').mockReturnValue(undefined)
  expect(list()).toBeUndefined()
  expect(()=>z.m.chatRecoveries()).toThrow()
  fault.mockRestore()
  expect(z.surface.recover(offered)).toBeUndefined()
  expect(list()).toMatchObject([{runId:selected.owner.runId,count:2}])
  expect(x.sent).toEqual([])
})
test('a Bot surface cannot acquire a right-side recovery or register the task',async()=>{
  const x=await card()
  const other={...x.v.view,onlyBot:{room:'bot'}}
  expect(x.v.m.registerDraftSurface(other,()=>x.tab)).toBeUndefined()
  expect(x.bind()).toBeDefined()
  expect(x.sent).toEqual([])
})

test('a selected personal first message leaves the identical task original intact through migration',async()=>{
  const x=await card(true)
  const {prepare,selected,z}=await x.reload()
  const auto=x.chat.deliveries.find(r=>x.chat.isTaskPrompt(r.message))!
  const personal=x.chat.deliveries.find(r=>!x.chat.isTaskPrompt(r.message))!
  const original=selected.rows.find(r=>r.id===auto.id)!
  expect(original.text).toBe(personal.text)
  expect(prepare(selected.rows.indexOf(original))).toBeUndefined()
  expect(original).toMatchObject({taskPrompt:true})
  const index=selected.rows.findIndex(r=>r.id===personal.id)
  expect(selected.rows[index]).toMatchObject({taskPrompt:false})
  const cancelled=prepare(index)!
  cancelled.cancel()
  await cancelled.send()
  expect(x.sent).toEqual([])
  const send=prepare(index)!.send()
  await tick()
  await send
  expect(x.sent).toEqual([personal.text])
  x.answer()
  await tick()
  z.m.prepareForRendererReload()
  expect(x.store.readBeforeFirst()).toEqual([])
  expect(x.store.readClosed()).toMatchObject([{rows:[original],draft:'draft75'}])
})

test('an old task hold stays readable without making its unmarked rows selectable or blocking ordinary first messages',async()=>{
  const x=await card(true)
  expect(x.stage()()).toBe('saved')
  const [value]=x.store.readBeforeFirst()!
  const rows=value.rows.map(({id,attempt,text,evidence,intent,hasImage})=>({id,attempt,text,evidence,intent,hasImage}))
  const legacy={...value,rows}
  const plain={...legacy,owner:{host,surface:'right' as const,runId:'plain',tabId:window.crypto.randomUUID()},
    rows:[{...rows[0],id:'plain-text',text:'written'}],draft:'other draft'}
  x.d.stored.set('taskchute-plus.ai-chat-recovery.v1.before',[legacy,plain])
  x.v.m.stopRun(x.run.id)
  await tick()
  x.v.m.prepareForRendererReload()
  const z=x.screen()
  const [item]=z.surface.pending({host,project})!
  expect(item.count).toBe(0)
  const wrong=z.surface.recover(item)!
  const shown={kind:'chat',host,id:x.run.id,runId:x.run.id,recovery:wrong}
  z.show(shown)
  for(const row of wrong.rows) expect(z.surface.prepareFirst(wrong,shown,row)).toBeUndefined()
  z.show()
  const [other]=z.surface.pending({host})!
  const good=z.surface.recover(other)!
  const tab={kind:'chat',host,id:'plain',runId:'plain',recovery:good}
  z.show(tab)
  const choice=z.surface.prepareFirst(good,tab,good.rows[0])!
  expect(choice.send).toBeDefined()
  choice.cancel()
  expect(x.sent).toEqual([])
  expect(x.store.readBeforeFirst()).toEqual([legacy,plain])
  z.m.prepareForRendererReload()
})

test('the initial list hides a lone task prompt and retains a separate draft without exposing a send action',async()=>{
  for(const draft of [undefined,'only draft']){
    const x=await card()
    expect(x.bind()!.hold([],draft)).toBe('saved')
    const saved=x.store.readBeforeFirst()!
    expect(saved).toMatchObject([{rows:[{taskPrompt:true}]}])
    x.v.m.stopRun(x.run.id)
    await tick()
    x.v.m.prepareForRendererReload()
    const z=x.screen()
    const list=z.surface.pending({host,project})!
    if(draft){
      expect(list).toMatchObject([{count:0}])
      expect(z.surface.recover({...list[0]})).toBeUndefined()
      const value=z.surface.recover(list[0])!
      expect(value).toEqual(saved[0])
      const tab={kind:'chat',host,id:x.run.id,runId:x.run.id,recovery:value}
      z.show(tab)
      expect(z.surface.prepareFirst(value,tab,value.rows[0])).toBeUndefined()
    }else expect(list).toEqual([])
    expect(x.store.readBeforeFirst()).toEqual(saved)
    expect(x.sent).toEqual([])
    z.m.prepareForRendererReload()
  }
})
